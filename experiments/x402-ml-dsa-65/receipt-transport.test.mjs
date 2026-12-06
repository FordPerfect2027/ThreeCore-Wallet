import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baselineMessage, corruptReceipt, expected, jws, NOW, old, resolve, URL, wireHttp } from './fixtures.mjs';
import { verifySettlementReceipt } from './receipt-transport.mjs';

const signed = jws(old);
const proof = (receipt = signed) => ({ success: true, extensions: { 'offer-receipt': { info: { receipt } } } });
const bare = () => ({ success: true });
const seal = ({ header = bare(), body = 'local fixture', status = 200 } = {}) => {
  const text = typeof header === 'string' ? header : JSON.stringify(header);
  const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return wireHttp({ ...baselineMessage(URL, bytes, Buffer.from(text).toString('base64')), status }, [['pq', old]]);
};
const options = { http: { resolve, now: NOW }, receipt: { resolve, now: NOW, expected } };
const fromBody = { ...options, placement: 'body-lab' };

test('bound HTTP response and inline JWS both verify for the expected resource', () => {
  const output = verifySettlementReceipt(seal({ header: proof() }), options);
  assert.equal(output.placement, 'header');
  assert.equal(output.signatures[0].kid, old.httpKid);
  assert.equal(output.receipt.kid, old.kid);
});

test('body placement is opt-in and does not fall back to another location', () => {
  const onlyBody = seal({ body: proof() });
  assert.equal(verifySettlementReceipt(onlyBody, fromBody).placement, 'body-lab');
  assert.throws(() => verifySettlementReceipt(onlyBody, options), /missing from configured placement/);
  const onlyHeader = seal({ header: proof() });
  assert.throws(() => verifySettlementReceipt(onlyHeader, fromBody), /unexpected header receipt/);
  assert.throws(() => verifySettlementReceipt(seal({ header: proof(), body: proof() }), fromBody),
    /unexpected header receipt/);
});

test('valid HTTP signature cannot replace verification of the inner JWS', () => {
  const wire = seal({ header: proof(corruptReceipt(signed)) });
  assert.throws(() => verifySettlementReceipt(wire, options), /signature verification failed/);
});

test('valid signatures still require expected resource and successful settlement response', () => {
  const http404 = seal({ header: proof(), status: 404 });
  assert.throws(() => verifySettlementReceipt(http404, options), /status or requested URL/);
  const declined = seal({ header: { ...proof(), success: false } });
  assert.throws(() => verifySettlementReceipt(declined, options), /successful settlement fixture required/);
  const wrong = { ...options, receipt: { ...options.receipt,
    expected: { ...options.receipt.expected, resourceUrl: URL + '?other=1' } } };
  assert.throws(() => verifySettlementReceipt(seal({ header: proof() }), wrong), /status or requested URL/);
});

test('signed but duplicate JSON names and over-budget envelopes are rejected', () => {
  const good = seal({ header: proof() });
  assert.throws(() => verifySettlementReceipt(good, { ...options, maxPaymentBytes: 100 }), /encoding or budget/);
  const receipt = JSON.stringify(proof());
  const duplicated = '{"suc\\u0063ess":false,' + receipt.slice(1);
  assert.throws(() => verifySettlementReceipt(seal({ header: duplicated }), options),
    /duplicate settlement JSON name/);
  assert.throws(() => verifySettlementReceipt(seal({ body: proof() }), { ...fromBody, maxBodyBytes: 100 }),
    /body over budget/);
});
