import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ED, ML, httpBase, keyThumbprint, pinnedKeys, verifyHttp, verifyReceipt,
  verifyReceiptPair } from './verify.mjs';
import { NOW, URL, ORIGIN, baselineMessage, classical, corrupt, corruptReceipt, expected, jws,
  next, old, pair, payload, pin, resolve, wireHttp } from './fixtures.mjs';
import { measurements } from './transport.mjs';

const vector = JSON.parse(readFileSync(new globalThis.URL('./testdata/pr-4599.json', import.meta.url), 'utf8'));
const verifiedHttp = (message, options = {}) => verifyHttp(message, {
  profile: 'boundResponse', resolve, now: NOW, ...options,
});
const verifiedReceipt = (receipt, options = {}) => verifyReceipt(receipt, {
  resolve, now: NOW, expected, ...options,
});
const makeHttp = (options = {}) => wireHttp(baselineMessage(), [['pq', old]], options);
function modifyField(message, name, fn) {
  const headers = [...message.rawHeaders];
  const at = headers.findIndex((x, i) => i % 2 === 0 && x.toLowerCase() === name);
  assert.notEqual(at, -1);
  headers[at + 1] = fn(headers[at + 1]);
  return { ...message, rawHeaders: headers };
}
function alterReceipt(receipt, segment, fn) {
  const parts = receipt.signature.split('.');
  parts[segment] = fn(parts[segment]);
  return { ...receipt, signature: parts.join('.') };
}
const dual = { ed: ED, pq: ML };

test('PR #4599 HTTP vector: recompute thumbprint and exact signature base, then verify', () => {
  const time = 1700000000;
  const h = vector.http;
  const id = 'x0kWwvv_AqVn61aqlQHnR3QwLdzUjPE_JWxbqdcwnmc';
  assert.equal(keyThumbprint(vector.jwk, ML), id);
  const message = { url: h.url, method: 'GET', status: h.status,
    rawHeaders: ['Payment-Response', h.paymentResponse, 'Signature-Input', h['signature-input'],
      'Signature', h.signature] };
  assert.equal(httpBase(message, 'draftResponse', h['signature-input'].slice(5)).toString(), h.base);
  const options = { profile: 'draftResponse', now: time, labels: { resp: ML },
    resolve: pinnedKeys([{ jwk: vector.jwk, kid: id, alg: ML, use: 'http', origin: ORIGIN,
      from: time - 1, until: time + 1 }]) };
  assert.equal(verifyHttp(message, options)[0].alg, ML);
  assert.throws(() => verifyHttp(modifyField(message, 'signature', (s) =>
    'resp=:' + corrupt(s.slice(6, -1), 'base64') + ':'), options), /signature verification failed/);
  assert.throws(() => verifyHttp({ ...message, method: 'POST' }, options), /requires GET/);
  assert.throws(() => verifyHttp({ ...message, url: h.url + '?' }, options), /requires GET/);
});

test('PR #4599 offer-receipt Appendix A JWS verifies and a one-bit mutation fails', () => {
  const options = { resolve: pinnedKeys([{ jwk: vector.jwk, kid: 'did:web:api.example.com#key-1',
    alg: ML, use: 'receipt', origin: ORIGIN, from: NOW - 1, until: NOW + 1 }]) };
  assert.deepEqual(verifiedReceipt(vector.receipt, options).payload, payload);
  assert.throws(() => verifiedReceipt(corruptReceipt(vector.receipt), options), /signature verification failed/);
});

test('generated HTTP and receipt signatures verify on the configured ML-DSA key', () => {
  assert.equal(verifiedHttp(makeHttp())[0].kid, old.httpKid);
  assert.equal(verifiedReceipt(jws(old)).kid, old.kid);
});

test('HTTP with omitted alg uses the pinned key and explicit local algorithm policy', () => {
  assert.equal(verifiedHttp(makeHttp({ omitAlg: true }))[0].alg, ML);
  assert.throws(() => verifiedHttp(makeHttp({ omitAlg: true }), { labels: { pq: ED } }), /key not pinned|base64/);
});

