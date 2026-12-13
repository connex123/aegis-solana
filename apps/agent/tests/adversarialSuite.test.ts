import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { verifyProofBundle } from "../src/ledger/merkleProof.js";
import { buildServer } from "../src/server.js";
import { SolanaRpcService } from "../src/firewall/solanaRpc.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { AegisDatabase } from "../src/ledger/db.js";
import { SOL_MINT, USDC_MINT } from "../src/firewall/swapVerifier.js";

function makeOfflineTestServer() {
  const baseCfg = loadConfig({
    PORT: "8788",
    COINGECKO_PRO_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    X402_SANDBOX_ENABLED: "true",
    AEGIS_DB_PATH: ":memory:",
  });

  const dummyDb = new AegisDatabase(":memory:");
  const dummyCapture = new EvidenceCapture(dummyDb);
  const offlineConn = {
    getLatestBlockhash: async () => {
      throw new Error("offline test rpc");
    },
    getParsedAccountInfo: async () => {
      throw new Error("offline test rpc");
    },
  } as unknown as ConstructorParameters<typeof SolanaRpcService>[0]["devnetConnection"];

  const solanaRpc = new SolanaRpcService({
    mainnetUrl: baseCfg.solanaMainnetRpcUrl,
    devnetUrl: baseCfg.solanaDevnetRpcUrl,
    evidenceCapture: dummyCapture,
    mainnetConnection: offlineConn,
    devnetConnection: offlineConn,
  });

  // Note: server creates its own EvidenceCapture bound to server db, so we only pass disableAutoWsStart & config
  dummyDb.close();
  return buildServer({
    config: baseCfg,
    dbPath: ":memory:",
    disableAutoWsStart: true,
    solanaRpc: undefined,
  });
}

describe("12-Scenario Adversarial Suite, HTTP x402 & Rogue Agent", () => {
  it("runs all 12 adversarial scenarios cleanly with 0 uncited numbers", async () => {
    const { app, services } = makeOfflineTestServer();
    // Override rpc connections to avoid real network timeout in CI/offline runs
    const offlineConn = {
      getLatestBlockhash: async () => {
        throw new Error("offline");
      },
      getParsedAccountInfo: async () => {
        throw new Error("offline");
      },
    };
    (services.solanaRpc as unknown as { mainnet: unknown; devnet: unknown }).mainnet =
      offlineConn;
    (services.solanaRpc as unknown as { mainnet: unknown; devnet: unknown }).devnet =
      offlineConn;

    const res = await app.inject({
      method: "POST",
      url: "/api/audit/run",
    });

    expect(res.statusCode).toBe(200);
    const report = res.json();
    expect(report.totalCount).toBe(12);
    expect(report.passedCount).toBe(12);
    expect(report.uncitedNumberCount).toBe(0);
    expect(verifyProofBundle(report.proofBundle).valid).toBe(true);

    await app.close();
  });

  it("enforces HTTP 402 on POST /v1/x402/verify-swap and executes Rogue Agent abort flow", async () => {
    const { app } = makeOfflineTestServer();

    const unpaidRes = await app.inject({
      method: "POST",
      url: "/v1/x402/verify-swap",
      payload: {
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amountAtomic: "1000000000",
      },
    });
    expect(unpaidRes.statusCode).toBe(402);
    expect(unpaidRes.json().challenge.maxAmountRequired).toBe("5000");

    const rogueRes = await app.inject({
      method: "POST",
      url: "/api/firewall/rogue-demo",
      payload: { scenario: "quote_spoof" },
    });
    expect(rogueRes.statusCode).toBe(200);
    const rogue = rogueRes.json();
    expect(rogue.steps).toHaveLength(4);
    expect(rogue.steps[1].statusCode).toBe(402);
    expect(rogue.finalVerdict).toBe("BLOCK");
    expect(rogue.aborted).toBe(true);
    expect(rogue.signatureVerified).toBe(true);
    expect(rogue.proofVerified).toBe(true);

    await app.close();
  });
});
