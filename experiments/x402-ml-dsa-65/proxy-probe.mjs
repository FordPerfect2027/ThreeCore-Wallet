// Local fixture harness only. The browser and external services are not contacted.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers';
import { baselineMessage, classical, jws, NOW, old, payload, pin, wireHttp } from './fixtures.mjs';
import { pinnedKeys, verifyHttp } from './verify.mjs';
import { verifySettlementReceipt } from './receipt-transport.mjs';

const py = fileURLToPath(new URL('./proxy/loopback_proxy.py', import.meta.url));
const cmd = process.env.THREECORE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const proxyHeader = 'x-threecore-lab-proxy-result';

function fromPairs(pairs) {
  const headers = {};
  for (let i = 0; i < pairs.length; i += 2) headers[pairs[i]] = pairs[i + 1];
  return headers;
}

export async function startProxy(upstreamPort, upstreamBudget, variant) {
  const child = spawn(cmd, [py, '--upstream-port', String(upstreamPort), '--upstream-header-bytes',
    String(upstreamBudget), '--variant', variant], { stdio: ['ignore', 'pipe', 'pipe'] });
  // Keep a handle for cleanup before resolving startup.
  const exit = new Promise((done) => child.once('close', done));
  let stderr = '';
  child.stderr.on('data', (chunk) => { if (stderr.length < 2000) stderr += chunk.toString().slice(0, 2000); });
  const lines = createInterface({ input: child.stdout });
  try {
    const port = await new Promise((resolve, reject) => {
      const alarm = setTimeout(() => reject(new Error('test proxy startup timeout')), 5000);
      const finish = (error, value) => { clearTimeout(alarm); if (error) reject(error); else resolve(value); };
      lines.once('line', (line) => {
        try {
          const { port } = JSON.parse(line);
          if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid proxy port');
          finish(null, port);
        } catch (e) { finish(e); }
      });
      child.once('error', (e) => finish(e));
      child.once('close', (code) => finish(new Error('test proxy exited ' + code + ': ' + stderr)));
    });
    return { origin: 'http://127.0.0.1:' + port, upstreamBudget, variant, stop: async () => {
      child.kill();
      await exit;
      lines.close();
    } };
  } catch (e) {
    child.kill();
    await exit;
    lines.close();
    throw e;
  }
}

