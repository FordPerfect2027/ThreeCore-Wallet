// Run one read-only canary request to the operator-configured origin. No redirects or retries.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:http2';
import { request as httpsRequest } from 'node:https';
import { pathToFileURL } from 'node:url';
import { canonicalCanaryOrigin, canaryPath, FIXTURE_NETWORK, FIXTURE_PAYER, scenario } from './staging-profile.mjs';
import { pinnedKeys } from './verify.mjs';
import { verifySettlementReceipt } from './receipt-transport.mjs';

const bodyBudget = 16384;
const pinLimit = 8;

function boundedBody(stream, done) {
  let total = 0, finished = false;
  const chunks = [];
  const finish = (error, bytes) => {
    if (finished) return;
    finished = true;
    done(error, bytes);
  };
  stream.once('error', finish);
  stream.once('aborted', () => finish(new Error('canary response aborted')));
  stream.on('data', part => {
    total += part.length;
    if (total > bodyBudget) {
      const error = new Error('canary body exceeds client byte budget');
      finish(error);
      stream.destroy();
    } else chunks.push(part);
  });
  stream.once('end', () => { if (!finished) finish(null, Buffer.concat(chunks, total)); });
}

function headerBytes(raw, protocol) {
  let count = 0;
  for (let i = 0; i < raw.length; i += 2) {
    count += Buffer.byteLength(raw[i]) + Buffer.byteLength(raw[i + 1]) + (protocol === 'h2' ? 32 : 4);
  }
  return count;
}

function h1(url, { ca, timeoutMs, maxHeaderBytes }) {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const request = secure ? httpsRequest : httpRequest;
    const req = request(url, { method: 'GET', agent: false, maxHeaderSize: maxHeaderBytes,
      signal: AbortSignal.timeout(timeoutMs), headers: { 'Cache-Control': 'no-cache', 'Accept-Encoding': 'identity' },
      ...(secure ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : {}) }, res => {
      const tls = secure ? { authorized: res.socket.authorized, version: res.socket.getProtocol() } : null;
      boundedBody(res, (error, body) => error ? reject(error) : resolve({
        status: res.statusCode, rawHeaders: res.rawHeaders, body, tls,
      }));
    });
    req.once('error', reject);
    req.end();
  });
}

function h2(url, { ca, timeoutMs, maxHeaderBytes }) {
  if (url.protocol !== 'https:') throw new Error('h2 staging probe requires HTTPS');
  return new Promise((resolve, reject) => {
    const session = connect(url.origin, { rejectUnauthorized: true, ...(ca ? { ca } : {}) });
    const timer = setTimeout(() => done(new Error('canary request timed out')), timeoutMs);
    let ended = false;
    function done(error, value) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      session.destroy();
      if (error) reject(error); else resolve(value);
    }
    session.on('error', done);
    session.on('close', () => done(new Error('canary session closed without a complete response')));
    session.once('connect', () => {
      if (!session.socket.authorized || session.socket.alpnProtocol !== 'h2') {
        done(new Error('expected authenticated HTTP/2'));
        return;
      }
      const tls = { authorized: session.socket.authorized, version: session.socket.getProtocol(),
        alpn: session.socket.alpnProtocol };
      let req;
      try {
        req = session.request({ ':method': 'GET', ':path': url.pathname + url.search,
          'cache-control': 'no-cache', 'accept-encoding': 'identity' }, { endStream: true });
      } catch (e) {
        done(e);
        return;
      }
      let status, rawHeaders;
      req.once('response', (hdr, _flags, raw) => {
        if (!Array.isArray(raw) || headerBytes(raw, 'h2') > maxHeaderBytes) {
          done(new Error('canary header section exceeds client byte budget'));
          return;
        }
        status = hdr[':status'];
        rawHeaders = raw;
      });
      boundedBody(req, (error, body) => {
        if (error) done(error);
        else if (!rawHeaders) done(new Error('missing canary headers'));
        else done(null, { status, rawHeaders, body, tls });
      });
    });
  });
}

export async function runStagingProbe({ manifest, id, protocol = 'h1', maxHeaderBytes = 16384,
  timeoutMs = 8000, ca } = {}) {
  const origin = canonicalCanaryOrigin(manifest?.origin);
  if (manifest?.version !== 1 || !Array.isArray(manifest.pins) ||
      manifest.pins.length < 1 || manifest.pins.length > pinLimit ||
      manifest.pins.some(p => p?.origin !== origin)) throw new Error('invalid pretrusted canary manifest');
  if (!['h1', 'h2'].includes(protocol) || !Number.isSafeInteger(maxHeaderBytes) ||
      maxHeaderBytes < 1024 || maxHeaderBytes > 32768 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30000) {
    throw new Error('invalid canary client options');
  }
  const resolve = pinnedKeys(manifest.pins);
  const { labels, placement } = scenario(id);
  const url = new URL(origin + canaryPath(id, randomBytes(16).toString('hex')));
  const response = await (protocol === 'h2' ? h2 : h1)(url, { ca, timeoutMs, maxHeaderBytes });
  if (response.status !== 200) throw new Error('canary unexpected HTTP status: ' + response.status);
  const sectionBytes = headerBytes(response.rawHeaders, protocol);
  if (sectionBytes > maxHeaderBytes) throw new Error('canary header section exceeds client byte budget');
  const now = Math.floor(Date.now() / 1000);
  const { signatures, receipt } = verifySettlementReceipt({
    ...response, url: url.href, method: 'GET',
  }, {
    http: { resolve, now, labels, maxAge: 60, skew: 5 },
    receipt: { resolve, now, maxAge: 60, skew: 5,
      expected: { resourceUrl: url.href, network: FIXTURE_NETWORK, payer: FIXTURE_PAYER } },
    placement,
  });
  return { outcome: 'verified', origin, fixture: id, protocol, tls: response.tls,
    httpStatus: response.status, headerSectionBytes: sectionBytes, bodyBytes: response.body.length,
    signatureAlgorithms: signatures.map(s => s.alg), receiptAlgorithm: receipt.alg, placement,
    settlementVerifiedOnChain: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [manifestPath, id, protocol, limit] = process.argv.slice(2);
  try {
    if (!manifestPath || !id || process.argv.length > 6) {
      throw new Error('Usage: node staging-probe.mjs MANIFEST_JSON SCENARIO [h1|h2] [HEADER_BYTES]');
    }
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    console.log(JSON.stringify(await runStagingProbe({ manifest, id, protocol,
      maxHeaderBytes: limit === undefined ? undefined : Number(limit) }), null, 2));
  } catch (e) {
    console.error(JSON.stringify({ outcome: 'failed', code: e.code ?? null, reason: e.message }));
    process.exitCode = 1;
  }
}
