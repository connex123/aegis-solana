import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  verifyProofBundle,
  type AegisProofBundle,
} from "../apps/agent/src/ledger/merkleProof.js";

function main(): void {
  const target = process.argv[2];
  if (!target) {
    console.error("Usage: pnpm verify:proof <path/to/bundle.aegis-proof.json>");
    process.exit(1);
  }

  let resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const fromRoot = path.resolve(repoRoot, target);
    if (fs.existsSync(fromRoot)) {
      resolved = fromRoot;
    }
  }
  if (!fs.existsSync(resolved)) {
    console.error(`File not found: ${resolved}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(resolved, "utf8");
  const bundle = JSON.parse(raw) as AegisProofBundle;
  const report = verifyProofBundle(bundle);

  console.log(`Aegis Proof Bundle Verification: ${bundle.bundleId}`);
  console.log(`  Subject:      ${bundle.subjectType} (${bundle.subjectId})`);
  console.log(`  Merkle Root:  ${bundle.merkleRoot}`);
  console.log(`  Signer:       ${bundle.signerPubkey}`);
  console.log("  Checks:");
  console.log(`    evidenceHashesValid : ${report.checks.evidenceHashesValid}`);
  console.log(`    claimJsonPathsValid : ${report.checks.claimJsonPathsValid}`);
  console.log(`    merkleRootValid     : ${report.checks.merkleRootValid}`);
  console.log(`    signatureValid      : ${report.checks.signatureValid}`);
  console.log(`    citationsValid      : ${report.checks.citationsValid}`);

  if (!report.valid) {
    console.error("VERIFICATION FAILED:", report.errors);
    process.exit(1);
  }

  console.log("RESULT: VALID (5/5 cryptographic & citation checks passed)");
}

main();
