import assert from 'node:assert/strict';
import { test } from 'node:test';
import { h2FieldSectionBytes, h2Probe } from './h2-probe.mjs';

let result;
const scenario = () => (result ??= h2Probe());
function row(data, fixture, edgeBudget, clientBudget) {
  const row = data.rows.find((x) => x.fixture === fixture && x.edgeBudget === edgeBudget &&
    x.clientBudget === clientBudget);
  assert.ok(row, 'scenario is missing');
  return row;
}
function control(data, variant) {
  const x = data.controls.find((r) => r.variant === variant);
  assert.ok(x, 'control is missing');
  return x;
}

test('HTTP/2 uncompressed account includes status, length in bytes and per-field overhead', () => {
  assert.equal(h2FieldSectionBytes([':status', '200', 'x-test', 'é']), 82);
  assert.throws(() => h2FieldSectionBytes([':status']), /invalid/);
  assert.throws(() => h2FieldSectionBytes([':status', 200]), /invalid/);
});

test('TLS 1.3 negotiates h2 and validates the certificate, without opting out of trust checks', async () => {
  const data = await scenario();
  assert.deepEqual(data.handshake, { alpn: 'h2', tls: 'TLSv1.3', authorized: true });
  assert.equal(control(data, 'untrusted-tls').outcome, 'certificate-rejected');
  assert.equal(control(data, 'untrusted-tls').code, 'DEPTH_ZERO_SELF_SIGNED_CERT');
});

test('HTTP/2 at 8 KiB keeps the PQC body receipt and the classical inline receipt verifiable', async () => {
  const data = await scenario();
  for (const item of ['pqc-http', 'pqc-body', 'ed-inline']) {
    const r = row(data, item, 8192, 8192);
    assert.equal(r.outcome, 'verified', item);
    assert.ok(r.rawSectionBytes < 8192, item);
  }
});

test('PQC inline and dual inline are rejected at the actual constrained lab layer', async () => {
  const data = await scenario();
  for (const item of ['pqc-inline', 'dual-inline']) {
    assert.equal(row(data, item, 8192, 16384).outcome, 'edge-field-overflow');
    const reached = row(data, item, 16384, 8192);
    assert.equal(reached.status, 200); // The frames reached the client, then its app budget rejected them.
    assert.equal(reached.outcome, 'client-field-overflow');
    assert.equal(row(data, item, 16384, 16384).outcome, 'verified');
    assert.ok(reached.rawSectionBytes > 8192 && reached.rawSectionBytes < 16384);
  }
});

test('conversion rejects duplicate proof fields and detects changes to headers, body and requested URL', async () => {
  const data = await scenario();
  assert.equal(control(data, 'duplicate-header').outcome, 'edge-ambiguous-proof-fields');
  for (const [name, reason] of [
    ['alter-payment', 'signature verification failed'], ['alter-body', 'body digest mismatch'],
    ['wrong-target', 'signature verification failed'],
  ]) {
    const x = control(data, name);
    assert.equal(x.status, 200);
    assert.equal(x.outcome, 'proof-rejected');
    assert.equal(x.reason, reason);
  }
});

test('full multiplexed matrix has the expected result in each field-budget combination', async () => {
  const data = await scenario();
  assert.equal(data.rows.length, 54);
  assert.equal(data.controls.length, 5);
  for (const r of data.rows) {
    const required = r.fixture === 'ed-http' ? 4096 :
      ['dual-inline', 'pqc-inline'].includes(r.fixture) ? 16384 : 8192;
    assert.equal(r.outcome, r.edgeBudget < required ? 'edge-field-overflow' :
      r.clientBudget < required ? 'client-field-overflow' : 'verified', JSON.stringify(r));
  }
});
