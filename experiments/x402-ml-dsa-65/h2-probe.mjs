// Local conformance harness, not a production proxy. No external addresses are used.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { connect, createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baselineMessage, classical, jws, NOW, old, payload, pin, wireHttp } from './fixtures.mjs';
import { pinnedKeys, verifyHttp } from './verify.mjs';
import { verifySettlementReceipt } from './receipt-transport.mjs';

const caps = [4096, 8192, 16384];
const H2_PROOF_FIELDS = ['content-digest', 'payment-response', 'signature', 'signature-input'];
const routingHeader = 'x-threecore-h2-lab';
const labDate = 'Thu, 21 Dec 2023 01:50:56 GMT';
const hello = 'threecore local signed response';
const fixtureFormats = [
  ['ed-http', [['ed', classical]], 'none'],
  ['pqc-http', [['pq', old]], 'none'],
  ['ed-inline', [['ed', classical]], 'header'],
  ['pqc-inline', [['pq', old]], 'header'],
  ['dual-inline', [['ed', classical], ['pq', old]], 'header'],
  ['pqc-body', [['pq', old]], 'body-lab'],
];

export function h2FieldSectionBytes(raw) {
  if (!Array.isArray(raw) || raw.length % 2 !== 0 || raw.some((v) => typeof v !== 'string')) {
    throw new Error('invalid HTTP/2 raw fields');
  }
  let n = 0;
  for (let i = 0; i < raw.length; i += 2) n += Buffer.byteLength(raw[i]) + Buffer.byteLength(raw[i + 1]) + 32;
  return n;
}

function rawValues(pairs, name) {
  const values = [];
  for (let i = 0; i < pairs.length; i += 2) {
    if (pairs[i].toLowerCase() === name) values.push(pairs[i + 1]);
  }
  return values;
}

