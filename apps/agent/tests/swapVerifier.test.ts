import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import { createAegisSigner, verifyProofBundle } from "../src/ledger/merkleProof.js";
import { CoinGeckoRestClient } from "../src/coingecko/restClient.js";
import { LpRugDetector } from "../src/watchtower/lpRugDetector.js";
import { verifySwapAttestation } from "../src/firewall/attestation.js";
import { JupiterClient } from "../src/firewall/jupiterClient.js";
import { SolanaRpcService } from "../src/firewall/solanaRpc.js";
import { SOL_MINT, SwapVerifier, USDC_MINT } from "../src/firewall/swapVerifier.js";
import { verifyX402Gate } from "../src/firewall/x402Gate.js";

function createTestVerifier() {
  const db = new AegisDatabase(":memory:");
  const evidenceCapture = new EvidenceCapture(db);
  const factExtractor = new FactExtractor(db);
  const signer = createAegisSigner();
  const restClient = new CoinGeckoRestClient({
    apiKey: "cg_test",
    evidenceCapture,
    fetchFn: async () => new Response("{}", { status: 404 }),
  });
  const jupiterClient = new JupiterClient({
    evidenceCapture,
    fetchFn: async () => new Response("{}", { status: 404 }),
  });
  const offlineConn = {
    getParsedAccountInfo: async () => {
      throw new Error("offline");
    },
    getLatestBlockhash: async () => {
      throw new Error("offline");
    },
  } as unknown as ConstructorParameters<typeof SolanaRpcService>[0]["mainnetConnection"];

  const solanaRpc = new SolanaRpcService({
    mainnetUrl: "https://api.mainnet-beta.solana.com",
    devnetUrl: "https://api.devnet.solana.com",
    evidenceCapture,
    mainnetConnection: offlineConn,
    devnetConnection: offlineConn,
  });
  const lpRugDetector = new LpRugDetector(restClient, factExtractor);

  const verifier = new SwapVerifier({
    db,
    evidenceCapture,
    factExtractor,
    signer,
    restClient,
    jupiterClient,
    solanaRpc,
    lpRugDetector,
  });

  return { db, signer, verifier };
}

describe("Trade Firewall: SwapVerifier & x402Gate", () => {
  it("blocks quote spoofing (+480 bps above CoinGecko oracle) with valid Ed25519 attestation", async () => {
    const { db, verifier } = createTestVerifier();
    const res = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amountAtomic: "1000000000",
      maxDeviationBps: 150,
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.048,
        mintAuthority: null,
        freezeAuthority: null,
      },
    });

    expect(res.verdict).toBe("BLOCK");
    expect(res.metrics.quoteVsOracleBps).toBe(480);
    expect(verifySwapAttestation(res.attestation)).toBe(true);
    expect(verifyProofBundle(res.proofBundle).valid).toBe(true);
    db.close();
  });

  it("blocks active mintAuthority and freezeAuthority honeypots", async () => {
    const { db, verifier } = createTestVerifier();
    const authPubkey = Keypair.generate().publicKey.toBase58();

    const mintRes = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.0,
        mintAuthority: authPubkey,
        freezeAuthority: null,
      },
    });
    expect(mintRes.verdict).toBe("BLOCK");
    expect(mintRes.metrics.mintAuthorityActive).toBe(true);

    const freezeRes = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.0,
        mintAuthority: null,
        freezeAuthority: authPubkey,
      },
    });
    expect(freezeRes.verdict).toBe("BLOCK");
    expect(freezeRes.metrics.freezeAuthorityActive).toBe(true);
    db.close();
  });

  it("warns on >65% Top-10 concentration and blocks thin pools <$25k", async () => {
    const { db, verifier } = createTestVerifier();

    const whaleRes = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.001,
        mintAuthority: null,
        freezeAuthority: null,
        topHoldersPcts: [25, 15, 10, 8, 6, 5, 4, 3, 2, 2],
        poolReserveUsd: 150_000,
      },
    });
    expect(whaleRes.verdict).toBe("WARN");
    expect(whaleRes.metrics.top10HolderPct).toBe(80);

    const thinRes = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.001,
        mintAuthority: null,
        freezeAuthority: null,
        poolReserveUsd: 14_000,
      },
    });
    expect(thinRes.verdict).toBe("BLOCK");
    db.close();
  });

  it("allows clean swaps when all checks pass", async () => {
    const { db, verifier } = createTestVerifier();
    const res = await verifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.001,
        mintAuthority: null,
        freezeAuthority: null,
        topHoldersPcts: [8, 6, 5, 4, 4, 3, 3, 2, 2, 2],
        gtScore: 84,
        poolReserveUsd: 450_000,
      },
    });
    expect(res.verdict).toBe("ALLOW");
    expect(verifySwapAttestation(res.attestation)).toBe(true);
    db.close();
  });

  it("enforces HTTP 402 payment challenge unless valid X-PAYMENT or sandbox toggle is passed", async () => {
    const unpaid = await verifyX402Gate({
      sandboxEnabled: true,
      payToPubkey: Keypair.generate().publicKey.toBase58(),
      resource: "/v1/x402/verify-swap",
    });
    expect(unpaid.authorized).toBe(false);
    if (!unpaid.authorized) {
      expect(unpaid.statusCode).toBe(402);
      expect(unpaid.challenge.maxAmountRequired).toBe("5000");
    }

    const sandbox = await verifyX402Gate({
      sandboxHeader: "true",
      sandboxEnabled: true,
      payToPubkey: Keypair.generate().publicKey.toBase58(),
      resource: "/v1/x402/verify-swap",
    });
    expect(sandbox.authorized).toBe(true);
    if (sandbox.authorized) {
      expect(sandbox.paymentMode).toBe("SANDBOX");
    }

    const receiptHeader = JSON.stringify({
      txSignature: "5x9aBcDeFgHiJkLmNoPqRsTuVwXyZ1234567890",
      payer: Keypair.generate().publicKey.toBase58(),
      amountAtomic: "5000",
    });

    // A receipt alone is never trusted without an on-chain check.
    const unchecked = await verifyX402Gate({
      paymentHeader: receiptHeader,
      sandboxEnabled: false,
      payToPubkey: Keypair.generate().publicKey.toBase58(),
      resource: "/v1/x402/verify-swap",
    });
    expect(unchecked.authorized).toBe(false);

    const rejected = await verifyX402Gate({
      paymentHeader: receiptHeader,
      sandboxEnabled: false,
      payToPubkey: Keypair.generate().publicKey.toBase58(),
      resource: "/v1/x402/verify-swap",
      verifyOnChainTx: async () => ({ ok: false, reason: "transaction not found" }),
    });
    expect(rejected.authorized).toBe(false);

    const paid = await verifyX402Gate({
      paymentHeader: receiptHeader,
      sandboxEnabled: false,
      payToPubkey: Keypair.generate().publicKey.toBase58(),
      resource: "/v1/x402/verify-swap",
      verifyOnChainTx: async () => ({ ok: true }),
    });
    expect(paid.authorized).toBe(true);
    if (paid.authorized) {
      expect(paid.paymentMode).toBe("ONCHAIN_USDC");
    }
  });
});
