import { createHash, createPublicKey, verify } from 'node:crypto';
import { TextDecoder } from 'node:util';

export const ML = 'ML-DSA-65';
export const ED = 'EdDSA'; // Ed25519 only, as the classical x402 JWS control.
const ALGS = new Map([
  [ML, { http: 'ml-dsa-65', type: 'ml-dsa-65', sig: 3309 }],
  [ED, { http: 'ed25519', type: 'ed25519', sig: 64 }],
]);
const HASH = (value) => createHash('sha256').update(value).digest();
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const fail = (reason) => { throw new Error(reason); };
const check = (condition, reason) => { if (!condition) fail(reason); };
const epoch = (x) => Number.isSafeInteger(x) && x >= 0;
const labelRE = /^[a-z][a-z0-9_-]{0,31}$/;
const thumbRE = /^[A-Za-z0-9_-]{43}$/;
const didRE = /^did:[a-z0-9]+:[A-Za-z0-9.:%_-]+#[A-Za-z0-9._%-]+$/;
const has = (o, key) => Object.hasOwn(o, key);

function b64(text, mode, max, exact) {
  const alphabet = mode === 'base64url' ? /^[A-Za-z0-9_-]+$/ : /^[A-Za-z0-9+/]+={0,2}$/;
  check(typeof text === 'string' && text.length <= 4 * Math.ceil(max / 3) && alphabet.test(text),
    'invalid base64 encoding');
  const bytes = Buffer.from(text, mode);
  check(bytes.length <= max && (exact === undefined || exact === bytes.length) &&
    bytes.toString(mode) === text, 'invalid base64 length or encoding');
  return bytes;
}

