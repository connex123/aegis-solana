import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import bs58 from "bs58";
import type { AegisDatabase } from "./db.js";
import {
  canonicalJson,
  extractJsonPath,
  rowToEvidenceRecord,
  sha256Hex,
  type EvidenceRecord,
} from "./evidenceCapture.js";
import type { VerifiedClaim } from "./factExtractor.js";
import { validateCitations } from "./citationGate.js";

// PKCS#8 DER prefix for a 32-byte Ed25519 private seed (RFC 8410)
const ED25519_PKCS8_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
// SPKI DER prefix for a 32-byte Ed25519 public key (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface AegisSigner {
  pubkeyBase58: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  signHex(message: string): string;
}

export interface AegisProofBundle {
  bundleVersion: "aegis-proof-v1";
  bundleId: string;
  createdAtUtc: string;
  subjectType: string;
  subjectId: string;
  evidence: Array<{
    evidenceId: string;
    sourceType: string;
    endpoint: string;
    paramsJson: string;
    fetchedAtUtc: string;
    sha256Hash: string;
    rawJson: string;
  }>;
  claims: VerifiedClaim[];
  outputPayload: Record<string, unknown>;
  leafHashes: string[];
  merkleRoot: string;
  signerPubkey: string;
  ed25519Signature: string;
  memoTxSignature?: string | null;
}

export interface ProofVerificationReport {
  valid: boolean;
  checks: {
    evidenceHashesValid: boolean;
    claimJsonPathsValid: boolean;
    merkleRootValid: boolean;
    signatureValid: boolean;
    citationsValid: boolean;
  };
  errors: string[];
}

function decodeSeed32(secret: string): Buffer {
  const trimmed = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const decoded = Buffer.from(bs58.decode(trimmed));
  if (decoded.length === 32) {
    return decoded;
  }
  if (decoded.length === 64) {
    return decoded.subarray(0, 32);
  }
  throw new Error(
    "AEGIS_SIGNER_SECRET_KEY must be a 32-byte hex string or base58 32/64-byte Ed25519 key",
  );
}

export function createAegisSigner(secretKey?: string): AegisSigner {
  let privateKey: KeyObject;
  let publicKey: KeyObject;

  if (secretKey && secretKey.trim().length > 0) {
    const seed = decodeSeed32(secretKey);
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
    privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    publicKey = createPublicKey(privateKey);
  } else {
    const pair = generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }

  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const rawPub = spki.subarray(spki.length - 32);
  const pubkeyBase58 = bs58.encode(rawPub);

  return {
    pubkeyBase58,
    privateKey,
    publicKey,
    signHex(message: string): string {
      return cryptoSign(null, Buffer.from(message, "utf8"), privateKey).toString(
        "hex",
      );
    },
  };
}

export function verifyEd25519SignatureHex(
  message: string,
  signatureHex: string,
  pubkeyBase58: string,
): boolean {
  try {
    const rawPub = Buffer.from(bs58.decode(pubkeyBase58));
    if (rawPub.length !== 32) return false;
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
    const keyObj = createPublicKey({ key: spki, format: "der", type: "spki" });
    const sigBuf = Buffer.from(signatureHex, "hex");
    if (sigBuf.length !== 64) return false;
    return cryptoVerify(null, Buffer.from(message, "utf8"), keyObj, sigBuf);
  } catch {
    return false;
  }
}

export function computeMerkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) {
    return sha256Hex("");
  }
  let level = leafHashes.slice();
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(`${left}:${right}`));
    }
    level = next;
  }
  return level[0];
}

export function buildProofSigningPayload(bundle: {
  bundleVersion: "aegis-proof-v1";
  merkleRoot: string;
  createdAtUtc: string;
  subjectType: string;
  subjectId: string;
}): string {
  return canonicalJson({
    bundleVersion: bundle.bundleVersion,
    merkleRoot: bundle.merkleRoot,
    createdAtUtc: bundle.createdAtUtc,
    subjectType: bundle.subjectType,
    subjectId: bundle.subjectId,
  });
}

export function computeBundleLeafHashes(input: {
  evidence: Array<{ sha256Hash: string }>;
  claims: VerifiedClaim[];
  outputPayload: Record<string, unknown>;
}): string[] {
  return [
    ...input.evidence.map((e) => sha256Hex(e.sha256Hash)),
    ...input.claims.map((c) => sha256Hex(canonicalJson(c))),
    sha256Hex(canonicalJson(input.outputPayload)),
  ];
}

