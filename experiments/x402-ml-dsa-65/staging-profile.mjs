// Read-only staging canary profile used by the local origin and test client.
import { ML, ED } from './verify.mjs';

export const FIXTURE_PAYER = '0x000000000000000000000000000000000000dEaD';
export const FIXTURE_NETWORK = 'eip155:84532'; // A marker in synthetic data, no RPC call.
const routes = new Map([
  ['ed-inline', Object.freeze({ labels: Object.freeze({ ed: ED }), placement: 'header' })],
  ['pqc-inline', Object.freeze({ labels: Object.freeze({ pq: ML }), placement: 'header' })],
  ['dual-inline', Object.freeze({ labels: Object.freeze({ ed: ED, pq: ML }), placement: 'header' })],
  ['pqc-body', Object.freeze({ labels: Object.freeze({ pq: ML }), placement: 'body-lab' })],
]);
export function scenario(id) {
  const s = routes.get(id);
  if (!s) throw new Error('unknown staging scenario');
  return s;
}

export function canonicalCanaryOrigin(raw) {
  if (typeof raw !== 'string' || raw.length > 256) throw new Error('invalid canary origin');
  const u = new URL(raw);
  if (raw !== u.origin ||
      (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1'))) {
    throw new Error('provide a canonical HTTPS origin or an HTTP IPv4 loopback origin');
  }
  return u.origin;
}

export function canaryPath(id, challenge) {
  scenario(id);
  if (typeof challenge !== 'string' || !/^[a-f0-9]{32}$/.test(challenge)) {
    throw new Error('invalid canary challenge');
  }
  return '/_threecore/x402-canary/' + id + '?probe=' + challenge;
}

export function parseCanaryPath(raw) {
  const m = /^\/_threecore\/x402-canary\/([a-z-]+)\?probe=([a-f0-9]{32})$/.exec(raw);
  if (!m || !routes.has(m[1])) return null;
  return { id: m[1], challenge: m[2] };
}
