import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import { createAegisSigner, verifyProofBundle } from "../src/ledger/merkleProof.js";
import {
  CoinGeckoApiError,
  CoinGeckoRestClient,
} from "../src/coingecko/restClient.js";
import {
  WsMonitor,
  type WatchtowerTriggerEvent,
  type WebSocketLike,
} from "../src/coingecko/wsMonitor.js";
import { SolanaRpcService } from "../src/firewall/solanaRpc.js";
import { LpRugDetector } from "../src/watchtower/lpRugDetector.js";
import { TokenRadar } from "../src/watchtower/tokenRadar.js";

class FakeWebSocket extends EventEmitter implements WebSocketLike {
  public readyState = 1;
  public sentMessages: string[] = [];
  public closed = false;

  send(data: string): void {
    this.sentMessages.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit("close");
  }

  ping(): void {
    // noop
  }
}

describe("WsMonitor Quota Discipline & LpRugDetector", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enforces max 2 WebSocket sockets while multiplexing 6 pools and sleeps after 15m idle", () => {
    vi.useFakeTimers();
    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const created: FakeWebSocket[] = [];

    const monitor = new WsMonitor({
      apiKey: "cg_test_key",
      evidenceCapture: capture,
      idleSleepMs: 15 * 60 * 1000,
      wsFactory: () => {
        const sock = new FakeWebSocket();
        created.push(sock);
        return sock;
      },
    });

    const pools = [
      "pool_1",
      "pool_2",
      "pool_3",
      "pool_4",
      "pool_5",
      "pool_6",
    ];
    monitor.start(pools);

    expect(created).toHaveLength(2);
    expect(monitor.getQuotaStatus().maxSockets).toBe(2);
    expect(monitor.getQuotaStatus().activeSockets).toBe(2);

    // Open and confirm both G5 & G2 subscriptions
    created[0].emit("open");
    created[1].emit("open");
    created[0].emit(
      "message",
      JSON.stringify({ type: "confirm_subscription" }),
    );
    created[1].emit(
      "message",
      JSON.stringify({ type: "confirm_subscription" }),
    );

    // Verify multiplexed set_pools includes all 6 solana:<pool> targets
    const g5SetPools = JSON.parse(created[0].sentMessages[1]) as {
      command: string;
      data: string;
    };
    const g5Data = JSON.parse(g5SetPools.data) as {
      "network_id:pool_addresses": string[];
      action: string;
    };
    expect(g5Data.action).toBe("set_pools");
    expect(g5Data["network_id:pool_addresses"]).toHaveLength(6);
    expect(g5Data["network_id:pool_addresses"][0]).toBe("solana:pool_1");

    // Emit triggers on G5 (>8% move) and G2 (whale trade)
    const triggers: WatchtowerTriggerEvent[] = [];
    monitor.on("trigger", (ev: WatchtowerTriggerEvent) => triggers.push(ev));

    created[0].emit(
      "message",
      JSON.stringify({
        message: { pa: "pool_1", pc_15m: -14.2, buys_15m: 12, sells_15m: 40 },
      }),
    );
    created[1].emit(
      "message",
      JSON.stringify({
        message: { pa: "pool_2", vo: 48500, ty: "sell" },
      }),
    );

    expect(triggers).toHaveLength(2);
    expect(triggers[0].type).toBe("PRICE_SPIKE_15M");
    expect(triggers[1].type).toBe("WHALE_TRADE");
    expect(capture.listRecent(10)).toHaveLength(2);

    // Advance 15 minutes with 0 active clients -> sockets auto-sleep
    vi.advanceTimersByTime(15 * 60 * 1000 + 1000);
    expect(monitor.getQuotaStatus().state).toBe("SLEEPING_IDLE");
    expect(monitor.getQuotaStatus().activeSockets).toBe(0);
    expect(created[0].closed).toBe(true);

    // Adding an SSE client wakes sockets immediately (still capped at 2)
    monitor.addClient();
    expect(created).toHaveLength(4);
    expect(monitor.getQuotaStatus().activeSockets).toBe(2);

    monitor.stop();
    db.close();
  });

  it("detects PumpSwap LP rug removals and gracefully falls back on Raydium & HTTP 400", async () => {
    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const extractor = new FactExtractor(db);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/pools/pumpswap_pool/liquidity_events")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ev1",
                attributes: {
                  kind: "remove",
                  volume_in_usd: "60000",
                  timestamp: "2026-12-11T07:50:00Z",
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/pools/pumpswap_pool")) {
        return new Response(
          JSON.stringify({
            data: {
              id: "solana_pumpswap_pool",
              attributes: { reserve_in_usd: "150000" },
              relationships: { dex: { data: { id: "pumpswap" } } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/pools/raydium_pool/liquidity_events")) {
        throw new Error("Should not call /liquidity_events for Raydium!");
      }
      if (url.includes("/pools/raydium_pool")) {
        return new Response(
          JSON.stringify({
            data: {
              id: "solana_raydium_pool",
              attributes: { reserve_in_usd: "500000" },
              relationships: { dex: { data: { id: "raydium" } } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/pools/meteora_400_pool/liquidity_events")) {
        return new Response(JSON.stringify({ error: "unsupported pool" }), {
          status: 400,
        });
      }
      if (url.includes("/pools/meteora_400_pool")) {
        return new Response(
          JSON.stringify({
            data: {
              id: "solana_meteora_400_pool",
              attributes: { reserve_in_usd: "220000" },
              relationships: { dex: { data: { id: "meteora-damm-v2" } } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const restClient = new CoinGeckoRestClient({
      apiKey: "cg_test_key",
      evidenceCapture: capture,
      fetchFn: mockFetch,
    });
    const detector = new LpRugDetector(restClient, extractor);

    const rugResult = await detector.inspectPoolLiquidity({
      poolAddress: "pumpswap_pool",
      subjectId: "pumpswap_pool",
      nowMs: Date.parse("2026-12-11T08:00:00Z"),
    });
    expect(rugResult.supportedForLiquidityEvents).toBe(true);
    expect(rugResult.alertTriggered).toBe(true);
    expect(rugResult.lpRemovedUsd1h).toBe(60_000);
    expect(rugResult.lpRemovedPctOfReserve).toBe(40);

    const raydiumResult = await detector.inspectPoolLiquidity({
      poolAddress: "raydium_pool",
      subjectId: "raydium_pool",
    });
    expect(raydiumResult.supportedForLiquidityEvents).toBe(false);
    expect(raydiumResult.fallbackMode).toBe("POOL_STATS_DELTA");
    expect(raydiumResult.alertTriggered).toBe(false);

    const http400Result = await detector.inspectPoolLiquidity({
      poolAddress: "meteora_400_pool",
      subjectId: "meteora_400_pool",
    });
    expect(http400Result.supportedForLiquidityEvents).toBe(false);
    expect(http400Result.fallbackMode).toBe("POOL_STATS_DELTA");
    expect(CoinGeckoApiError).toBeDefined();

    db.close();
  });

  it("parses CoinGecko token_holders_list tuple format and flags >20% holder decay", async () => {
    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const extractor = new FactExtractor(db);
    const signer = createAegisSigner();

    const mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/token_price/")) {
        return new Response(
          JSON.stringify({
            data: { attributes: { token_prices: { [mint]: "0.52" } } },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/holders_chart")) {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                token_holders_list: [
                  ["2026-12-04T00:00:00Z", 1000],
                  ["2026-12-11T00:00:00Z", 700],
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/top_holders")) {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                holders: [{ rank: 1, percentage: "25.0" }],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/info")) {
        return new Response(
          JSON.stringify({ data: { attributes: { gt_score: 75 } } }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const restClient = new CoinGeckoRestClient({
      apiKey: "cg_test",
      evidenceCapture: capture,
      fetchFn: mockFetch,
    });
    const offlineConn = {
      getParsedAccountInfo: async () => ({
        context: { slot: 1 },
        value: {
          owner: { toBase58: () => "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          lamports: 1000000,
          data: { parsed: { info: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: "1000000" } } },
        },
      }),
    } as unknown as ConstructorParameters<typeof SolanaRpcService>[0]["mainnetConnection"];

    const solanaRpc = new SolanaRpcService({
      mainnetUrl: "https://api.mainnet-beta.solana.com",
      devnetUrl: "https://api.devnet.solana.com",
      evidenceCapture: capture,
      mainnetConnection: offlineConn,
      devnetConnection: offlineConn,
    });
    const detector = new LpRugDetector(restClient, extractor);
    const radar = new TokenRadar({
      db,
      factExtractor: extractor,
      signer,
      restClient,
      solanaRpc,
      lpRugDetector: detector,
    });

    const report = await radar.inspectToken({ mintAddress: mint });
    expect(report.flags).toContain("HOLDER_DECAY_GT_20_PCT");
    expect(
      report.claims.some(
        (c) => c.metric === "holder_count_latest" && c.valueNum === 700,
      ),
    ).toBe(true);
    expect(verifyProofBundle(report.proofBundle).valid).toBe(true);
    db.close();
  });
});
