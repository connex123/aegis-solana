import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireFromAgent = createRequire(
  new URL("../apps/agent/package.json", import.meta.url),
);

const multisig = requireFromAgent(
  "@sqds/multisig",
) as typeof import("../apps/agent/node_modules/@sqds/multisig/lib/index.js");
const web3 = requireFromAgent(
  "@solana/web3.js",
) as typeof import("../apps/agent/node_modules/@solana/web3.js/lib/index.cjs");
const bs58 = requireFromAgent("bs58").default ?? requireFromAgent("bs58");

const {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
  Transaction,
  TransactionInstruction,
} = web3;

const DEVNET_RPC =
  process.env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com";
const SPL_MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

async function main(): Promise<void> {
  const connection = new Connection(DEVNET_RPC, "confirmed");
  const outDir = fileURLToPath(new URL("../apps/agent/data", import.meta.url));
  fs.mkdirSync(outDir, { recursive: true });
  const keyFile = path.join(outDir, "devnet-creator.json");

  let creator: InstanceType<typeof Keypair>;
  if (fs.existsSync(keyFile)) {
    const arr = JSON.parse(fs.readFileSync(keyFile, "utf8")) as number[];
    creator = Keypair.fromSecretKey(Uint8Array.from(arr));
  } else {
    creator = Keypair.generate();
    fs.writeFileSync(keyFile, JSON.stringify(Array.from(creator.secretKey)));
  }

  const createKey = Keypair.generate();
  const [multisigPda] = multisig.getMultisigPda({
    createKey: createKey.publicKey,
  });
  const [vaultPda] = multisig.getVaultPda({
    multisigPda,
    index: 0,
  });

  console.log("Devnet Creator Pubkey:", creator.publicKey.toBase58());
  console.log("Derived Squads v4 Multisig PDA:", multisigPda.toBase58());
  console.log("Derived Squads v4 Vault PDA (index 0):", vaultPda.toBase58());

  let balance = await connection.getBalance(creator.publicKey);
  if (balance < 0.05 * LAMPORTS_PER_SOL) {
    console.log("Requesting 1 SOL Devnet airdrop...");
    try {
      const sig = await connection.requestAirdrop(
        creator.publicKey,
        LAMPORTS_PER_SOL,
      );
      await connection.confirmTransaction(sig, "confirmed");
      balance = await connection.getBalance(creator.publicKey);
    } catch (err) {
      console.warn(
        "Devnet faucet airdrop failed/rate-limited. Fund the creator pubkey above via https://faucet.solana.com and re-run.",
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
  }

  const [programConfigPda] = multisig.getProgramConfigPda({});
  const programConfig =
    await multisig.accounts.ProgramConfig.fromAccountAddress(
      connection,
      programConfigPda,
    );

  const createIx = multisig.instructions.multisigCreateV2({
    treasury: programConfig.treasury,
    creator: creator.publicKey,
    multisigPda,
    configAuthority: null,
    threshold: 1,
    members: [
      {
        key: creator.publicKey,
        permissions: multisig.types.Permissions.all(),
      },
    ],
    timeLock: 0,
    createKey: createKey.publicKey,
    rentCollector: null,
    memo: "Aegis v2 Devnet Treasury Vault",
  });

  const memoIx = new TransactionInstruction({
    programId: SPL_MEMO_PROGRAM_ID,
    keys: [{ pubkey: creator.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(
      `AEGIS_V2_GENESIS_VAULT:${multisigPda.toBase58()}`,
      "utf8",
    ),
  });

  const tx = new Transaction().add(createIx, memoIx);
  const sig = await sendAndConfirmTransaction(connection, tx, [
    creator,
    createKey,
  ]);

  const explorerCreateTxUrl = `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
  const explorerMultisigUrl = `https://explorer.solana.com/address/${multisigPda.toBase58()}?cluster=devnet`;
  const metadata = {
    creatorPubkey: creator.publicKey.toBase58(),
    multisigPda: multisigPda.toBase58(),
    vaultPda: vaultPda.toBase58(),
    createTxSignature: sig,
    explorerCreateTxUrl,
    explorerMultisigUrl,
    createdAtUtc: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(outDir, "devnet-multisig.json"),
    JSON.stringify(metadata, null, 2),
  );

  console.log("Squads v4 Devnet Multisig Created!");
  console.log("Transaction Explorer:", explorerCreateTxUrl);
  console.log("Multisig Explorer:   ", explorerMultisigUrl);
}

main().catch((err) => {
  console.error("setup-devnet failed:", err);
  process.exit(1);
});