export function createProofBundle(input: {
  db: AegisDatabase;
  signer: AegisSigner;
  subjectType: string;
  subjectId: string;
  evidenceIds: string[];
  claims: VerifiedClaim[];
  outputPayload: Record<string, unknown>;
  memoTxSignature?: string | null;
  createdAtUtc?: string;
}): AegisProofBundle {
  const uniqueEvidenceIds = Array.from(
    new Set([
      ...input.evidenceIds,
      ...input.claims.map((c) => c.evidenceId),
    ]),
  );

  const evidenceRecords: EvidenceRecord[] = [];
  for (const id of uniqueEvidenceIds) {
    const row = input.db.getEvidenceById(id);
    if (!row) {
      throw new Error(`Cannot create proof bundle: missing evidence ${id}`);
    }
    evidenceRecords.push(rowToEvidenceRecord(row));
  }

  const evidence = evidenceRecords.map((e) => ({
    evidenceId: e.evidenceId,
    sourceType: e.sourceType,
    endpoint: e.endpoint,
    paramsJson: e.paramsJson,
    fetchedAtUtc: e.fetchedAtUtc,
    sha256Hash: e.sha256Hash,
    rawJson: e.rawJson,
  }));

  const leafHashes = computeBundleLeafHashes({
    evidence,
    claims: input.claims,
    outputPayload: input.outputPayload,
  });
  const merkleRoot = computeMerkleRoot(leafHashes);
  const bundleId = `prf_${randomBytes(6).toString("hex")}`;
  const createdAtUtc = input.createdAtUtc ?? new Date().toISOString();

  const signingMsg = buildProofSigningPayload({
    bundleVersion: "aegis-proof-v1",
    merkleRoot,
    createdAtUtc,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
  });
  const ed25519Signature = input.signer.signHex(signingMsg);

  const bundle: AegisProofBundle = {
    bundleVersion: "aegis-proof-v1",
    bundleId,
    createdAtUtc,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    evidence,
    claims: input.claims,
    outputPayload: input.outputPayload,
    leafHashes,
    merkleRoot,
    signerPubkey: input.signer.pubkeyBase58,
    ed25519Signature,
    memoTxSignature: input.memoTxSignature ?? null,
  };

  input.db.insertProofBundle({
    bundle_id: bundle.bundleId,
    subject_type: bundle.subjectType,
    subject_id: bundle.subjectId,
    merkle_root: bundle.merkleRoot,
    signer_pubkey: bundle.signerPubkey,
    signature: bundle.ed25519Signature,
    bundle_json: JSON.stringify(bundle),
    memo_tx_signature: bundle.memoTxSignature ?? null,
    created_at_utc: bundle.createdAtUtc,
  });

  return bundle;
}

export function verifyProofBundle(
  bundle: AegisProofBundle,
): ProofVerificationReport {
  const errors: string[] = [];
  let evidenceHashesValid = true;
  let claimJsonPathsValid = true;
  let merkleRootValid = true;
  let signatureValid = true;
  let citationsValid = true;

  const evidenceMap = new Map<string, unknown>();
  for (const ev of bundle.evidence) {
    const recomputed = sha256Hex(ev.rawJson);
    if (recomputed !== ev.sha256Hash) {
      evidenceHashesValid = false;
      errors.push(
        `Evidence ${ev.evidenceId} SHA-256 mismatch (expected ${ev.sha256Hash}, got ${recomputed}).`,
      );
    }
    try {
      evidenceMap.set(ev.evidenceId, JSON.parse(ev.rawJson));
    } catch {
      evidenceHashesValid = false;
      errors.push(`Evidence ${ev.evidenceId} rawJson is invalid JSON.`);
    }
  }

  for (const claim of bundle.claims) {
    const parsedEv = evidenceMap.get(claim.evidenceId);
    if (parsedEv === undefined) {
      claimJsonPathsValid = false;
      errors.push(
        `Claim ${claim.claimId} references missing evidenceId ${claim.evidenceId}.`,
      );
      continue;
    }
    if (claim.jsonPath.startsWith("$")) {
      const resolved = extractJsonPath(parsedEv, claim.jsonPath);
      if (resolved === undefined) {
        claimJsonPathsValid = false;
        errors.push(
          `Claim ${claim.claimId} JSONPath "${claim.jsonPath}" did not resolve on evidence ${claim.evidenceId}.`,
        );
      }
    }
  }

  const expectedLeaves = computeBundleLeafHashes({
    evidence: bundle.evidence,
    claims: bundle.claims,
    outputPayload: bundle.outputPayload,
  });
  const expectedRoot = computeMerkleRoot(expectedLeaves);
  if (expectedRoot !== bundle.merkleRoot) {
    merkleRootValid = false;
    errors.push(
      `Merkle root mismatch (expected ${bundle.merkleRoot}, recomputed ${expectedRoot}).`,
    );
  }

  const signingMsg = buildProofSigningPayload({
    bundleVersion: bundle.bundleVersion,
    merkleRoot: bundle.merkleRoot,
    createdAtUtc: bundle.createdAtUtc,
    subjectType: bundle.subjectType,
    subjectId: bundle.subjectId,
  });
  if (
    !verifyEd25519SignatureHex(
      signingMsg,
      bundle.ed25519Signature,
      bundle.signerPubkey,
    )
  ) {
    signatureValid = false;
    errors.push("Ed25519 signature verification failed.");
  }

  if (typeof bundle.outputPayload.prose === "string") {
    const citeResult = validateCitations(
      bundle.outputPayload.prose,
      bundle.claims,
    );
    if (!citeResult.valid) {
      citationsValid = false;
      errors.push(
        `Citation gate found ${citeResult.uncitedCount} uncited/mismatched number(s).`,
      );
    }
  }

  const valid =
    evidenceHashesValid &&
    claimJsonPathsValid &&
    merkleRootValid &&
    signatureValid &&
    citationsValid;

  return {
    valid,
    checks: {
      evidenceHashesValid,
      claimJsonPathsValid,
      merkleRootValid,
      signatureValid,
      citationsValid,
    },
    errors,
  };
}
