// Local HTTP/1.1 measurement only. No external URLs are dialed.
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { Buffer } from 'node:buffer';
import { ML, ED, pinnedKeys, verifyHttp, verifyReceipt } from './verify.mjs';
import { baselineMessage, classical, jws, old, payload, pin, wireHttp, NOW } from './fixtures.mjs';

function asPairs(headers) {
  const out = {};
  for (let i = 0; i < headers.length; i += 2) out[headers[i]] = headers[i + 1];
  return out;
}
function received(url, cap) {
  return new Promise((resolve, reject) => {
    const req = request(url, { maxHeaderSize: cap, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve({ url, method: 'GET', status: res.statusCode,
        rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(3000, () => req.destroy(new Error('loopback timeout')));
    req.on('error', reject);
    req.end();
  });
}
export async function probeIncoming() {
  let origin, resolve;
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    try {
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      verifyHttp({ url: origin + req.url, method: req.method, rawHeaders: req.rawHeaders,
        body: Buffer.concat(chunks) }, { profile: 'agentRequest', tag: 'x402-agent', now: NOW, resolve });
      res.writeHead(204).end();
    } catch {
      res.writeHead(400).end();
    }
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  origin = 'http://127.0.0.1:' + server.address().port;
  const url = origin + '/agent-call?t=1';
  resolve = pinnedKeys([pin(old, 'http', undefined, undefined, origin)]);
  try {
    const base = { ...baselineMessage(url), method: 'POST' };
    const wire = wireHttp(base, [['pq', old]], { profile: 'agentRequest', tag: 'x402-agent' });
    function send(target, body) {
      return new Promise((done, reject) => {
        const req = request(target, { method: 'POST', agent: false,
          headers: { ...asPairs(wire.rawHeaders), 'Content-Length': body.length } }, (res) => {
          res.resume();
          res.on('error', reject);
          res.on('end', () => done(res.statusCode));
        });
        req.on('error', reject);
        req.setTimeout(3000, () => req.destroy(new Error('loopback timeout')));
        req.end(body);
      });
    }
    return {
      signed: await send(url, wire.body),
      modifiedTarget: await send(url.replace('t=1', 't=2'), wire.body),
      modifiedBody: await send(url, Buffer.from('different bytes')),
    };
  } finally {
    await new Promise((done, reject) => server.close((e) => e ? reject(e) : done()));
  }
}

export async function measurements() {
  const body = Buffer.from('mock result');
  const cases = [
    { name: 'ed-http', signers: [['ed', classical]] },
    { name: 'ml-http', signers: [['pq', old]] },
    { name: 'dual-http', signers: [['ed', classical], ['pq', old]] },
    { name: 'ed-http+ml-jws-inline', signers: [['ed', classical]], inline: true },
    { name: 'ml-http+ml-jws-inline', signers: [['pq', old]], inline: true },
    { name: 'dual-http+ml-jws-inline', signers: [['ed', classical], ['pq', old]], inline: true },
    { name: 'ml-http+ml-jws-body', signers: [['pq', old]], inBody: true },
  ];
  let origin;
  const server = createServer((req, res) => {
    const c = cases.find((item) => '/' + item.name === req.url);
    if (!c) return res.writeHead(404).end();
    res.sendDate = false;
    res.writeHead(200, { ...asPairs(c.wire.rawHeaders), 'Content-Length': c.wire.body.length,
      Connection: 'close', 'Content-Type': c.inBody ? 'application/json' : 'text/plain' });
    res.end(c.wire.body);
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  origin = 'http://127.0.0.1:' + server.address().port;
  const resolve = pinnedKeys([pin(old, 'http', undefined, undefined, origin),
    pin(old, 'receipt', undefined, undefined, origin), pin(classical, 'http', undefined, undefined, origin),
    pin(classical, 'receipt', undefined, undefined, origin)]);
  try {
    for (const c of cases) {
      c.url = origin + '/' + c.name;
      const p = { ...payload, resourceUrl: c.url };
      c.expected = { resourceUrl: c.url, network: p.network, payer: p.payer };
      c.artifact = jws(old, p);
      const wrapped = { success: true, extensions: { 'offer-receipt': { info: { receipt: c.artifact } } } };
      c.wire = wireHttp(baselineMessage(c.url, c.inBody ? Buffer.from(JSON.stringify(wrapped)) : body,
        Buffer.from(JSON.stringify(c.inline ? wrapped : { success: true })).toString('base64')), c.signers);
    }
    const rows = [];
    for (const c of cases) {
      const row = { case: c.name, signature: asPairs(c.wire.rawHeaders).Signature.length,
        signatureInput: asPairs(c.wire.rawHeaders)['Signature-Input'].length,
        paymentResponse: asPairs(c.wire.rawHeaders)['Payment-Response'].length,
        settings: {} };
      for (const cap of [4096, 8192, 16384]) {
        let message;
        try { message = await received(c.url, cap); }
        catch (e) {
          if (e.code !== 'HPE_HEADER_OVERFLOW') throw e;
          row.settings[cap] = e.code;
          continue;
        }
        const lines = [];
        for (let i = 0; i < message.rawHeaders.length; i += 2) {
          lines.push(message.rawHeaders[i] + ': ' + message.rawHeaders[i + 1]);
        }
        const measured = Buffer.byteLength(lines.join('\r\n') + '\r\n');
        row.headerFieldLinesBytes = measured; // No status line or empty separator.
        verifyHttp(message, { profile: 'boundResponse', resolve, now: NOW,
          labels: Object.fromEntries(c.signers.map(([label, key]) => [label, key.alg])) });
        if (c.inline || c.inBody) {
          const bytes = c.inline ? Buffer.from(asPairs(message.rawHeaders)['Payment-Response'], 'base64') : message.body;
          const receipt = JSON.parse(bytes).extensions['offer-receipt'].info.receipt;
          verifyReceipt(receipt, { resolve, now: NOW, expected: c.expected });
        }
        row.settings[cap] = 'verified';
      }
      rows.push(row);
    }
    const sample = { ...payload, resourceUrl: origin + '/sample' };
    return { node: process.version, openssl: process.versions.openssl, protocol: 'HTTP/1.1 on 127.0.0.1',
      agentRequest: await probeIncoming(),
      crypto: [classical, old].map((k) => {
        const j = jws(k, sample).signature;
        return { alg: k.alg, publicKey: Buffer.from(k.jwk.pub ?? k.jwk.x, 'base64url').length,
          signature: Buffer.from(j.split('.')[2], 'base64url').length, compactJws: j.length };
      }), rows };
  } finally {
    await new Promise((resolveClose, reject) => server.close((e) => e ? reject(e) : resolveClose()));
  }
}
