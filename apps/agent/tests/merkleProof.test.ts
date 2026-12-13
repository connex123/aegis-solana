import { describe, expect, it } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import { buildDeterministicBrief } from "../src/ledger/citationGate.js";
import {
  createAegisSigner,
  createProofBundle,
  verifyEd25519SignatureHex,
  verifyProofBundle,
  type AegisProofBundle,
} from "../src/ledger/merkleProof.js";

function buildSignedTestBundle(): { db: AegisDatabase; bundle: AegisProofBundle } {
  const db = new AegisDatabase(":memory:");
  const capture = new EvidenceCapture(db);
  const extractor = new FactExtractor(db);
  const seed = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const signer = createAegisSigner(seed);

  const ev = capture.capture({
    sourceType: "REST",
    endpoint: "/onchain/networks/solana/pools/test_pool",
    payload: {
      data: {
        attributes: {
          reserve_in_usd: "250000.00",
          price_change_percentage: { m15: "-9.50" },
        },
      },
    },
  });

  const claims = extractor.extractPoolFacts(ev, "test_pool", "LIVE_COINGECKO");
  const prose = buildDeterministicBrief("Merkle Integrity Brief", claims);

  const bundle = createProofBundle({
    db,
    signer,
    subjectType: "INCIDENT_BRIEF",
    subjectId: "brf_test_1",
    evidenceIds: [ev.evidenceId],
    claims,
    outputPayload: {
      prose,
      attribution: "Onchain intelligence & market data powered by CoinGecko",
    },
  });

  return { db, bundle };
}

describe("Merkle Proof Bundle & Ed25519 Integrity", () => {
  it("creates deterministic Ed25519 signers from a 32-byte hex seed", () => {
    const seed =
      "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    const s1 = createAegisSigner(seed);
    const s2 = createAegisSigner(seed);
    expect(s1.pubkeyBase58).toBe(s2.pubkeyBase58);
    const sig = s1.signHex("aegis-v2-message");
    expect(verifyEd25519SignatureHex("aegis-v2-message", sig, s2.pubkeyBase58)).toBe(
      true,
    );
  });

  it("passes all 5 offline verification checks for an untampered proof bundle", () => {
    const { db, bundle } = buildSignedTestBundle();
    const report = verifyProofBundle(bundle);
    expect(report.valid).toBe(true);
    expect(report.checks).toEqual({
      evidenceHashesValid: true,
      claimJsonPathsValid: true,
      merkleRootValid: true,
      signatureValid: true,
      citationsValid: true,
    });
    expect(report.errors).toHaveLength(0);
    db.close();
  });

  it("detects rawJson tampering", () => {
    const { db, bundle } = buildSignedTestBundle();
    const tampered: AegisProofBundle = structuredClone(bundle);
    tampered.evidence[0].rawJson = tampered.evidence[0].rawJson.replace(
      "250000.00",
      "950000.00",
    );
    const report = verifyProofBundle(tampered);
    expect(report.valid).toBe(false);
    expect(report.checks.evidenceHashesValid).toBe(false);
    db.close();
  });

  it("detects claim numeric tampering via Merkle root mismatch", () => {
    const { db, bundle } = buildSignedTestBundle();
    const tampered: AegisProofBundle = structuredClone(bundle);
    tampered.claims[0].valueNum = 999999;
    const report = verifyProofBundle(tampered);
    expect(report.valid).toBe(false);
    expect(report.checks.merkleRootValid).toBe(false);
    db.close();
  });

  it("detects corrupted Ed25519 signature", () => {
    const { db, bundle } = buildSignedTestBundle();
    const tampered: AegisProofBundle = structuredClone(bundle);
    tampered.ed25519Signature =
      (tampered.ed25519Signature.startsWith("a") ? "b" : "a") +
      tampered.ed25519Signature.slice(1);
    const report = verifyProofBundle(tampered);
    expect(report.valid).toBe(false);
    expect(report.checks.signatureValid).toBe(false);
    db.close();
  });

  it("detects uncited number injection in outputPayload.prose", () => {
    const { db, bundle } = buildSignedTestBundle();
    const tampered: AegisProofBundle = structuredClone(bundle);
    tampered.outputPayload.prose = `${String(tampered.outputPayload.prose)}\nBonus loss: $99.9M.`;
    const report = verifyProofBundle(tampered);
    expect(report.valid).toBe(false);
    expect(report.checks.citationsValid).toBe(false);
    db.close();
  });
});
