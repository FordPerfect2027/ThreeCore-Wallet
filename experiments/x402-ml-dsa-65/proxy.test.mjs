import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proxyProbe } from './proxy-probe.mjs';

let result;
const probe = () => (result ??= proxyProbe());
function row(probeResult, name, upstreamBudget, clientBudget, proxyVariant = 'pass') {
  const r = probeResult.rows.find((r) => r.name === name && r.upstreamBudget === upstreamBudget &&
    r.clientBudget === clientBudget && r.proxyVariant === proxyVariant);
  assert.ok(r, 'expected scenario not exercised: ' + [name, upstreamBudget, clientBudget, proxyVariant].join('/'));
  return r;
}

test('4 KiB proxy forwards Ed25519 but rejects a PQC response even with a 16 KiB client', async () => {
  const p = await probe();
  assert.equal(row(p, 'classical-http', 4096, 16384).outcome, 'verified');
  const r = row(p, 'pqc-http', 4096, 16384);
  assert.equal(r.outcome, 'proxy-header-overflow');
  assert.equal(r.status, 502);
  assert.equal(r.proxyResult, 'upstream-header-over-budget');
});

test('8 KiB independently permits signature only, classical + inline receipt, and PQC + body receipt', async () => {
  const p = await probe();
  for (const name of ['pqc-http', 'classical-http-inline', 'pqc-http-body']) {
    const r = row(p, name, 8192, 8192);
    assert.equal(r.outcome, 'verified', name);
    assert.equal(r.proxyResult, 'forwarded');
    assert.equal(r.clientHttpVersion, '1.1');
    assert.ok(r.headerFieldLinesBytes < 8192);
  }
  for (const name of ['pqc-http-inline', 'dual-http-inline']) {
    const r = row(p, name, 8192, 16384);
    assert.equal(r.outcome, 'proxy-header-overflow', name);
  }
});

test('an 8 KiB receiving client can still reject a response the 16 KiB proxy accepted', async () => {
  const p = await probe();
  for (const name of ['pqc-http-inline', 'dual-http-inline']) {
    const tight = row(p, name, 16384, 8192);
    assert.equal(tight.outcome, 'client-header-overflow');
    assert.equal(tight.status, undefined);
    const wide = row(p, name, 16384, 16384);
    assert.equal(wide.outcome, 'verified');
    assert.ok(wide.headerFieldLinesBytes > 8192 && wide.headerFieldLinesBytes < 16384);
  }
});

test('a controlled change at the forwarder cannot silently pass the proof check', async () => {
  const p = await probe();
  for (const [variant, name, reason] of [
    ['change-payment', 'pqc-http-inline', 'signature verification failed'],
    ['change-body', 'pqc-http-body', 'body digest mismatch'],
  ]) {
    const r = row(p, name, 16384, 16384, variant);
    assert.equal(r.outcome, 'verification-rejected');
    assert.equal(r.status, 200);
    assert.equal(r.reason, reason);
  }
});

test('full transport matrix completes without unexpected failures or skips', async () => {
  const p = await probe();
  assert.equal(p.rows.length, 38);
  assert.deepEqual({ ...p.counts }, {
    verified: 20, 'proxy-header-overflow': 14, 'client-header-overflow': 2, 'verification-rejected': 2,
  });
});