test('HTTP Payment-Response and request binding reject modified status, method, URL and header', () => {
  const good = makeHttp();
  for (const changed of [{ ...good, status: 201 }, { ...good, method: 'POST' },
    { ...good, url: URL + '?edition=2' }, { ...good, url: URL + '-other' },
    modifyField(good, 'payment-response', () => 'e31=')]) {
    assert.throws(() => verifiedHttp(changed), /signature verification failed/);
  }
  assert.throws(() => verifiedHttp({ ...good, url: URL.replace('api.', 'other.') }), /key not pinned/);
});

test('HTTP body integrity recomputes a digest and also rejects replacing the digest with the body', () => {
  const good = makeHttp();
  const changed = { ...good, body: Buffer.from('mutated body') };
  assert.throws(() => verifiedHttp(changed), /digest mismatch/);
  const replacement = 'sha-256=:' + createHash('sha256').update(changed.body).digest('base64') + ':';
  assert.throws(() => verifiedHttp(modifyField(changed, 'content-digest', () => replacement)), /signature verification failed/);
});

test('client request profile binds method, target URI and body; tag is configured separately', () => {
  const req = { ...baselineMessage(URL + '?n=1'), method: 'POST' };
  const options = { profile: 'agentRequest', tag: 'x402-agent' };
  const wire = wireHttp(req, [['pq', old]], options);
  assert.equal(verifiedHttp(wire, options)[0].alg, ML);
  assert.throws(() => verifiedHttp({ ...wire, url: URL + '?n=2' }, options), /signature verification failed/);
  assert.throws(() => verifiedHttp(wire, { ...options, tag: 'x402-response' }), /parameters/);
});

test('a signed payment-required response also works in the draft-shaped 402 profile', () => {
  const profile = 'draftRequired';
  const msg = { ...baselineMessage(), status: 402, rawHeaders: ['Payment-Required', 'e30='] };
  assert.equal(verifiedHttp(wireHttp(msg, [['pq', old]], { profile }), { profile })[0].alg, ML);
});

test('HTTP rejects prehashing the signature base and an inconsistent declared algorithm', () => {
  assert.throws(() => verifiedHttp(makeHttp({ transformInput: (b) => createHash('sha256').update(b).digest() })),
    /signature verification failed/);
  assert.throws(() => verifiedHttp(makeHttp({ alterParams: (s) => s.replace('ml-dsa-65', 'ed25519') })),
    /parameters/);
});

test('HTTP and JWS reject ML-DSA signatures made with a nonempty context', () => {
  const context = Buffer.from('threecore-wrong-context-test');
  assert.throws(() => verifiedHttp(makeHttp({ context })), /signature verification failed/);
  assert.throws(() => verifiedReceipt(jws(old, payload, { context })), /signature verification failed/);
});

test('HTTP rejects duplicate field lines and duplicate label members', () => {
  const wire = makeHttp();
  assert.throws(() => verifiedHttp({ ...wire, rawHeaders: [...wire.rawHeaders, 'PAYMENT-RESPONSE', 'e30='] }),
    /duplicate/);
  assert.throws(() => verifiedHttp(modifyField(wire, 'signature', (s) => s + ', pq=:AAAA:')), /duplicate HTTP label/);
  assert.throws(() => verifiedHttp({ ...wire, rawHeaders: [...wire.rawHeaders, 'signature', 'pq=:AAAA:'] }),
    /duplicate/);
});

test('HTTP dual native RFC 9421 labels require both valid signatures, no silent fallback', () => {
  const wire = wireHttp(baselineMessage(), [['ed', classical], ['pq', old]]);
  assert.deepEqual(verifiedHttp(wire, { labels: dual }).map((x) => x.alg), [ED, ML]);
  assert.throws(() => verifiedHttp(wireHttp(baselineMessage(), [['ed', classical]]), { labels: dual }), /wrong HTTP label set/);
  assert.throws(() => verifiedHttp(modifyField(wire, 'signature', (s) =>
    s.replace(/pq=:([^:]+):/, (_, value) => 'pq=:' + corrupt(value, 'base64') + ':')),
    { labels: dual }), /signature verification failed/);
});

