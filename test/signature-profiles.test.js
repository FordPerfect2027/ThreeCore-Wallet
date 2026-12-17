import test from "node:test";
import assert from "node:assert/strict";
import { createHash, getHashes } from "node:crypto";
import {
  OFFLINE_SIGNATURE_POLICY, SIGNATURE_PROFILES, signatureProfile,
  describeSignatureKey, prepareDraftVerifierInput, planSignatureKeyChange,
  compareSignatureProfiles,
} from "../src/signature-profiles.js";

const OLD = "hegota-devnet-v0.0.0", NEW = "hegota-devnet-v0.1.0";
const bytes = (n, fill = "01") => "0x" + fill.repeat(n);
const pk = bytes(36), msg = bytes(32, "ab"), sig = bytes(5646, "cd");
const emptyHash = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";
const pkHash = "0xb13a14b89ba008d1f9e23ad3279a31417386466d88085a6606b26af093405b40";
// Deliberately limited test fixture adapter; not an implementation of Keccak.
const fixtureHash = value => {
  if (value === "0x") return emptyHash;
  if (value === pk) return pkHash;
  if (value === bytes(36, "02")) return bytes(32, "f2");
  if (value === bytes(36, "03")) return bytes(32, "f3");
  throw Error("UNKNOWN_TEST_VECTOR");
};
const input = (overrides = {}) => ({
  profileId: NEW, publicKey: pk, keyId: pkHash, message: msg, signature: sig,
  keccak256: fixtureHash, ...overrides,
});
test("profiles are exact and versioned; unknown versions fail closed", () => {
  assert.equal(signatureProfile(OLD).signatureBytes, 7740);
  assert.equal(signatureProfile(NEW).nativeP256, "removed");
  for (const value of [undefined, "latest", "P-256", "v0.1.1", "__proto__"])
    assert.throws(() => signatureProfile(value), /UNKNOWN_SIGNATURE_PROFILE/);
  assert.ok(Object.isFrozen(SIGNATURE_PROFILES));
  assert.ok(Object.isFrozen(signatureProfile(NEW)));
});
test("old public key remains raw historical identity", () => {
  assert.deepEqual(describeSignatureKey({ profileId: OLD, publicKey: bytes(32) }),
    { profileId: OLD, publicKey: bytes(32), keyId: bytes(32) });
});
test("new public-key and claim-hash are distinct", () => {
  assert.deepEqual(describeSignatureKey(input()), { profileId: NEW, publicKey: pk, keyId: pkHash });
});
test("reject SHA3, missing and malformed Keccak implementation", () => {
  const sha3 = value => "0x" + createHash("sha3-256").update(Buffer.from(value.slice(2), "hex")).digest("hex");
  for (const hash of [undefined, sha3, () => "0x00", () => Promise.resolve(pkHash)])
    assert.throws(() => describeSignatureKey(input({ keccak256: hash })));
});
test("draft verifier input exact offsets and four trailing zero bytes", () => {
  const r = prepareDraftVerifierInput(input());
  assert.equal((r.proof.length - 2) / 2, 5682);
  assert.equal((r.verifierInput.length - 2) / 2, 5746);
  assert.equal(r.verifierInput, "0x" + pkHash.slice(2) + msg.slice(2) + pk.slice(2) + sig.slice(2));
  assert.equal(r.schemeMessage, msg + "00000000");
  assert.equal(r.cryptographicallyVerified, false);
  assert.deepEqual([r.canSign, r.canSendTransactions, r.canApprove], [false, false, false]);
});
test("historical, P-256 and unknown profile cannot construct a draft input", () => {
  for (const profileId of [OLD, "P-256", "unknown"])
    assert.throws(() => prepareDraftVerifierInput(input({ profileId })));
});
test("old-length, truncated, extra and nonhex materials are rejected", () => {
  for (const publicKey of [bytes(32), bytes(35), bytes(37), "0xgg"])
    assert.throws(() => prepareDraftVerifierInput(input({ publicKey })), /INVALID_PUBLIC_KEY/);
  for (const signature of [bytes(7740), bytes(5645), bytes(5647), "0xzz"])
    assert.throws(() => prepareDraftVerifierInput(input({ signature })), /INVALID_SIGNATURE/);
  for (const message of [bytes(31), bytes(36), "0xgg"])
    assert.throws(() => prepareDraftVerifierInput(input({ message })), /INVALID_MESSAGE/);
});
test("claim mismatch rejects key substitution even when signature has valid length", () => {
  assert.throws(() => prepareDraftVerifierInput(input({ publicKey: bytes(36, "02") })), /KEY_ID_MISMATCH/);
  assert.throws(() => prepareDraftVerifierInput(input({ keyId: bytes(32, "00") })), /KEY_ID_MISMATCH/);
});
test("key change plan is immutable and cannot grant approval", () => {
  const previous = { profileId: OLD, publicKey: bytes(32, "04") };
  const replacement = { profileId: NEW, publicKey: pk };
  const recovery = { profileId: NEW, publicKey: bytes(36, "02") };
  const plan = planSignatureKeyChange({ previous, replacement, recovery, keccak256: fixtureHash });
  assert.equal(plan.state, "research-plan-not-authorized");
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.recovery));
  assert.equal(plan.canApprove, false);
  assert.throws(() => planSignatureKeyChange({ previous, replacement, recovery: replacement, keccak256: fixtureHash }), /KEY_REUSE/);
  assert.throws(() => planSignatureKeyChange({ previous, replacement: previous, recovery, keccak256: fixtureHash }), /REPLACEMENT_PROFILE_UNSUPPORTED/);
});
test("draft replacement cannot be rolled back to historical by this planner", () => {
  assert.throws(() => planSignatureKeyChange({
    previous: { profileId: NEW, publicKey: pk },
    replacement: { profileId: OLD, publicKey: bytes(32, "04") },
    recovery: { profileId: NEW, publicKey: bytes(36, "02") }, keccak256: fixtureHash,
  }), /REPLACEMENT_PROFILE_UNSUPPORTED/);
});
test("gas and size deltas are verifier-only, not whole transactions", () => {
  const r = compareSignatureProfiles();
  assert.deepEqual([r.proofBytesDelta, r.verifierInputBytesDelta, r.verifierGasDelta], [-2058, -2058, 8000]);
  assert.equal(r.totalTransactionGas, null);
  assert.equal(r.requiresDevnetTrace, true);
  assert.equal(OFFLINE_SIGNATURE_POLICY.nativeVerifierAvailability, "unconfirmed");
});
test("real Node Keccak known-answer and test input (when exposed by runtime)", {
  skip: !getHashes().includes("keccak-256"),
}, () => {
  const keccak256 = value => "0x" + createHash("keccak-256").update(Buffer.from(value.slice(2), "hex")).digest("hex");
  assert.equal(describeSignatureKey(input({ keccak256 })).keyId, pkHash);
  assert.equal(prepareDraftVerifierInput(input({ keccak256 })).keyId, pkHash);
});
