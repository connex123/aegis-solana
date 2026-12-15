import { Keypair, PublicKey, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import { createAegisSigner } from "../src/ledger/merkleProof.js";
import { CoinGeckoRestClient } from "../src/coingecko/restClient.js";
import { LpRugDetector } from "../src/watchtower/lpRugDetector.js";
import {
  InvalidMintAddressError,
  TokenRadar,
} from "../src/watchtower/tokenRadar.js";
import { SolanaRpcService } from "../src/firewall/solanaRpc.js";
import {
  SOLANA_DEVNET_USDC_MINT,
  checkUsdcPaymentTransaction,
  createOnChainUsdcVerifier,
} from "../src/firewall/x402Gate.js";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

type RpcConn = ConstructorParameters<typeof SolanaRpcService>[0]["mainnetConnection"];

function createRadar(opts: { priceUsd?: number; mintInfo?: boolean }) {
  const db = new AegisDatabase(":memory:");
  const evidenceCapture = new EvidenceCapture(db);
  const factExtractor = new FactExtractor(db);
  const restClient = new CoinGeckoRestClient({
    apiKey: "cg_test",
    evidenceCapture,
    fetchFn: async (input) => {
      const url = String(input);
      if (opts.priceUsd !== undefined && url.includes("/token_price/")) {
        return new Response(
          JSON.stringify({
            data: { attributes: { token_prices: { [JUP]: String(opts.priceUsd) } } },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });
  const conn = {
    getParsedAccountInfo: async () => {
      if (!opts.mintInfo) throw new Error("offline");
      return {
        context: { slot: 1 },
        value: {
          owner: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
          lamports: 1,
          data: {
            parsed: {
              info: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: "1" },
            },
          },
        },
      };
    },
  } as unknown as RpcConn;
  const solanaRpc = new SolanaRpcService({
    mainnetUrl: "https://api.mainnet-beta.solana.com",
    devnetUrl: "https://api.devnet.solana.com",
    evidenceCapture,
    mainnetConnection: conn,
    devnetConnection: conn,
  });
  const radar = new TokenRadar({
    db,
    factExtractor,
    signer: createAegisSigner(),
    restClient,
    solanaRpc,
    lpRugDetector: new LpRugDetector(restClient, factExtractor),
  });
  return { db, radar };
}

describe("Token radar fails closed", () => {
  it("rejects malformed mint addresses instead of grading them", async () => {
    const { db, radar } = createRadar({});
    await expect(radar.inspectToken({ mintAddress: "notarealmint" })).rejects.toBeInstanceOf(
      InvalidMintAddressError,
    );
    await expect(radar.inspectToken({ mintAddress: "" })).rejects.toBeInstanceOf(
      InvalidMintAddressError,
    );
    db.close();
  });

  it("returns UNVERIFIED, never LOW, when no live data is available", async () => {
    const { db, radar } = createRadar({});
    const res = await radar.inspectToken({ mintAddress: JUP });
    expect(res.riskGrade).toBe("UNVERIFIED");
    expect(res.flags).toContain("MINT_AUTHORITY_CHECK_UNAVAILABLE");
    expect(res.flags).toContain("NO_COINGECKO_MARKET_DATA");
    db.close();
  });

  it("grades normally and labels each claim with its real source", async () => {
    const { db, radar } = createRadar({ priceUsd: 0.5, mintInfo: true });
    const res = await radar.inspectToken({ mintAddress: JUP });
    expect(res.riskGrade).toBe("LOW");
    const label = (metric: string) => res.claims.find((c) => c.metric === metric)?.sourceLabel;
    expect(label("token_price_usd")).toBe("LIVE_COINGECKO");
    expect(label("mint_authority_active")).toBe("LIVE_SOLANA_RPC");
    expect(label("freeze_authority_active")).toBe("LIVE_SOLANA_RPC");
    db.close();
  });
});

describe("x402 on-chain USDC payment check", () => {
  const payTo = Keypair.generate().publicKey.toBase58();
  const payer = Keypair.generate().publicKey.toBase58();
  const now = 1_800_000_000;

  function bal(accountIndex: number, owner: string, amount: string) {
    return {
      accountIndex,
      mint: SOLANA_DEVNET_USDC_MINT,
      owner,
      uiTokenAmount: { amount, decimals: 6, uiAmount: null, uiAmountString: "" },
    };
  }

  function tx(opts: { paid?: string; err?: unknown; blockTime?: number }) {
    const paid = BigInt(opts.paid ?? "5000");
    return {
      blockTime: opts.blockTime ?? now - 30,
      meta: {
        err: opts.err ?? null,
        preTokenBalances: [bal(1, payer, "1000000"), bal(2, payTo, "0")],
        postTokenBalances: [
          bal(1, payer, String(1_000_000n - paid)),
          bal(2, payTo, String(paid)),
        ],
      },
    } as unknown as ParsedTransactionWithMeta;
  }

  const base = {
    payTo,
    payer,
    usdcMint: SOLANA_DEVNET_USDC_MINT,
    minAmountAtomic: 5000n,
    maxAgeSec: 900,
    nowSec: now,
  };

  it("accepts a recent successful USDC transfer to payTo", () => {
    expect(checkUsdcPaymentTransaction(tx({}), base)).toEqual({ ok: true });
  });

  it("rejects missing, failed, stale, underpaid, or mismatched-payer transactions", () => {
    expect(checkUsdcPaymentTransaction(null, base).ok).toBe(false);
    expect(checkUsdcPaymentTransaction(tx({ err: { InstructionError: [0, "x"] } }), base).ok).toBe(false);
    expect(checkUsdcPaymentTransaction(tx({ blockTime: now - 3600 }), base).ok).toBe(false);
    expect(checkUsdcPaymentTransaction(tx({ paid: "4999" }), base).ok).toBe(false);
    expect(
      checkUsdcPaymentTransaction(tx({}), { ...base, payer: Keypair.generate().publicKey.toBase58() }).ok,
    ).toBe(false);
  });

  it("rejects replaying the same payment signature", async () => {
    const db = new AegisDatabase(":memory:");
    const fixedTx = tx({ blockTime: Math.floor(Date.now() / 1000) - 10 });
    const verify = createOnChainUsdcVerifier({
      connection: { getParsedTransaction: async () => fixedTx } as never,
      payTo,
      claimSignature: (sig, p) => db.claimX402Payment(sig, p),
    });
    const receipt = { txSignature: "sig_abc_1234567890", payer, amountAtomic: "5000" };
    expect(await verify(receipt)).toEqual({ ok: true });
    const replay = await verify(receipt);
    expect(replay.ok).toBe(false);
    db.close();
  });
});
