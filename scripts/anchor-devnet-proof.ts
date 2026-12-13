import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyProofBundle, type AegisProofBundle } from "../apps/agent/src/ledger/merkleProof.js";
import { buildServer } from "../apps/agent/src/server.js";

const requireFromAgent = createRequire(
  new URL("../apps/agent/package.json", import.meta.url),
);

const multisig = requireFromAgent(
  "@sqds/multisig",
) as typeof import("../apps/agent/node_modules/@sqds/multisig/lib/index.js");
const web3 = requireFromAgent(
  "@solana/web3.js",
) as typeof import("../apps/agent/node_modules/@solana/web3.js/lib/index.cjs");

const {
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} = web3;

const DEVNET_RPC =
  process.env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com";
const SPL_MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

async function obtainAuditBundle(): Promise<{
  runId: string;
  passedCount: number;
  totalCount: number;
  uncitedNumberCount: number;
  proofBundle: AegisProofBundle;
}> {
  try {
    const res = await fetch("http://localhost:8788/api/audit/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (res.ok) {
      return (await res.json()) as {
        runId: string;
        passedCount: number;
        totalCount: number;
        uncitedNumberCount: number;
        proofBundle: AegisProofBundle;
      };
    }
  } catch {
    // Fallback to in-process audit runner if :8788 daemon isn't listening
  }

  const { app, services } = buildServer({
    dbPath: ":memory:",
    disableAutoWsStart: true,
  });
  try {
    const report = await services.auditSuite.run();
    return {
      runId: report.runId,
      passedCount: report.passedCount,
      totalCount: report.totalCount,
      uncitedNumberCount: report.uncitedNumberCount,
      proofBundle: report.proofBundle,
    };
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  const dataDir = fileURLToPath(new URL("../apps/agent/data", import.meta.url));
  const keyFile = path.join(dataDir, "devnet-creator.json");
  const metaFile = path.join(dataDir, "devnet-multisig.json");

  if (!fs.existsSync(keyFile) || !fs.existsSync(metaFile)) {
    throw new Error(
      "Missing devnet-creator.json or devnet-multisig.json. Run scripts/setup-devnet.ts first.",
    );
  }

  const creatorArr = JSON.parse(fs.readFileSync(keyFile, "utf8")) as number[];
  const creator = Keypair.fromSecretKey(Uint8Array.from(creatorArr));
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as {
    creatorPubkey: string;
    multisigPda: string;
    vaultPda: string;
    createTxSignature: string;
    explorerCreateTxUrl: string;
    explorerMultisigUrl: string;
  };

  const connection = new Connection(DEVNET_RPC, "confirmed");
  const multisigPda = new PublicKey(meta.multisigPda);
  const vaultPda = new PublicKey(meta.vaultPda);

  // 1. Fund Vault PDA with 0.15 SOL from Creator so vault has real Devnet balance
  const vaultBalance = await connection.getBalance(vaultPda);
  let fundVaultTxSignature: string | null = null;
  if (vaultBalance < 100_000_000) {
    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: creator.publicKey,
        toPubkey: vaultPda,
        lamports: 150_000_000, // 0.15 SOL
      }),
    );
    fundVaultTxSignature = await sendAndConfirmTransaction(connection, fundTx, [
      creator,
    ]);
    console.log(
      "Vault Funded (0.15 SOL):",
      `https://explorer.solana.com/tx/${fundVaultTxSignature}?cluster=devnet`,
    );
  }

  // 2. Broadcast real Squads v4 Vault Transaction + Proposal on Devnet
  const msAccount = await multisig.accounts.Multisig.fromAccountAddress(
    connection,
    multisigPda,
  );
  const nextIndex = BigInt(Number(msAccount.transactionIndex) + 1);
  const { blockhash } = await connection.getLatestBlockhash("confirmed");

  const vaultInnerIx = SystemProgram.transfer({
    fromPubkey: vaultPda,
    toPubkey: creator.publicKey,
    lamports: 1_000_000, // 0.001 SOL guarded treasury test disbursement
  });

  const vaultMessage = new TransactionMessage({
    payerKey: vaultPda,
    recentBlockhash: blockhash,
    instructions: [vaultInnerIx],
  });

  const vaultTxCreateIx = multisig.instructions.vaultTransactionCreate({
    multisigPda,
    transactionIndex: nextIndex,
    creator: creator.publicKey,
    vaultIndex: 0,
    ephemeralSigners: 0,
    transactionMessage: vaultMessage,
    memo: `Aegis v2 Devnet Vault Proposal #${nextIndex.toString()}`,
  });

  const proposalCreateIx = multisig.instructions.proposalCreate({
    multisigPda,
    transactionIndex: nextIndex,
    creator: creator.publicKey,
  });

  const proposalTx = new Transaction().add(vaultTxCreateIx, proposalCreateIx);
  const proposalTxSignature = await sendAndConfirmTransaction(
    connection,
    proposalTx,
    [creator],
  );
  const explorerProposalTxUrl = `https://explorer.solana.com/tx/${proposalTxSignature}?cluster=devnet`;
  console.log(
    `Squads v4 Proposal #${nextIndex.toString()} Created:`,
    explorerProposalTxUrl,
  );

  // 3. Run 12/12 Audit, export .aegis-proof.json, verify offline, and anchor Merkle root via SPL Memo
  const audit = await obtainAuditBundle();
  const proofPath = path.join(dataDir, "latest-audit.aegis-proof.json");
  fs.writeFileSync(proofPath, JSON.stringify(audit.proofBundle, null, 2));

  const verifyReport = verifyProofBundle(audit.proofBundle);
  if (!verifyReport.valid) {
    throw new Error(
      `Audit proof bundle verification failed: ${JSON.stringify(verifyReport.errors)}`,
    );
  }
  console.log(
    `Audit Proof Bundle Verified Offline (5/5): ${audit.proofBundle.bundleId} (${audit.passedCount}/${audit.totalCount}, ${audit.uncitedNumberCount} uncited)`,
  );

  const memoPayload = `AEGIS_V2_PROOF:${audit.proofBundle.bundleId}:${audit.proofBundle.merkleRoot}`;
  const memoTx = new Transaction().add(
    new TransactionInstruction({
      programId: SPL_MEMO_PROGRAM_ID,
      keys: [{ pubkey: creator.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from(memoPayload, "utf8"),
    }),
  );
  const memoTxSignature = await sendAndConfirmTransaction(connection, memoTx, [
    creator,
  ]);
  const explorerMemoTxUrl = `https://explorer.solana.com/tx/${memoTxSignature}?cluster=devnet`;
  console.log("SPL Memo Merkle Anchor Confirmed:", explorerMemoTxUrl);

  const updatedMeta = {
    ...meta,
    ...(fundVaultTxSignature
      ? {
          fundVaultTxSignature,
          explorerFundVaultTxUrl: `https://explorer.solana.com/tx/${fundVaultTxSignature}?cluster=devnet`,
        }
      : {}),
    proposalTransactionIndex: nextIndex.toString(),
    proposalTxSignature,
    explorerProposalTxUrl,
    proofBundleId: audit.proofBundle.bundleId,
    merkleRoot: audit.proofBundle.merkleRoot,
    proofFile: proofPath,
    memoTxSignature,
    explorerMemoTxUrl,
    updatedAtUtc: new Date().toISOString(),
  };
  fs.writeFileSync(metaFile, JSON.stringify(updatedMeta, null, 2));
}

main().catch((err) => {
  console.error("anchor-devnet-proof failed:", err);
  process.exit(1);
});
