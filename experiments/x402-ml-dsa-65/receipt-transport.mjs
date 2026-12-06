// Opt-in lab policy for a successful settlement HTTP response. No chain/settlement RPC.
import { TextDecoder } from 'node:util';
import { verifyHttp, verifyReceipt } from './verify.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const proofKeys = ['extensions', 'offer-receipt', 'info', 'receipt'];

export function locateReceipt(record) {
  let current = record;
  for (const key of proofKeys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) ||
        !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function parseSettlement(bytes) {
  const source = utf8.decode(bytes);
  const object = JSON.parse(source);
  // The JSON grammar has been validated. Examine every name before a colon without
  // confusing quoted punctuation with structural tokens.
  let prior;
  const containers = [];
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"|[[\]{}:]/g)) {
    if (token === '{' || token === '[') {
      containers.push(token === '{' ? new Set() : null);
      if (containers.length > 32) throw new Error('settlement JSON too deeply nested');
    } else if (token === '}' || token === ']') {
      containers.pop();
    } else if (token === ':') {
      const container = containers.at(-1);
      const key = JSON.parse(prior);
      if (!(container instanceof Set) || container.has(key)) throw new Error('duplicate settlement JSON name');
      container.add(key);
    }
    prior = token;
  }
  if (object === null || typeof object !== 'object' || Array.isArray(object) ||
      !Object.hasOwn(object, 'success') || object.success !== true) {
    throw new Error('successful settlement fixture required');
  }
  return object;
}

function paymentHeader(rawHeaders, cap) {
  const values = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === 'payment-response') values.push(rawHeaders[i + 1].trim());
  }
  if (values.length !== 1 || values[0].length > 4 * Math.ceil(cap / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(values[0])) throw new Error('invalid PAYMENT-RESPONSE encoding or budget');
  const decoded = Buffer.from(values[0], 'base64');
  if (decoded.length > cap || decoded.toString('base64') !== values[0]) {
    throw new Error('invalid PAYMENT-RESPONSE encoding or budget');
  }
  return decoded;
}

// Uses only the local boundResponse profile. The relying party chooses placement
// before making the request; there is no fallback or in-band negotiation.
export function verifySettlementReceipt(message, { http, receipt, placement = 'header',
  maxPaymentBytes = 12288, maxBodyBytes = 16384 }) {
  if (!['header', 'body-lab'].includes(placement) ||
      !Number.isSafeInteger(maxPaymentBytes) || maxPaymentBytes < 1 ||
      !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) throw new Error('invalid receipt transport policy');
  if (!Number.isInteger(message.status) || message.status < 200 || message.status >= 300 ||
      message.url !== receipt.expected?.resourceUrl) throw new Error('settlement status or requested URL mismatch');
  if (!Buffer.isBuffer(message.body) || message.body.length > maxBodyBytes) {
    throw new Error('response body over budget or missing exact bytes');
  }
  const signatures = verifyHttp(message, { ...http, profile: 'boundResponse' });
  const header = parseSettlement(paymentHeader(message.rawHeaders, maxPaymentBytes));
  const inline = locateReceipt(header);
  let artifact;
  if (placement === 'body-lab') {
    if (inline !== undefined) throw new Error('unexpected header receipt in explicit body mode');
    artifact = locateReceipt(parseSettlement(message.body));
  } else {
    artifact = inline;
  }
  if (artifact === undefined) throw new Error('receipt is missing from configured placement');
  return { placement, signatures, receipt: verifyReceipt(artifact, receipt) };
}
