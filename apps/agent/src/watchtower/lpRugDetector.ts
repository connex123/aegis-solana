import {
  CoinGeckoApiError,
  type CoinGeckoRestClient,
} from "../coingecko/restClient.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import type { EvidenceRecord } from "../ledger/evidenceCapture.js";
import type {
  FactExtractor,
  SourceLabel,
  VerifiedClaim,
} from "../ledger/factExtractor.js";

const SUPPORTED_LP_DEXES = new Set([
  "pumpswap",
  "pump-swap",
  "pump_swap",
  "meteora-damm-v2",
  "meteora_damm_v2",
  "meteora-dammv2",
  "meteoradammv2",
]);

export interface LpDrainInspectionResult {
  poolAddress: string;
  dexId: string;
  supportedForLiquidityEvents: boolean;
  fallbackMode: "NONE" | "POOL_STATS_DELTA";
  alertTriggered: boolean;
  lpRemovedUsd1h: number;
  lpRemovedPctOfReserve: number;
  poolReserveUsd: number;
  evidenceIds: string[];
  claims: VerifiedClaim[];
}

export function extractDexId(poolPayload: Record<string, unknown>): string {
  const data = poolPayload.data as Record<string, unknown> | undefined;
  const rel = data?.relationships as
    | { dex?: { data?: { id?: unknown } } }
    | undefined;
  const attrs = data?.attributes as Record<string, unknown> | undefined;
  const raw =
    rel?.dex?.data?.id ??
    attrs?.dex_id ??
    poolPayload.dex_id ??
    "unknown";
  return String(raw).trim().toLowerCase();
}

export class LpRugDetector {
  constructor(
    private readonly restClient: CoinGeckoRestClient,
    private readonly factExtractor: FactExtractor,
  ) {}

  async inspectPoolLiquidity(input: {
    poolAddress: string;
    subjectId: string;
    sourceLabel?: SourceLabel;
    trace?: ProvenanceStep[];
    injectedPoolEvidence?: EvidenceRecord<Record<string, unknown>>;
    injectedEventsEvidence?: EvidenceRecord<Record<string, unknown>>;
    nowMs?: number;
  }): Promise<LpDrainInspectionResult> {
    const sourceLabel = input.sourceLabel ?? "LIVE_COINGECKO";
    const evidenceIds: string[] = [];

    const poolEvidence =
      input.injectedPoolEvidence ??
      (await this.restClient.getPoolInfo(input.poolAddress, input.trace))
        .evidence;
    evidenceIds.push(poolEvidence.evidenceId);

    const poolClaims = this.factExtractor.extractPoolFacts(
      poolEvidence,
      input.subjectId,
      sourceLabel,
    );
    const reserveClaim = poolClaims.find(
      (c) => c.metric === "pool_reserve_usd",
    );
    const poolReserveUsd = reserveClaim?.valueNum ?? 0;
    const dexId = extractDexId(poolEvidence.parsed);
    const isSupported = SUPPORTED_LP_DEXES.has(dexId);

    if (!isSupported && !input.injectedEventsEvidence) {
      input.trace?.push({
        step: "LP drain DEX guard fallback",
        source: "REST",
        endpoint: `/onchain/networks/solana/pools/${input.poolAddress}/liquidity_events`,
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: `DEX '${dexId}' unsupported for /liquidity_events; falling back to OnchainPoolStats reserve-delta monitoring.`,
      });
      return {
        poolAddress: input.poolAddress,
        dexId,
        supportedForLiquidityEvents: false,
        fallbackMode: "POOL_STATS_DELTA",
        alertTriggered: false,
        lpRemovedUsd1h: 0,
        lpRemovedPctOfReserve: 0,
        poolReserveUsd,
        evidenceIds,
        claims: poolClaims,
      };
    }

    let eventsEvidence: EvidenceRecord<Record<string, unknown>>;
    try {
      eventsEvidence =
        input.injectedEventsEvidence ??
        (
          await this.restClient.getPoolLiquidityEvents(
            input.poolAddress,
            "remove",
            input.trace,
          )
        ).evidence;
    } catch (err) {
      if (err instanceof CoinGeckoApiError && err.statusCode === 400) {
        input.trace?.push({
          step: "LP events HTTP 400 fallback",
          source: "REST",
          endpoint: `/onchain/networks/solana/pools/${input.poolAddress}/liquidity_events`,
          durationMs: 0,
          timestampUtc: new Date().toISOString(),
          detail:
            "CoinGecko returned HTTP 400 for /liquidity_events; falling back to OnchainPoolStats reserve-delta monitoring.",
        });
        return {
          poolAddress: input.poolAddress,
          dexId,
          supportedForLiquidityEvents: false,
          fallbackMode: "POOL_STATS_DELTA",
          alertTriggered: false,
          lpRemovedUsd1h: 0,
          lpRemovedPctOfReserve: 0,
          poolReserveUsd,
          evidenceIds,
          claims: poolClaims,
        };
      }
      throw err;
    }

    evidenceIds.push(eventsEvidence.evidenceId);
    const lpClaims = this.factExtractor.extractLpDrainFacts(
      eventsEvidence,
      poolReserveUsd,
      input.subjectId,
      sourceLabel,
      input.nowMs,
    );

    const removedUsd =
      lpClaims.find((c) => c.metric === "lp_removed_usd_1h")?.valueNum ?? 0;
    const removedPct =
      lpClaims.find((c) => c.metric === "lp_removed_pct_of_reserve")
        ?.valueNum ?? 0;

    const alertTriggered = removedPct > 15 || removedUsd >= 50_000;

    return {
      poolAddress: input.poolAddress,
      dexId,
      supportedForLiquidityEvents: true,
      fallbackMode: "NONE",
      alertTriggered,
      lpRemovedUsd1h: removedUsd,
      lpRemovedPctOfReserve: removedPct,
      poolReserveUsd,
      evidenceIds,
      claims: [...poolClaims, ...lpClaims],
    };
  }
}