function plainRecord(value) {
  return value !== null && typeof value === 'object' &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function strictFields(o, required, optional = []) {
  return plainRecord(o) && required.every((k) => has(o, k)) &&
    Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
}

// RFC 7638 / RFC 9964 required members only, in lexicographic order.
function normalizeKey(jwk, alg) {
  const configuration = ALGS.get(alg);
  check(configuration && plainRecord(jwk) &&
    !['priv', 'd', 'p', 'q', 'k'].some((k) => has(jwk, k)), 'public key required');
  if (alg === ML) {
    check(jwk.kty === 'AKP' && jwk.alg === ML, 'ML-DSA key type/algorithm mismatch');
    b64(jwk.pub, 'base64url', 1952, 1952);
    return { alg: ML, kty: 'AKP', pub: jwk.pub };
  }
  check(jwk.kty === 'OKP' && jwk.crv === 'Ed25519' &&
    (!has(jwk, 'alg') || [ED, 'Ed25519'].includes(jwk.alg)), 'Ed25519 key type/algorithm mismatch');
  b64(jwk.x, 'base64url', 32, 32);
  return { crv: 'Ed25519', kty: 'OKP', x: jwk.x };
}

export function keyThumbprint(jwk, alg) {
  return HASH(JSON.stringify(normalizeKey(jwk, alg))).toString('base64url');
}

function serviceUrl(input) {
  check(typeof input === 'string' && input.length <= 2048 && /^[!-~]+$/.test(input), 'invalid URL');
  const url = new URL(input);
  check(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
    !input.includes('#') && input === url.href &&
    (url.protocol === 'https:' || url.hostname === '127.0.0.1'), 'URL outside lab profile');
  return url;
}

// The relying party supplies pins out of band. No automatic DID/JWK/directory fetch.
export function pinnedKeys(entries) {
  const keys = new Map();
  for (const item of entries) {
    const { origin, use, kid, alg, jwk, from, until, revokedAt } = item;
    check(serviceUrl(origin + '/').origin === origin && ['http', 'receipt'].includes(use) &&
      epoch(from) && epoch(until) && from < until && (revokedAt === undefined || epoch(revokedAt)),
    'invalid key pin scope or dates');
    const publicJwk = normalizeKey(jwk, alg);
    check(use === 'http' ? kid === keyThumbprint(publicJwk, alg) :
      typeof kid === 'string' && kid.length <= 256 && didRE.test(kid), 'invalid key ID');
    if (has(jwk, 'kid')) check(jwk.kid === kid, 'key ID mismatch');
    const id = JSON.stringify([origin, use, kid]);
    check(!keys.has(id), 'duplicate pin - key IDs must not be reassigned');
    const publicKey = createPublicKey({ key: publicJwk, format: 'jwk' });
    check(publicKey.asymmetricKeyType === ALGS.get(alg).type, 'unexpected imported key type');
    keys.set(id, { alg, publicKey, from, until, revokedAt });
  }
  return ({ origin, use, kid, alg, now, signedAt }) => {
    const key = keys.get(JSON.stringify([origin, use, kid]));
    check(key && key.alg === alg, 'key not pinned for origin, use, and algorithm');
    check(epoch(now) && epoch(signedAt) && now >= key.from && now < key.until &&
      signedAt >= key.from && signedAt < key.until && (key.revokedAt === undefined || now < key.revokedAt),
    'key inactive or revoked');
    return key.publicKey;
  };
}

function checkedSignature(alg, input, key, signature) {
  const configuration = ALGS.get(alg);
  check(configuration && key.asymmetricKeyType === configuration.type &&
    signature.length === configuration.sig && verify(null, input, key, signature),
  'signature verification failed');
}

function timeWindow(now, signedAt, maxAge, skew) {
  check(epoch(now) && epoch(signedAt) && epoch(maxAge) && epoch(skew) &&
    signedAt - now <= skew && now - signedAt <= maxAge, 'timestamp outside verification window');
}

// Deliberately small subset of RFC 9421/8941/9651. Other forms fail closed.
const AUTH = '"@authority";req';
const PATH = '"@path";req';
export const HTTP_PROFILES = Object.freeze({
  draftResponse: Object.freeze(['"@status"', '"payment-response"', AUTH, PATH]),
  draftRequired: Object.freeze(['"@status"', '"payment-required"', AUTH, PATH]),
  boundResponse: Object.freeze(['"@status"', '"payment-response"', '"@method";req',
    '"@target-uri";req', '"content-digest"']),
  agentRequest: Object.freeze(['"@method"', '"@target-uri"', '"content-digest"']),
});
function field(msg, name) {
  const values = [];
  check(Array.isArray(msg.rawHeaders) && msg.rawHeaders.length % 2 === 0, 'raw header pairs required');
  for (let i = 0; i < msg.rawHeaders.length; i += 2) {
    if (msg.rawHeaders[i].toLowerCase() === name) values.push(msg.rawHeaders[i + 1]);
  }
  check(values.length === 1 && typeof values[0] === 'string' &&
    /^[\x20-\x7e\t]+$/.test(values[0]), 'missing, duplicate, or invalid ' + name);
  const value = values[0].replace(/^[ \t]+|[ \t]+$/g, '');
  check(value.length > 0, 'empty ' + name);
  return value;
}
export function contentDigest(body) {
  check(Buffer.isBuffer(body), 'body bytes must be a Buffer');
  return 'sha-256=:' + HASH(body).toString('base64') + ':';
}
function requestMethod(msg) {
  check(typeof msg.method === 'string' && /^[A-Z]{1,20}$/.test(msg.method), 'invalid request method');
  return msg.method;
}
export function httpBase(message, profile, params) {
  const components = HTTP_PROFILES[profile];
  check(Array.isArray(components), 'unknown HTTP profile');
  const url = serviceUrl(message.url);
  if (profile === 'draftResponse' || profile === 'draftRequired') {
    // The published example does not cover query or method. Narrow this profile to GET without query.
    check(message.method === 'GET' && !message.url.includes('?'), 'draft example requires GET without query');
  }
  return Buffer.from([...components.map((component) => {
    let value;
    switch (component) {
      case '"@status"':
        check(Number.isInteger(message.status) && message.status >= 100 && message.status <= 599,
          'invalid status'); value = String(message.status); break;
      case AUTH: value = url.host; break;
      case PATH: value = url.pathname; break;
      case '"@method"':
      case '"@method";req': value = requestMethod(message); break;
      case '"@target-uri"':
      case '"@target-uri";req': value = url.href; break;
      case '"content-digest"':
        value = field(message, 'content-digest');
        check(value === contentDigest(message.body), 'body digest mismatch'); break;
      default:
        value = field(message, component.slice(1, -1));
        check(/^[A-Za-z0-9+/=_-]+$/.test(value), 'invalid payment field');
    }
    return component + ': ' + value;
  }), '"@signature-params": ' + params].join('\n'));
}

function dictionary(value, max) {
  check(value.length <= max, 'signature field over budget');
  const map = new Map();
  const members = value.split(/,[ \t]*/);
  check(members.length <= 2, 'too many signatures');
  for (const member of members) {
    const i = member.indexOf('=');
    const label = member.slice(0, i);
    check(i > 0 && labelRE.test(label) && !map.has(label), 'invalid or duplicate HTTP label');
    map.set(label, member.slice(i + 1));
  }
  return map;
}
const metadata = /^;created=(0|[1-9][0-9]{0,14});keyid="([A-Za-z0-9_-]{43})"(?:;alg="([a-z0-9-]+)")?;tag="([a-z0-9-]{1,32})"$/;
const DEFAULT_HTTP_LABELS = Object.freeze({ pq: ML });

export function verifyHttp(message, { profile, resolve, now, maxAge = 300, skew = 0,
  labels = DEFAULT_HTTP_LABELS, headerBudget = 8192, tag = 'x402-response' }) {
  const components = HTTP_PROFILES[profile];
  check(Array.isArray(components) && epoch(headerBudget) && plainRecord(labels), 'invalid HTTP policy');
  const expected = Object.entries(labels);
  check(expected.length > 0 && expected.length <= 2 &&
    new Set(expected.map(([, alg]) => alg)).size === expected.length &&
    expected.every(([label, alg]) => labelRE.test(label) && ALGS.has(alg)), 'invalid signature policy');
  const input = field(message, 'signature-input');
  const sig = field(message, 'signature');
  check(Buffer.byteLength(input) + Buffer.byteLength(sig) <= headerBudget, 'signature fields over budget');
  const inputs = dictionary(input, headerBudget), signatures = dictionary(sig, headerBudget);
  check(inputs.size === expected.length && signatures.size === expected.length, 'wrong HTTP label set');
  const prefix = '(' + components.join(' ') + ')';
  const origin = serviceUrl(message.url).origin;
  return expected.map(([label, alg]) => {
    const params = inputs.get(label), binary = signatures.get(label);
    check(typeof params === 'string' && params.startsWith(prefix) &&
      typeof binary === 'string' && binary.startsWith(':') && binary.endsWith(':'),
    'required HTTP signature missing or wrong component list');
    const m = metadata.exec(params.slice(prefix.length));
    check(m && (!m[3] || m[3] === ALGS.get(alg).http) && m[4] === tag,
      'HTTP signature parameters do not match policy');
    const created = Number(m[1]), kid = m[2];
    timeWindow(now, created, maxAge, skew);
    const raw = b64(binary.slice(1, -1), 'base64', ALGS.get(alg).sig, ALGS.get(alg).sig);
    const key = resolve({ origin, use: 'http', kid, alg, now, signedAt: created });
    checkedSignature(alg, httpBase(message, profile, params), key, raw);
    return { label, alg, kid, created };
  });
}

// The receipt schema in this lab has only scalar values and fixed field names.
// Sorting those keys + JSON serialization suffices for its JCS subset. No generic JCS parser.
function flatCanonical(record) {
  return '{' + Object.keys(record).sort().map((k) => JSON.stringify(k) + ':' +
    JSON.stringify(record[k])).join(',') + '}';
}
function receiptPayload(bytes) {
  const raw = utf8.decode(bytes);
  const p = JSON.parse(raw);
  const validText = (s, len) => typeof s === 'string' && s.length > 0 && s.length <= len &&
    !/[\x00-\x1f\x7f]|\p{Surrogate}/u.test(s);
  check(strictFields(p, ['version', 'resourceUrl', 'network', 'payer', 'issuedAt'], ['transaction']) &&
    p.version === 1 && epoch(p.issuedAt) && typeof p.network === 'string' &&
    /^[-a-z0-9]{3,8}:[-_A-Za-z0-9]{1,32}$/.test(p.network) &&
    validText(p.payer, 256) && (!has(p, 'transaction') || validText(p.transaction, 256)),
  'invalid receipt schema');
  serviceUrl(p.resourceUrl);
  check(raw === flatCanonical(p), 'non-canonical receipt payload or duplicate field');
  return p;
}
export function verifyReceipt(envelope, { resolve, expectedAlg = ML, now, maxAge = 300, skew = 0,
  expected }) {
  check(strictFields(envelope, ['format', 'signature']) && envelope.format === 'jws' &&
    typeof envelope.signature === 'string' && envelope.signature.length <= 12000, 'invalid receipt envelope');
  const compact = envelope.signature.split('.');
  check(compact.length === 3 && ALGS.has(expectedAlg), 'invalid compact JWS or policy');
  const [h, p, s] = compact;
  const headerBytes = b64(h, 'base64url', 512);
  const headerText = utf8.decode(headerBytes);
  const header = JSON.parse(headerText);
  check(strictFields(header, ['alg', 'kid']) && header.alg === expectedAlg &&
    typeof header.kid === 'string' && header.kid.length <= 256 && didRE.test(header.kid) &&
    (headerText === JSON.stringify({ alg: header.alg, kid: header.kid }) ||
      headerText === JSON.stringify({ kid: header.kid, alg: header.alg })),
  'protected header outside lab profile, duplicate field, or algorithm mismatch');
  const body = b64(p, 'base64url', 4096);
  const payload = receiptPayload(body);
  check(strictFields(expected, ['resourceUrl', 'network', 'payer'], ['transaction']) &&
    Object.entries(expected).every(([k, v]) => typeof v === 'string' && v === payload[k]),
  'receipt does not match expected context');
  timeWindow(now, payload.issuedAt, maxAge, skew);
  const key = resolve({ origin: serviceUrl(payload.resourceUrl).origin, use: 'receipt', kid: header.kid,
    alg: expectedAlg, now, signedAt: payload.issuedAt });
  const n = ALGS.get(expectedAlg).sig;
  checkedSignature(expectedAlg, Buffer.from(h + '.' + p, 'ascii'), key, b64(s, 'base64url', n, n));
  return { alg: expectedAlg, kid: header.kid, payload, payloadB64: p };
}

// Two separate compact receipts, an application-side test convention, not an x402 wire format.
export function verifyReceiptPair({ classical, pq }, policy) {
  const c = verifyReceipt(classical, { ...policy, expectedAlg: ED });
  const p = verifyReceipt(pq, { ...policy, expectedAlg: ML });
  check(c.payloadB64 === p.payloadB64, 'receipt pair signs different payloads');
  return p.payload;
}
