# EIP-8141 crypto-agility research — 18 December 2026 JST

## Scope and status

The Wallet remains read-only. This isolated fixture module does **not** sign, verify
leanSPHINCS signatures cryptographically, authorize allowances, submit transactions,
call RPC providers, manage private keys, or activate a migration. Existing DAT, EMA
and CAWELON token contracts and Base Mainnet deployments are unchanged. Base Sepolia
support for this Ethereum devnet proposal has not been established by this work.

The source releases identify an incompatible change between Hegotá devnet test
profiles v0.0.0 and v0.1.0. The latter is an experimental target, not a claim
of current mainnet or Base support. Unknown versions fail closed; the historical
profile is available for comparison only and cannot prepare current proof input.
The native P-256 verifier removed from the draft must not be silently substituted
for a contract-level P256VERIFY facility.

| Parameter | v0.0.0 (historical) | v0.1.0 (draft) |
| --- | ---: | ---: |
| Public key bytes | 32 | 36 |
| Claim identity | Raw public key | Keccak-256 of public key |
| Signature bytes | 7,740 | 5,646 |
| Proof bytes | 7,740 | 5,682 |
| Verifier input bytes | 7,804 | 5,746 |
| Verification gas only | 13,200 | 21,200 |

The proof is ordered public key then signature. The draft verifier fixture
prepends the claim key and canonical 32-byte message to that proof. The scheme
message is the 32-byte message followed by four zero bytes. This helper does
not calculate the canonical frame transaction signature hash.

## Design

- Explicit immutable profile IDs; no "latest" alias or implicit fallback.
- Distinct key material and claim key identity, with fixed length validation.
- Trusted Ethereum Keccak-256 implementation injected by the caller. The
  two known-answer checks catch common mistakes, including using SHA3-256.
  They are not a security certification of an injected implementation.
- Current draft layout fixtures require the claim identity to match the public key.
  Arbitrary signature bytes of the correct length remain **unverified**.
- Historical comparison, replacement and distinct recovery-key planning are local
  records only. They confer no key ownership proof, authorization, or activation.
- No provider connection, RPC, signer, transaction encoder, or execution surface.
  The existing Wallet session and RPC security boundary remain untouched.

## Validation and next gates

Run `node --test test/signature-profiles.test.js`. Tests exercise known-answer
hashes, exact encodings, incompatible lengths, wrong versions, key substitution,
rotation/recovery planning and explicit no-authorization flags. The real Keccak
test runs when the Node runtime exposes that digest; other tests use a deliberately
limited fixture adapter rather than falsely claiming cryptographic verification.

Before enabling any signing or sending: independently verify upstream reference
vectors and audited leanSPHINCS implementation; pin draft version and native
verifier support on the actual target network; test signature alteration,
key ownership, replay and downgrade protection with actual cryptographic proofs;
verify recovery and old-key retirement against the network specification. Compare
the total transaction gas with receipts/traces on a compatible devnet, not the
isolated verifier gas shown above. Base Sepolia transfers require separate
test-only authorization and supported infrastructure; never assume Ethereum
Hegotá devnet compatibility. Third-party review precedes production activation.

## Primary sources

- [Ethereum EIP-8141 draft](https://eips.ethereum.org/EIPS/eip-8141)
- [Hegotá execution-specs test releases](https://github.com/ethereum/execution-specs/releases)
- [Ethereum post-quantum EIP-8141 brief](https://pq.ethereum.org/briefs/eip8141/)
- [Pinned leanSPHINCS specification](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5)