function take(url, cap) {
  return new Promise((resolve, reject) => {
    const req = request(url, { maxHeaderSize: cap, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (part) => chunks.push(part));
      res.on('error', reject);
      res.on('end', () => resolve({
        url, method: 'GET', status: res.statusCode, httpVersion: res.httpVersion,
        rawHeaders: res.rawHeaders, headerMap: res.headers, body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('client timed out')));
    req.end();
  });
}

const formats = Object.freeze([
  ['classical-http', [['ed', classical]], 'none'],
  ['pqc-http', [['pq', old]], 'none'],
  ['classical-http-inline', [['ed', classical]], 'header'],
  ['pqc-http-inline', [['pq', old]], 'header'],
  ['pqc-http-body', [['pq', old]], 'body'],
  ['dual-http-inline', [['ed', classical], ['pq', old]], 'header'],
]);

function makeCase(proxy, name, signers, location, path) {
  const url = proxy.origin + path;
  const data = { ...payload, resourceUrl: url };
  const receipt = location === 'none' ? undefined : jws(old, data);
  const record = receipt ? { success: true, extensions: { 'offer-receipt': { info: { receipt } } } } : null;
  const smallPaymentResponse = Buffer.from(JSON.stringify({ success: true })).toString('base64');
  const pay = location === 'header' ? Buffer.from(JSON.stringify(record)).toString('base64') : smallPaymentResponse;
  const body = location === 'body' ? Buffer.from(JSON.stringify(record)) : Buffer.from('fixture proxy result');
  const expected = { payer: data.payer, network: data.network, resourceUrl: data.resourceUrl };
  const wire = wireHttp(baselineMessage(url, body, pay), signers);
  const resolve = pinnedKeys([pin(old, 'http', undefined, undefined, proxy.origin),
    pin(old, 'receipt', undefined, undefined, proxy.origin),
    pin(classical, 'http', undefined, undefined, proxy.origin)]);
  return { name, url, wire, expected, resolve, location,
    labels: Object.fromEntries(signers.map(([label, key]) => [label, key.alg])) };
}

function verifyResponse(message, c) {
  const http = { profile: 'boundResponse', resolve: c.resolve, now: NOW, labels: c.labels };
  if (c.location === 'none') return verifyHttp(message, http);
  return verifySettlementReceipt(message, { http,
    receipt: { resolve: c.resolve, now: NOW, expected: c.expected },
    placement: c.location === 'header' ? 'header' : 'body-lab' });
}

async function inspect(proxy, c, clientBudget) {
  const start = performance.now();
  const row = { proxyVariant: proxy.variant, upstreamBudget: proxy.upstreamBudget,
    clientBudget, name: c.name, receiptLocation: c.location };
  try {
    const m = await take(c.url, clientBudget);
    row.status = m.status;
    row.proxyResult = m.headerMap[proxyHeader];
    row.clientHttpVersion = m.httpVersion;
    // One ": " for each name and one CRLF for each value.
    row.headerFieldLinesBytes = m.rawHeaders.reduce((n, v) => n + Buffer.byteLength(v) + 2, 0);
    if (m.status !== 200) {
      if (m.status !== 502 || m.headerMap[proxyHeader] !== 'upstream-header-over-budget') {
        throw new Error('unexpected proxy response: ' + m.status + ' ' + m.headerMap[proxyHeader]);
      }
      row.outcome = 'proxy-header-overflow';
    } else {
      if (row.proxyResult !== 'forwarded') throw new Error('response did not traverse test proxy');
      try {
        verifyResponse(m, c);
        row.outcome = 'verified';
      } catch (e) {
        row.outcome = 'verification-rejected';
        row.reason = e.message;
      }
    }
  } catch (e) {
    if (e.code !== 'HPE_HEADER_OVERFLOW') throw e;
    row.outcome = 'client-header-overflow';
  }
  row.elapsedMs = Number((performance.now() - start).toFixed(3));
  return row;
}

export async function proxyProbe({ samples = 1 } = {}) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 1000) throw new Error('samples: use 1..1000');
  const routes = new Map();
  const origin = createServer((req, res) => {
    const c = routes.get(req.url);
    if (!c || req.method !== 'GET') return res.writeHead(404).end();
    res.sendDate = false;
    res.writeHead(200, { ...fromPairs(c.wire.rawHeaders), 'Content-Length': c.wire.body.length,
      Connection: 'close', 'Content-Type': c.location === 'body' ? 'application/json' : 'text/plain' });
    res.end(c.wire.body);
  });
  const listening = once(origin, 'listening');
  origin.listen(0, '127.0.0.1');
  await listening;
  const proxies = [];
  try {
    for (const [budget, variant] of [[4096, 'pass'], [8192, 'pass'], [16384, 'pass'],
      [16384, 'change-payment'], [16384, 'change-body']]) {
      proxies.push(await startProxy(origin.address().port, budget, variant));
    }
    const jobs = [];
    for (const [i, proxy] of proxies.entries()) {
      const options = proxy.variant === 'pass' ? formats :
        formats.filter((item) => item[0] === (proxy.variant === 'change-payment' ? 'pqc-http-inline' : 'pqc-http-body'));
      for (const [name, signers, location] of options) {
        const path = '/http-lab/' + i + '/' + name;
        const c = makeCase(proxy, name, signers, location, path);
        routes.set(path, c);
        for (const downstream of proxy.variant === 'pass' ? [8192, 16384] : [16384]) {
          jobs.push([proxy, c, downstream]);
        }
      }
    }
    const rows = [];
    for (let run = 1; run <= samples; run++) {
      for (const args of jobs) rows.push({ sample: run, ...await inspect(...args) });
    }
    const counts = Object.create(null);
    for (const row of rows) counts[row.outcome] = (counts[row.outcome] || 0) + 1;
    return { client: process.version, proxy: 'Python standard-library reverse proxy, loopback only',
      samples, counts, rows };
  } finally {
    await Promise.all(proxies.map((proxy) => proxy.stop()));
    await new Promise((done, reject) => origin.close((e) => e ? reject(e) : done()));
  }
}
