// Offline EIP-8141 research only. No signing, provider access, or transactions.
// Release-specific profiles, not advertised network capabilities.
const legacy = Object.freeze({
  id: "hegota-devnet-v0.0.0", scheme: "leanSPHINCS", publicKeyBytes: 32,
  keyIdentity: "raw-public-key", signatureBytes: 7740, proofBytes: 7740,
  verifierInputBytes: 7804, messageBytes: 32, verifierGas: 13200,
  status: "historical-incompatible", nativeP256: "historical-only",
});
const current = Object.freeze({
  id: "hegota-devnet-v0.1.0", scheme: "leanSPHINCS", publicKeyBytes: 36,
  keyIdentity: "keccak256-public-key", signatureBytes: 5646, proofBytes: 5682,
  verifierInputBytes: 5746, messageBytes: 36, verifierGas: 21200,
  status: "draft-offline-research", nativeP256: "removed",
});
export const SIGNATURE_PROFILES = Object.freeze([legacy, current]);
export const OFFLINE_SIGNATURE_POLICY = Object.freeze({
  canSign: false, canSendTransactions: false, canApprove: false,
  nativeVerifierAvailability: "unconfirmed", transactionGas: null,
});

// Reject unknown versions; there is no default or fallback.
export function signatureProfile(id) {
  const profile = SIGNATURE_PROFILES.find(p => p.id === id);
  if (!profile) throw new Error("UNKNOWN_SIGNATURE_PROFILE");
  return profile;
}

function hex(value, bytes, field) {
  if (typeof value !== "string" || value.length !== bytes * 2 + 2 ||
      !/^0x[0-9a-fA-F]+$/.test(value)) throw new Error("INVALID_" + field);
  return value.toLowerCase();
}
function join(...parts) { return "0x" + parts.map(part => part.slice(2)).join(""); }
function digest(keccak256, value) {
  return hex(keccak256(value), 32, "KECCAK_RESULT");
}

// Callers must inject a trusted Ethereum Keccak-256 implementation, not SHA3-256.
// A known-answer check detects common algorithm/encoding mismatches; it is not
// a security audit or validation of arbitrary caller-supplied code.
function checkKeccak(keccak256) {
  if (typeof keccak256 !== "function" ||
      digest(keccak256, "0x") !== "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470" ||
      digest(keccak256, "0x" + "01".repeat(36)) !== "0xb13a14b89ba008d1f9e23ad3279a31417386466d88085a6606b26af093405b40") {
    throw new Error("KECCAK_SELF_TEST_FAILED");
  }
}

// Key material and claim identity remain distinct, including in recovery plans.
export function describeSignatureKey({ profileId, publicKey, keccak256 }) {
  const p = signatureProfile(profileId);
  const pk = hex(publicKey, p.publicKeyBytes, "PUBLIC_KEY");
  if (p.keyIdentity === "keccak256-public-key") checkKeccak(keccak256);
  const keyId = p.keyIdentity === "raw-public-key" ? pk : digest(keccak256, pk);
  return Object.freeze({ profileId: p.id, publicKey: pk, keyId });
}

// Constructs only an offline fixture for the current draft's verifier input.
// It does not verify the signature, serialize a transaction, or enable sending.
// Historical encodings are intentionally not accepted by this constructor.
export function prepareDraftVerifierInput({ profileId, publicKey, keyId, message, signature, keccak256 }) {
  const p = signatureProfile(profileId);
  if (p !== current) throw new Error("HISTORICAL_PROFILE_DISABLED");
  const key = describeSignatureKey({ profileId, publicKey, keccak256 });
  const claim = hex(keyId, 32, "KEY_ID");
  if (key.keyId !== claim) throw new Error("KEY_ID_MISMATCH");
  const msg = hex(message, 32, "MESSAGE");
  const sig = hex(signature, p.signatureBytes, "SIGNATURE");
  const proof = join(key.publicKey, sig);
  return Object.freeze({
    profileId, keyId: claim, publicKey: key.publicKey, message: msg,
    schemeMessage: join(msg, "0x00000000"),
    proof, verifierInput: join(claim, msg, key.publicKey, sig),
    verifierGas: p.verifierGas, cryptographicallyVerified: false,
    ...OFFLINE_SIGNATURE_POLICY,
  });
}

// Research-only key-change record; no authorization, recovery or activation.
export function planSignatureKeyChange({ previous, replacement, recovery, keccak256 }) {
  const old = describeSignatureKey({ ...previous, keccak256 });
  const next = describeSignatureKey({ ...replacement, keccak256 });
  const spare = describeSignatureKey({ ...recovery, keccak256 });
  if (next.profileId !== current.id || spare.profileId !== current.id)
    throw new Error("REPLACEMENT_PROFILE_UNSUPPORTED");
  if (old.keyId === next.keyId || old.keyId === spare.keyId || next.keyId === spare.keyId ||
      old.publicKey === next.publicKey || old.publicKey === spare.publicKey || next.publicKey === spare.publicKey)
    throw new Error("KEY_REUSE");
  return Object.freeze({
    previous: old, replacement: next, recovery: spare,
    state: "research-plan-not-authorized", ...OFFLINE_SIGNATURE_POLICY,
  });
}

export function compareSignatureProfiles() {
  return Object.freeze({
    historical: legacy, draft: current,
    proofBytesDelta: current.proofBytes - legacy.proofBytes,
    verifierInputBytesDelta: current.verifierInputBytes - legacy.verifierInputBytes,
    verifierGasDelta: current.verifierGas - legacy.verifierGas,
    totalTransactionGas: null,
    requiresDevnetTrace: true,
  });
}
