import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createSecureServer } from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import { test } from 'node:test';
import { localTLS } from './h2-probe.mjs';
import { startProxy } from './proxy-probe.mjs';
import { startCanary } from './staging-origin.mjs';
import { runStagingProbe } from './staging-probe.mjs';
import { canaryPath } from './staging-profile.mjs';

async function listening(server) {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  return server.address().port;
}
function cleanup(t, server) {
  t.after(() => new Promise(resolve => server.close(resolve)));
}

test('canary probes verify all four modes against freshly signed HTTP/1.1 responses', async t => {
  const canary = await startCanary();
  t.after(canary.stop);
  const statuses = await Promise.all(['ed-inline','pqc-inline','dual-inline','pqc-body'].map(id =>
    runStagingProbe({ manifest: canary.manifest, id })));
  assert.deepEqual(statuses.map(r => r.signatureAlgorithms), [
    ['EdDSA'], ['ML-DSA-65'], ['EdDSA','ML-DSA-65'], ['ML-DSA-65'],
  ]);
  assert.deepEqual(statuses.map(r => r.placement), ['header','header','header','body-lab']);
  assert.ok(statuses.every(r => r.outcome === 'verified' && !r.settlementVerifiedOnChain));
});

test('a real local reverse proxy with 8 KiB upstream buffer passes the canary body but not inline PQC', async t => {
  let canary;
  const bridge = createServer(async (req, res) => {
    if (!canary) return res.writeHead(503).end();
    const response = await fetch(canary.localOrigin + req.url);
    res.writeHead(response.status, [...response.headers.entries()].flat());
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  const bridgePort = await listening(bridge);
  cleanup(t, bridge);
  const proxy = await startProxy(bridgePort, 8192, 'pass');
  t.after(proxy.stop);
  canary = await startCanary({ publicOrigin: proxy.origin });
  t.after(canary.stop);
  const result = await runStagingProbe({ manifest: canary.manifest, id: 'pqc-body', maxHeaderBytes: 8192 });
  assert.equal(result.outcome, 'verified');
  await assert.rejects(runStagingProbe({ manifest: canary.manifest, id: 'pqc-inline' }), /unexpected HTTP status: 502/);
});

test('fresh challenge rejects a cached response even while its signatures are still within time bounds', async t => {
  let canary, cached;
  const observed = [];
  const edge = createServer(async (req, res) => {
    observed.push(req.url);
    if (!cached) {
      const r = await fetch(canary.localOrigin + req.url);
      cached = { status: r.status, fields: [...r.headers.entries()].flat(), bytes: Buffer.from(await r.arrayBuffer()) };
    }
    res.writeHead(cached.status, cached.fields);
    res.end(cached.bytes);
  });
  const port = await listening(edge);
  cleanup(t, edge);
  canary = await startCanary({ publicOrigin: 'http://127.0.0.1:' + port });
  t.after(canary.stop);
  assert.equal((await runStagingProbe({ manifest: canary.manifest, id: 'pqc-body' })).outcome, 'verified');
  await assert.rejects(runStagingProbe({ manifest: canary.manifest, id: 'pqc-body' }), /signature verification failed/);
  assert.notEqual(observed[0], observed[1]);
});

test('staging HTTPS/h2 verifies the configured certificate and enforces its field budget', async t => {
  const tls = await localTLS();
  let canary;
  const edge = createSecureServer({ ...tls, allowHTTP1: false });
  edge.on('stream', async (stream, h) => {
    stream.on('error', () => {});
    const r = await fetch(canary.localOrigin + h[':path']);
    const fields = [':status', String(r.status)];
    for (const name of ['payment-response','signature','signature-input','content-digest','cache-control']) {
      fields.push(name, r.headers.get(name));
    }
    if (!stream.destroyed) {
      stream.respond(fields);
      stream.end(Buffer.from(await r.arrayBuffer()));
    }
  });
  const port = await listening(edge);
  cleanup(t, edge);
  canary = await startCanary({ publicOrigin: 'https://127.0.0.1:' + port });
  t.after(canary.stop);
  const options = { manifest: canary.manifest, protocol: 'h2', maxHeaderBytes: 8192, ca: tls.cert };
  const result = await runStagingProbe({ ...options, id:'pqc-body' });
  assert.equal(result.tls.authorized, true);
  assert.equal(result.tls.alpn, 'h2');
  await assert.rejects(runStagingProbe({ ...options, id:'pqc-inline' }), /header section exceeds/);
  await assert.rejects(runStagingProbe({ ...options, id:'pqc-body', ca: undefined }),
    { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
});

test('probe does not follow redirects and accepts only the pinned origin', async t => {
  let requests = 0, redirected = 0;
  const edge = createServer((req, res) => {
    requests++;
    if (req.url === '/other') { redirected++; return res.writeHead(200).end(); }
    res.writeHead(302, { Location: '/other' }).end();
  });
  const port = await listening(edge);
  cleanup(t, edge);
  const canary = await startCanary({ publicOrigin: 'http://127.0.0.1:' + port });
  t.after(canary.stop);
  await assert.rejects(runStagingProbe({ manifest: canary.manifest, id: 'pqc-body' }), /HTTP status: 302/);
  await assert.rejects(runStagingProbe({
    manifest: { ...canary.manifest, origin: canary.localOrigin }, id: 'pqc-body',
  }), /invalid pretrusted canary manifest/);
  assert.equal(requests, 1);
  assert.equal(redirected, 0);
});

test('staging HTTPS/1.1 records authenticated TLS without requiring h2', async t => {
  const tls = await localTLS();
  let canary;
  const front = createHttpsServer(tls, async (req, res) => {
    const origin = await fetch(canary.localOrigin + req.url);
    res.writeHead(origin.status, [...origin.headers.entries()].flat());
    res.end(Buffer.from(await origin.arrayBuffer()));
  });
  const port = await listening(front);
  cleanup(t, front);
  canary = await startCanary({ publicOrigin: 'https://127.0.0.1:' + port });
  t.after(canary.stop);
  const r = await runStagingProbe({ manifest: canary.manifest, id: 'pqc-body', ca: tls.cert });
  assert.equal(r.protocol, 'h1');
  assert.deepEqual(r.tls, { authorized: true, version: 'TLSv1.3' });
});

test('only synthetic GET requests are accepted and the origin marks responses no-store', async t => {
  const canary = await startCanary();
  t.after(canary.stop);
  const url = canary.localOrigin + canaryPath('pqc-body', 'a'.repeat(32));
  const good = await fetch(url);
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('cache-control'), 'no-store');
  await good.arrayBuffer();
  for (const [target, options] of [
    [url, { method: 'POST' }],
    [url, { headers: { 'payment-signature': '' } }],
    [canary.localOrigin + '/', {}],
  ]) {
    const r = await fetch(target, options);
    assert.equal(r.status, 404);
    assert.equal(r.headers.get('payment-response'), null);
    await r.arrayBuffer();
  }
});
