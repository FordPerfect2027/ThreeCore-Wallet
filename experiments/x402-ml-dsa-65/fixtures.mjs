// Synthetic signing helpers for tests only. The verifier does not import this file.
import { generateKeyPairSync, sign } from 'node:crypto';
import { ML, ED, HTTP_PROFILES, contentDigest, httpBase, keyThumbprint, pinnedKeys } from './verify.mjs';

export const NOW = 1703123456;
export const URL = 'https://api.example.com/premium-data';
export const ORIGIN = 'https://api.example.com';
export const PAYEE = '0x857b06519E91e3A54538791bDbb0E22373e36b66';
export const payload = { version: 1, resourceUrl: URL, network: 'eip155:8453', payer: PAYEE, issuedAt: NOW };
export const expected = { resourceUrl: URL, network: payload.network, payer: PAYEE };
export const digest = (bytes) => ['Content-Digest', contentDigest(bytes)];

export function pair(alg, suffix) {
  const { publicKey, privateKey } = generateKeyPairSync(alg === ML ? 'ml-dsa-65' : 'ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return { alg, privateKey, jwk, httpKid: keyThumbprint(jwk, alg),
    kid: 'did:web:api.example.com#' + suffix };
}
export const old = pair(ML, 'old');
export const next = pair(ML, 'next');
export const classical = pair(ED, 'ed');
export function pin(key, use, from = NOW - 100, until = NOW + 500, origin = ORIGIN, revokedAt) {
  return { alg: key.alg, jwk: key.jwk, kid: use === 'http' ? key.httpKid : key.kid,
    use, origin, from, until, revokedAt };
}
export const resolve = pinnedKeys([old, next, classical].flatMap((k) => ['http', 'receipt'].map((use) =>
  pin(k, use, k === next ? NOW + 20 : NOW - 100, k === old ? NOW + 40 : NOW + 500))));
export function baselineMessage(url = URL, body = Buffer.from('mock result'), payment = 'e30=') {
  return { url, method: 'GET', status: 200, body,
    rawHeaders: ['Payment-Response', payment, ...digest(body)] };
}
export function wireHttp(msg, signers, { profile = 'boundResponse', created = NOW,
  tag = 'x402-response', omitAlg = false, alterParams = (s) => s, transformInput = (b) => b,
  context } = {}) {
  const inputs = [], signatures = [];
  for (const [label, key] of signers) {
    const algo = key.alg === ML ? 'ml-dsa-65' : 'ed25519';
    const params = alterParams('(' + HTTP_PROFILES[profile].join(' ') + ');created=' + created +
      ';keyid="' + key.httpKid + '"' + (omitAlg ? '' : ';alg="' + algo + '"') + ';tag="' + tag + '"');
    const signature = sign(null, transformInput(httpBase(msg, profile, params)),
      context === undefined ? key.privateKey : { key: key.privateKey, context });
    inputs.push(label + '=' + params);
    signatures.push(label + '=:' + signature.toString('base64') + ':');
  }
  return { ...msg, rawHeaders: [...msg.rawHeaders, 'Signature-Input', inputs.join(', '),
    'Signature', signatures.join(', ')] };
}
const b64 = (value) => Buffer.from(value).toString('base64url');
export function jws(key, p = payload, { headerText, payloadText, context } = {}) {
  const text = payloadText ?? JSON.stringify(Object.fromEntries(Object.entries(p).sort(([a], [b]) => a < b ? -1 : 1)));
  const input = b64(headerText ?? JSON.stringify({ alg: key.alg, kid: key.kid })) + '.' + b64(text);
  const signature = sign(null, Buffer.from(input), context === undefined ? key.privateKey :
    { key: key.privateKey, context });
  return { format: 'jws', signature: input + '.' + signature.toString('base64url') };
}
export function corrupt(s, mode) {
  const bytes = Buffer.from(s, mode);
  bytes[0] ^= 1;
  return bytes.toString(mode);
}
export function corruptReceipt(r) {
  const [h, p, s] = r.signature.split('.');
  return { ...r, signature: [h, p, corrupt(s, 'base64url')].join('.') };
}