test('HTTP key rotation: newer key before activation rejected, overlap accepts both, old expires', () => {
  const usedNext = (delta) => wireHttp(baselineMessage(), [['pq', next]], { created: NOW + delta });
  const usedOld = makeHttp();
  assert.throws(() => verifiedHttp(usedNext(19), { now: NOW + 19 }), /inactive/);
  assert.equal(verifiedHttp(usedNext(20), { now: NOW + 20 })[0].kid, next.httpKid);
  assert.equal(verifiedHttp(usedOld, { now: NOW + 39 })[0].kid, old.httpKid);
  assert.throws(() => verifiedHttp(usedOld, { now: NOW + 40 }), /inactive/);
  assert.equal(verifiedHttp(usedNext(40), { now: NOW + 40 })[0].kid, next.httpKid);
});

test('JWS key rotation: pinned receipt key only usable within its activation window', () => {
  assert.throws(() => verifiedReceipt(jws(next), { now: NOW + 21 }), /inactive/);
  assert.equal(verifiedReceipt(jws(next, { ...payload, issuedAt: NOW + 20 }), { now: NOW + 20 }).kid, next.kid);
  assert.equal(verifiedReceipt(jws(old), { now: NOW + 39 }).kid, old.kid);
  assert.throws(() => verifiedReceipt(jws(old), { now: NOW + 40 }), /inactive/);
  assert.throws(() => verifiedReceipt(jws(next, payload, {
    headerText: JSON.stringify({ alg: ML, kid: old.kid }) })), /signature verification failed/);
});

test('revoked keys are blocked for live use even if signed before revocation', () => {
  const revoked = pinnedKeys(['http', 'receipt'].map((use) =>
    pin(old, use, NOW - 10, NOW + 100, ORIGIN, NOW + 1)));
  assert.equal(verifiedReceipt(jws(old), { resolve: revoked }).kid, old.kid);
  assert.throws(() => verifiedHttp(makeHttp(), { now: NOW + 1, resolve: revoked }), /revoked/);
  assert.throws(() => verifiedReceipt(jws(old), { now: NOW + 1, resolve: revoked }), /revoked/);
});

test('JWS payload tampering, signature tampering, and mismatched expected payer are distinct checks', () => {
  const good = jws(old);
  const modified = alterReceipt(good, 1, (b64) => {
    const t = Buffer.from(b64, 'base64url').toString().replace('8453', '84532');
    return Buffer.from(t).toString('base64url');
  });
  assert.throws(() => verifiedReceipt(modified, { expected: { ...expected, network: 'eip155:84532' } }), /signature verification failed/);
  assert.throws(() => verifiedReceipt(corruptReceipt(good)), /signature verification failed/);
  assert.throws(() => verifiedReceipt(good, { expected: { ...expected, payer: 'another' } }), /expected context/);
});

test('JWS rejects padded or truncated signatures and unrecognized protected parameters', () => {
  const good = jws(old);
  assert.throws(() => verifiedReceipt(alterReceipt(good, 2, (t) => t + '=')), /base64/);
  assert.throws(() => verifiedReceipt(alterReceipt(good, 2, (t) => t.slice(0, -4))), /base64/);
  assert.throws(() => verifiedReceipt(jws(old, payload, { headerText:
    JSON.stringify({ alg: ML, kid: old.kid, jku: 'https://untrusted.invalid/jwks' }) })), /protected header/);
});

test('JWS rejects duplicate header or payload names even with a genuine signature', () => {
  const withHeader = jws(old, payload, { headerText: '{"alg":"EdDSA","alg":"ML-DSA-65","kid":"' + old.kid + '"}' });
  assert.throws(() => verifiedReceipt(withHeader), /duplicate field/);
  const compact = jws(old).signature;
  const raw = Buffer.from(compact.split('.')[1], 'base64url').toString();
  const withPayload = jws(old, payload, { payloadText: '{"version":0,' + raw.slice(1) });
  assert.throws(() => verifiedReceipt(withPayload), /non-canonical/);
});

