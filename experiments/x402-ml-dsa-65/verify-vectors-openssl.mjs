// Independent CLI invocation, but Node and the CLI both use OpenSSL in the tested environment.
import { spawnSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const fixture = JSON.parse(readFileSync(new URL('./testdata/pr-4599.json', import.meta.url), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'threecore-pr4599-'));
const CLI = (args) => {
  const r = spawnSync('openssl', args, { encoding: 'utf8', timeout: 5000 });
  if (r.error) throw r.error;
  return r;
};
try {
  const v = CLI(['version']);
  assert.equal(v.status, 0, v.stderr);
  console.log(v.stdout.trim());
  const keyFile = join(temp, 'pub.pem');
  writeFileSync(keyFile, createPublicKey({ key: fixture.jwk, format: 'jwk' })
    .export({ type: 'spki', format: 'pem' }));
  const sigFile = join(temp, 'signature.bin'), msgFile = join(temp, 'message.bin');
  const [h, p, s] = fixture.receipt.signature.split('.');
  const cases = [
    ['HTTP', fixture.http.base, Buffer.from(fixture.http.signature.slice(6, -1), 'base64')],
    ['receipt JWS', h + '.' + p, Buffer.from(s, 'base64url')],
  ];
  const args = ['pkeyutl', '-verify', '-pubin', '-rawin', '-inkey', keyFile, '-in', msgFile, '-sigfile', sigFile];
  for (const [name, input, sig] of cases) {
    writeFileSync(msgFile, input);
    writeFileSync(sigFile, sig);
    const good = CLI(args);
    assert.equal(good.status, 0, good.stderr || good.stdout);
    sig[0] ^= 1;
    writeFileSync(sigFile, sig);
    const bad = CLI(args);
    assert.equal(bad.status, 1, bad.stderr || bad.stdout);
    console.log(name + ': valid accepted, one-bit mutation rejected');
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
