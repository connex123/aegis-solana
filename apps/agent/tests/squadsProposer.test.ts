import { Keypair, SystemProgram } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { describe, expect, it } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { computeTwapTranches, FactExtractor } from "../src/ledger/factExtractor.js";
import { createAegisSigner, verifyProofBundle } from "../src/ledger/merkleProof.js";
import { CoinGeckoRestClient } from "../src/coingecko/restClient.js";
import { LpRugDetector } from "../src/watchtower/lpRugDetector.js";
import { JupiterClient } from "../src/firewall/jupiterClient.js";
import { SolanaRpcService } from "../src/firewall/solanaRpc.js";
import { SOL_MINT, SwapVerifier, USDC_MINT } from "../src/firewall/swapVerifier.js";
import { SquadsProposer } from "../src/treasury/squadsProposer.js";

function setupSquadsDeps() {
  const db = new AegisDatabase(":memory:");
  const evidenceCapture = new EvidenceCapture(db);
  const factExtractor = new FactExtractor(db);
  const signer = createAegisSigner();
  const restClient = new CoinGeckoRestClient({
    apiKey: "cg_test",
    evidenceCapture,
    fetchFn: async () => new Response("{}", { status: 404 }),
  });

  const dummyProgram = SystemProgram.programId.toBase58();
  const dummyWallet = Keypair.generate().publicKey.toBase58();
  const jupiterClient = new JupiterClient({
    evidenceCapture,
    fetchFn: async (url) => {
      if (String(url).includes("/build")) {
        return new Response(
          JSON.stringify({
            swapInstruction: {
              programId: dummyProgram,
              accounts: [
                { pubkey: dummyWallet, isSigner: false, isWritable: true },
              ],
              data: Buffer.from([1, 2, 3, 4]).toString("base64"),
            },
            addressLookupTableAddresses: [],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  const offlineConn = {
    getLatestBlockhash: async () => {
      throw new Error("offline test rpc");
    },
    getParsedAccountInfo: async () => {
      throw new Error("offline test rpc");
    },
  } as unknown as ConstructorParameters<typeof SolanaRpcService>[0]["devnetConnection"];

  const solanaRpc = new SolanaRpcService({
    mainnetUrl: "https://api.mainnet-beta.solana.com",
    devnetUrl: "https://api.devnet.solana.com",
    evidenceCapture,
    mainnetConnection: offlineConn,
    devnetConnection: offlineConn,
  });

  const lpRugDetector = new LpRugDetector(restClient, factExtractor);
  const swapVerifier = new SwapVerifier({
    db,
    evidenceCapture,
    factExtractor,
    signer,
    restClient,
    jupiterClient,
    solanaRpc,
    lpRugDetector,
  });

  const squadsProposer = new SquadsProposer({
    db,
    signer,
    jupiterClient,
    solanaRpc,
    swapVerifier,
  });

  return { db, squadsProposer };
}

describe("Squads v4 Proposer & <=2% Pool-Depth TWAP Sizing", () => {
  it("caps rebalance tranches strictly at <= 2% of pool reserve", () => {
    const plan = computeTwapTranches(45_000, 500_000, 2);
    expect(plan.maxTrancheUsd).toBe(10_000);
    expect(plan.trancheCount).toBe(5);
    expect(plan.tranches.every((t) => t <= 10_000)).toBe(true);
    const total = plan.tranches.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(45_000, 2);
  });

  it("stages Squads v4 vaultTransactionCreate + proposalCreate from Jupiter /build instructions", async () => {
    const { db, squadsProposer } = setupSquadsDeps();
    const createKey = Keypair.generate().publicKey;
    const creator = Keypair.generate().publicKey;
    const [multisigPda] = multisig.getMultisigPda({ createKey });

    const res = await squadsProposer.stageRebalanceProposal({
      multisigPda: multisigPda.toBase58(),
      creatorPubkey: creator.toBase58(),
      transactionIndex: 1,
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      rebalanceUsd: 24_000,
      poolReserveUsd: 500_000,
      swapVerifyOverrides: {
        oraclePriceUsd: 100,
        jupiterEffectivePriceUsd: 100.1,
        mintAuthority: null,
        freezeAuthority: null,
      },
    });

    expect(res.status).toBe("STAGED_SIMULATED");
    expect(res.instructionSource).toBe("JUPITER_V2_BUILD");
    expect(res.trancheAmountUsd).toBeLessThanOrEqual(10_000);
    expect(res.twapPlan.trancheCount).toBe(3);
    expect(res.unsignedProposalTxBase64).toBeTruthy();
    expect(res.proposalSimulation?.serializedMessageSize).toBeGreaterThan(50);
    expect(verifyProofBundle(res.proofBundle).valid).toBe(true);
    expect(db.listSquadsProposals(10)).toHaveLength(1);
    db.close();
  });

  it("aborts and records BLOCKED_BY_FIREWALL when swap fails safety checks", async () => {
    const { db, squadsProposer } = setupSquadsDeps();
    const createKey = Keypair.generate().publicKey;
    const creator = Keypair.generate().publicKey;
    const [multisigPda] = multisig.getMultisigPda({ createKey });

    const res = await squadsProposer.stageRebalanceProposal({
      multisigPda: multisigPda.toBase58(),
      creatorPubkey: creator.toBase58(),
      transactionIndex: 2,
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      rebalanceUsd: 5_000,
      poolReserveUsd: 500_000,
      swapVerifyOverrides: {
        oraclePriceUsd: 100,
        jupiterEffectivePriceUsd: 108, // +800 bps spoofed!
        mintAuthority: null,
        freezeAuthority: null,
      },
    });

    expect(res.status).toBe("BLOCKED_BY_FIREWALL");
    expect(res.firewallVerdict).toBe("BLOCK");
    expect(res.unsignedProposalTxBase64).toBeNull();
    db.close();
  });
});