test('JWS rejects attacker-controlled but self-consistent keys; purpose and origin pins do not mix', () => {
  const unknown = pair(ML, 'unknown');
  assert.throws(() => verifiedReceipt(jws(unknown)), /not pinned/);
  const httpOnly = pinnedKeys([pin(old, 'http')]);
  assert.throws(() => verifiedReceipt(jws(old), { resolve: httpOnly }), /not pinned/);
  const otherOriginOnly = pinnedKeys([pin(old, 'receipt', NOW - 1, NOW + 1, 'https://other.example.com')]);
  assert.throws(() => verifiedReceipt(jws(old), { resolve: otherOriginOnly }), /not pinned/);
});

test('pins reject ML-DSA private fields, algorithm mismatch, bad lengths and key ID reuse', () => {
  const original = pin(old, 'receipt');
  assert.throws(() => pinnedKeys([{ ...original, jwk: { ...old.jwk, priv: 'AA' } }]), /public key/);
  assert.throws(() => pinnedKeys([{ ...original, jwk: { ...old.jwk, alg: ED } }]), /algorithm mismatch/);
  assert.throws(() => pinnedKeys([{ ...original, jwk: { ...old.jwk, pub: 'AA' } }]), /base64/);
  assert.throws(() => pinnedKeys([original, { ...original, jwk: next.jwk }]), /duplicate pin/);
});

test('JWS classical control remains opt-in, and the dual application policy requires matching signed bytes', () => {
  const c = jws(classical), pq = jws(old);
  assert.equal(verifiedReceipt(c, { expectedAlg: ED }).alg, ED);
  assert.throws(() => verifiedReceipt(c), /algorithm mismatch/);
  const policy = { resolve, now: NOW, expected };
  assert.deepEqual(verifyReceiptPair({ classical: c, pq }, policy), payload);
  assert.throws(() => verifyReceiptPair({ classical: c }, policy), /receipt envelope/);
  assert.throws(() => verifyReceiptPair({ classical: c, pq: corruptReceipt(pq) }, policy), /signature verification failed/);
  assert.throws(() => verifyReceiptPair({ classical: c, pq: jws(old, { ...payload, issuedAt: NOW - 1 }) }, policy),
    /different payloads/);
});

test('timestamp bounds are deterministic for both HTTP and JWS', () => {
  assert.throws(() => verifiedHttp(makeHttp({ created: NOW + 1 })), /verification window/);
  assert.throws(() => verifiedHttp(makeHttp(), { now: NOW + 11, maxAge: 10 }), /verification window/);
  assert.throws(() => verifiedReceipt(jws(old, { ...payload, issuedAt: NOW + 1 })), /verification window/);
  assert.throws(() => verifiedReceipt(jws(old), { now: NOW + 11, maxAge: 10 }), /verification window/);
});

test('signature field budget fails closed before cryptographic verification', () => {
  assert.throws(() => verifiedHttp(makeHttp(), { headerBudget: 4096 }), /over budget/);
  assert.equal(verifiedHttp(makeHttp(), { headerBudget: 8192 })[0].alg, ML);
});

test('actual loopback HTTP/1.1 header size: overflow at 4/8 KiB, body placement restores 8 KiB', async () => {
  const output = await measurements();
  assert.deepEqual(output.agentRequest, { signed: 204, modifiedTarget: 400, modifiedBody: 400 });
  const rows = new Map(output.rows.map((r) => [r.case, r]));
  assert.deepEqual(output.crypto.map((k) => [k.publicKey, k.signature]), [[32, 64], [1952, 3309]]);
  assert.equal(output.crypto[1].compactJws - output.crypto[0].compactJws, 4333);
  assert.equal(rows.get('ed-http').settings[4096], 'verified');
  assert.equal(rows.get('ml-http').signature, 4417);
  assert.equal(rows.get('ml-http').settings[4096], 'HPE_HEADER_OVERFLOW');
  assert.equal(rows.get('ml-http').settings[8192], 'verified');
  assert.equal(rows.get('dual-http').settings[8192], 'verified');
  assert.equal(rows.get('ed-http+ml-jws-inline').settings[8192], 'verified');
  for (const name of ['ml-http+ml-jws-inline', 'dual-http+ml-jws-inline']) {
    assert.equal(rows.get(name).settings[8192], 'HPE_HEADER_OVERFLOW');
    assert.equal(rows.get(name).settings[16384], 'verified');
  }
  assert.equal(rows.get('ml-http+ml-jws-body').settings[8192], 'verified');
});
