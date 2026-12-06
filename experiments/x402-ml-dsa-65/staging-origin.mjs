// Synthetic GET endpoints. This origin cannot accept payment or access an RPC.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { baselineMessage, jws, pair, pin, wireHttp } from './fixtures.mjs';
import { ED, ML } from './verify.mjs';
import { canonicalCanaryOrigin, FIXTURE_NETWORK, FIXTURE_PAYER, parseCanaryPath, scenario } from './staging-profile.mjs';

export async function startCanary({ publicOrigin, port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid listen port');
  let origin = publicOrigin === undefined ? undefined : canonicalCanaryOrigin(publicOrigin);
  const ed = pair(ED, 'canary-http-ed'), pq = pair(ML, 'canary-http-pq'), rcpt = pair(ML, 'canary-receipt');
  const byAlg = new Map([[ED, ed], [ML, pq]]);
  const now = Math.floor(Date.now() / 1000);
  const from = now - 10, until = now + 86400;
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 5000,
    headersTimeout: 4000 }, (req, res) => {
    const parsed = parseCanaryPath(req.url);
    if (!parsed || req.method !== 'GET' || Object.hasOwn(req.headers, 'payment-signature') ||
        Object.hasOwn(req.headers, 'x-payment') || Object.hasOwn(req.headers, 'transfer-encoding') ||
        ![undefined, '0'].includes(req.headers['content-length'])) {
      return res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
    }
    const issuedAt = Math.floor(Date.now() / 1000);
    if (issuedAt < from || issuedAt >= until) {
      return res.writeHead(503, { 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
    }
    const { labels, placement } = scenario(parsed.id);
    // Use the configured client-visible origin, never Host or forwarded headers.
    const resourceUrl = origin + req.url;
    const receipt = jws(rcpt, { version: 1, issuedAt, resourceUrl, payer: FIXTURE_PAYER,
      network: FIXTURE_NETWORK });
    const settlement = { success: true, extensions: { 'offer-receipt': { info: { receipt } } } };
    const body = Buffer.from(placement === 'body-lab' ? JSON.stringify(settlement) : 'ThreeCore signed synthetic canary');
    const paymentResponse = Buffer.from(JSON.stringify(placement === 'header' ? settlement :
      { success: true })).toString('base64');
    const signers = Object.entries(labels).map(([label, alg]) => [label, byAlg.get(alg)]);
    const wire = wireHttp(baselineMessage(resourceUrl, body, paymentResponse), signers, { created: issuedAt });
    res.writeHead(200, [...wire.rawHeaders, 'Cache-Control', 'no-store', 'Content-Length',
      String(body.length), 'Content-Type', placement === 'body-lab' ? 'application/json' : 'text/plain',
      'X-ThreeCore-Canary', 'synthetic-v1']);
    res.end(body);
  });
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  const localOrigin = 'http://127.0.0.1:' + server.address().port;
  origin ??= localOrigin;
  const manifest = { version: 1, origin, pins: [
    pin(ed, 'http', from, until, origin), pin(pq, 'http', from, until, origin),
    pin(rcpt, 'receipt', from, until, origin),
  ] };
  return { localOrigin, manifest, stop: async () =>
    new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [publicOrigin, port] = process.argv.slice(2);
  if (!publicOrigin || !port || process.argv.length !== 4) {
    console.error('Usage: node staging-origin.mjs PUBLIC_ORIGIN LISTEN_PORT');
    process.exitCode = 1;
  } else {
    const canary = await startCanary({ publicOrigin, port: Number(port) });
    console.log(JSON.stringify(canary.manifest, null, 2));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void canary.stop());
    console.error('Synthetic origin listening at ' + canary.localOrigin);
  }
}