export async function localTLS() {
  const dir = await mkdtemp(join(tmpdir(), 'threecore-h2-'));
  try {
    const keyPath = join(dir, 'key.pem'), certPath = join(dir, 'cert.pem');
    execFileSync(process.env.THREECORE_OPENSSL || 'openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-noenc', '-days', '2',
      '-subj', '/CN=ThreeCore-local-h2-fixture',
      '-addext', 'subjectAltName=IP:127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'extendedKeyUsage=serverAuth',
      '-keyout', keyPath, '-out', certPath,
    ], { stdio: 'pipe', timeout: 10000 });
    return { key: await readFile(keyPath), cert: await readFile(certPath) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function listen(server) {
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  return server.address().port;
}

function complete(server) {
  return new Promise((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
}

function collectSmallBody(stream, max, callback) {
  let bytes = 0;
  let done = false;
  const chunks = [];
  function finish(error, data) {
    if (done) return;
    done = true;
    callback(error, data);
  }
  stream.on('error', finish);
  stream.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes <= max) chunks.push(chunk);
    else {
      const error = new Error('transport body budget exceeded');
      finish(error);
      stream.destroy(error);
    }
  });
  stream.on('end', () => { if (!done) finish(null, Buffer.concat(chunks, bytes)); });
}

function fetchOrigin(port, path) {
  return new Promise((resolve, reject) => {
    const out = request({ host: '127.0.0.1', port, path, method: 'GET',
      maxHeaderSize: 24576, agent: false }, (response) => {
      collectSmallBody(response, 16384, (e, body) => e ? reject(e) : resolve({
        status: response.statusCode, raw: response.rawHeaders, body,
      }));
    });
    out.on('error', reject);
    out.setTimeout(4000, () => out.destroy(new Error('lab upstream timeout')));
    out.end();
  });
}

function simpleEdgeReply(stream, status, code) {
  stream.respond({ ':status': status, [routingHeader]: code, date: labDate, 'content-length': '0' });
  stream.end();
}

async function gateway(tls, upstreamPort, budget) {
  const server = createSecureServer({ ...tls, allowHTTP1: false, minVersion: 'TLSv1.3' });
  const sessions = new Set();
  server.on('session', (session) => {
    sessions.add(session);
    session.on('error', () => {}); // Client still observes any failure.
    session.on('close', () => sessions.delete(session));
  });
  server.on('stream', async (stream, headers) => {
    stream.on('error', () => {}); // Peer can reset an in-flight test stream.
    try {
      if (headers[':method'] !== 'GET' || typeof headers[':path'] !== 'string' ||
          !/^\/fixture\/[a-z-]+(?:\?sample=[a-z-]+)?$/.test(headers[':path'])) {
        simpleEdgeReply(stream, 400, 'unsupported-request');
        return;
      }
      const main = await fetchOrigin(upstreamPort, headers[':path']);
      if (stream.destroyed) return;
      if (main.status !== 200) {
        simpleEdgeReply(stream, 502, 'upstream-unexpected-status');
        return;
      }
      const fields = [];
      for (const k of H2_PROOF_FIELDS) {
        const values = rawValues(main.raw, k);
        if (values.length !== 1) {
          simpleEdgeReply(stream, 502, 'ambiguous-upstream-proof-fields');
          return;
        }
        fields.push(k, values[0]);
      }
      const outgoing = [':status', String(main.status), ...fields, 'date', labDate,
        'content-length', String(main.body.length), routingHeader, 'forwarded'];
      if (h2FieldSectionBytes(outgoing) > budget) {
        simpleEdgeReply(stream, 502, 'edge-field-budget');
        return;
      }
      stream.respond(outgoing);
      stream.end(main.body);
    } catch {
      if (!stream.destroyed && !stream.headersSent) simpleEdgeReply(stream, 502, 'upstream-error');
      else if (!stream.destroyed) stream.close();
    }
  });
  const port = await listen(server);
  return { service: 'https://127.0.0.1:' + port, budget, stop: async () => {
    for (const session of sessions) session.destroy();
    await complete(server);
  } };
}

function buildFixture(edge, path, signedResourceUrl, signers, placement, variant) {
  const payment = Buffer.from(JSON.stringify({ success: true })).toString('base64');
  const data = { ...payload, resourceUrl: signedResourceUrl };
  const artifact = jws(old, data);
  const receiptDocument = { success: true, extensions: { 'offer-receipt': { info: { receipt: artifact } } } };
  const body = Buffer.from(placement === 'body-lab' ? JSON.stringify(receiptDocument) : hello);
  const header = placement === 'header' ? Buffer.from(JSON.stringify(receiptDocument)).toString('base64') : payment;
  const signed = wireHttp(baselineMessage(signedResourceUrl, body, header), signers);
  const raw = [...signed.rawHeaders];
  if (variant === 'duplicate-header') raw.push('Payment-Response', header);
  if (variant === 'alter-payment') raw[1] = payment;
  const actualBody = variant === 'alter-body' ? Buffer.concat([body, Buffer.from(' changed')]) : body;
  const resolve = pinnedKeys([pin(old, 'http', undefined, undefined, edge.service),
    pin(classical, 'http', undefined, undefined, edge.service),
    pin(old, 'receipt', undefined, undefined, edge.service)]);
  const url = edge.service + path;
  return { path, url, placement, variant, raw, body: actualBody,
    http: { resolve, now: NOW, labels: Object.fromEntries(signers.map(([k, v]) => [k, v.alg])) },
    receipt: { resolve, now: NOW, expected: { resourceUrl: url, payer: data.payer, network: data.network } } };
}

async function openSession(service, cert) {
  // The single-use lab cert is explicitly trusted. Certificate checks remain enabled.
  const session = connect(service, { ...(cert ? { ca: cert } : {}), rejectUnauthorized: true,
    minVersion: 'TLSv1.3' });
  session.on('error', () => {});
  session.setTimeout(5000, () => session.destroy(new Error('lab HTTP/2 session timeout')));
  try {
    await once(session, 'connect');
    const { alpnProtocol, authorized } = session.socket;
    if (alpnProtocol !== 'h2' || !authorized) throw new Error('expected authenticated HTTP/2 connection');
    return session;
  } catch (e) {
    session.destroy();
    throw e;
  }
}

function h2Fetch(session, c) {
  return new Promise((resolve, reject) => {
    const stream = session.request({ ':path': c.path, ':method': 'GET',
      'x-forwarded-host': 'ignored.invalid' }, { endStream: true });
    let status, raw, edge;
    stream.once('response', (headers, _flags, rawFields) => {
      status = headers[':status'];
      raw = rawFields;
      edge = headers[routingHeader];
    });
    stream.once('aborted', () => reject(new Error('HTTP/2 response aborted')));
    stream.setTimeout(4000, () => stream.destroy(new Error('lab HTTP/2 stream timeout')));
    collectSmallBody(stream, 16384, (err, body) => {
      if (err) reject(err);
      else if (!raw || typeof status !== 'number') reject(new Error('missing HTTP/2 response HEADERS'));
      else resolve({ message: { status, body, rawHeaders: raw, url: c.url, method: 'GET' },
        edge, rawSectionBytes: h2FieldSectionBytes(raw) });
    });
  });
}

function assess(response, c, clientBudget) {
  const { message, edge, rawSectionBytes } = response;
  const info = { status: message.status, edge, rawSectionBytes };
  if (edge === 'edge-field-budget') return { ...info, outcome: 'edge-field-overflow' };
  if (edge === 'ambiguous-upstream-proof-fields') return { ...info, outcome: 'edge-ambiguous-proof-fields' };
  if (message.status !== 200 || edge !== 'forwarded') throw new Error('unexpected lab edge response: ' + edge);
  if (rawSectionBytes > clientBudget) return { ...info, outcome: 'client-field-overflow' };
  try {
    if (c.placement === 'none') verifyHttp(message, { ...c.http, profile: 'boundResponse' });
    else verifySettlementReceipt(message, { http: c.http, receipt: c.receipt, placement: c.placement });
    return { ...info, outcome: 'verified' };
  } catch (e) { return { ...info, outcome: 'proof-rejected', reason: e.message }; }
}

export async function h2Probe() {
  const tls = await localTLS();
  const live = new Map();
  const upstream = createServer((req, res) => {
    const c = live.get(req.url);
    if (!c) return res.writeHead(404).end();
    res.sendDate = false;
    res.writeHead(200, [...c.raw, 'Content-Length', String(c.body.length), 'Connection', 'close']);
    return res.end(c.body);
  });
  const upstreamPort = await listen(upstream);
  const gateways = [];
  const rows = [], controls = [];
  let handshake;
  try {
    for (const cap of caps) gateways.push(await gateway(tls, upstreamPort, cap));
    for (const edge of gateways) {
      // Use case-specific paths so each origin signature is bound to its actual gateway URL.
      const cases = fixtureFormats.map(([id, signers, placement]) => {
        const path = '/fixture/' + id + '?sample=' + ({4096:'small',8192:'medium',16384:'wide'})[edge.budget];
        return [id, buildFixture(edge, path, edge.service + path, signers, placement, 'pass')];
      });
      for (const [, c] of cases) live.set(c.path, c);
      const session = await openSession(edge.service, tls.cert);
      try {
        handshake = { alpn: session.socket.alpnProtocol, tls: session.socket.getProtocol(), authorized: session.socket.authorized };
        const fetched = await Promise.all(cases.map(async ([id, c]) => [id, c, await h2Fetch(session, c)]));
        for (const [id, c, response] of fetched) {
          for (const cap of caps) rows.push({ fixture: id, edgeBudget: edge.budget, clientBudget: cap,
            ...assess(response, c, cap) });
        }
        if (edge.budget === 16384) {
          const extra = ['duplicate-header', 'alter-payment', 'alter-body', 'wrong-target'].map((variant) => {
            const path = '/fixture/' + variant;
            const signUrl = edge.service + path + (variant === 'wrong-target' ? '?sample=wrong' : '');
            const location = variant === 'alter-body' ? 'body-lab' : 'header';
            const c = buildFixture(edge, path, signUrl, [['pq', old]], location, variant);
            live.set(path, c);
            return c;
          });
          const run = await Promise.all(extra.map(async (c) => ({
            variant: c.variant, ...assess(await h2Fetch(session, c), c, 16384),
          })));
          controls.push(...run);
        }
      } finally { session.destroy(); }
    }
    try {
      const untrusted = await openSession(gateways[0].service);
      untrusted.destroy();
      controls.push({ variant: 'untrusted-tls', outcome: 'unexpectedly-connected' });
    } catch (e) {
      if (e.code !== 'DEPTH_ZERO_SELF_SIGNED_CERT') throw e;
      controls.push({ variant: 'untrusted-tls', outcome: 'certificate-rejected', code: e.code });
    }
    return { runtime: process.version, handshake, scope: 'local HTTP/2 over TLS to gateway; HTTP/1.1 upstream',
      accounting: 'uncompressed RFC 9113 field-section bytes; both limits enforced by lab code, not HPACK lengths',
      rows, controls };
  } finally {
    await Promise.all(gateways.map((edge) => edge.stop()));
    await complete(upstream);
  }
}
