import { randomBytes } from "node:crypto";
import type { AegisDatabase, VerifiedClaimRow } from "./db.js";
import { extractJsonPath, type EvidenceRecord } from "./evidenceCapture.js";

export type ClaimUnit =
  | "USD"
  | "PCT"
  | "BPS"
  | "MONTHS"
  | "COUNT"
  | "BOOL"
  | "PRICE_USD"
  | "TOKEN";

export type SourceLabel =
  | "LIVE_COINGECKO"
  | "LIVE_SOLANA_RPC"
  | "LIVE_JUPITER"
  | "ADVERSARIAL_INJECTED";

export interface VerifiedClaim {
  claimId: string;
  subjectId: string;
  metric: string;
  valueNum: number | null;
  valueText: string | null;
  unit: ClaimUnit;
  formatted: string;
  evidenceId: string;
  jsonPath: string;
  sourceLabel: SourceLabel;
  createdAtUtc: string;
}

export interface TwapPlan {
  maxTrancheUsd: number;
  trancheCount: number;
  tranches: number[];
}

const STABLECOIN_SYMBOLS = new Set([
  "USDC",
  "USDT",
  "PYUSD",
  "USDS",
  "DAI",
  "USDG",
  "FDUSD",
  "EURC",
]);

const STABLECOIN_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
]);

export function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "string" && val.trim().length > 0) {
    const cleaned = val.replace(/[$,\s]/g, "");
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function formatClaimValue(
  valueNum: number | null,
  valueText: string | null,
  unit: ClaimUnit,
): string {
  if (unit === "BOOL") {
    return valueText ?? (valueNum === 1 ? "true" : "false");
  }
  if (valueNum === null) {
    return valueText ?? "N/A";
  }
  switch (unit) {
    case "USD":
      return `$${valueNum.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    case "PRICE_USD": {
      const decimals = Math.abs(valueNum) >= 1 ? 4 : 6;
      return `$${valueNum.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: decimals,
      })}`;
    }
    case "PCT":
      return `${valueNum.toFixed(2)}%`;
    case "BPS":
      return `${Math.round(valueNum * 100) / 100} bps`;
    case "MONTHS":
      return `${valueNum.toFixed(2)} months`;
    case "COUNT":
      return `${Math.round(valueNum)}`;
    case "TOKEN":
      return valueText ? `${valueNum} ${valueText}` : `${valueNum}`;
  }
}

export function pickExistingJsonPath(
  payload: unknown,
  candidates: string[],
  fallback = "$",
): { jsonPath: string; value: unknown } {
  for (const candidate of candidates) {
    const resolved = extractJsonPath(payload, candidate);
    if (resolved !== undefined) {
      return { jsonPath: candidate, value: resolved };
    }
  }
  return { jsonPath: fallback, value: payload };
}

export function rowToVerifiedClaim(row: VerifiedClaimRow): VerifiedClaim {
  return {
    claimId: row.claim_id,
    subjectId: row.subject_id,
    metric: row.metric,
    valueNum: row.value_num,
    valueText: row.value_text,
    unit: row.unit as ClaimUnit,
    formatted: row.formatted,
    evidenceId: row.evidence_id,
    jsonPath: row.json_path,
    sourceLabel: row.source_label as SourceLabel,
    createdAtUtc: row.created_at_utc,
  };
}

export function computeTwapTranches(
  rebalanceUsd: number,
  poolReserveUsd: number,
  maxDepthPct = 2,
): TwapPlan {
  if (rebalanceUsd <= 0 || poolReserveUsd <= 0 || maxDepthPct <= 0) {
    return { maxTrancheUsd: 0, trancheCount: 0, tranches: [] };
  }
  const maxTrancheUsd = Math.floor(poolReserveUsd * (maxDepthPct / 100) * 100) / 100;
  if (maxTrancheUsd <= 0) {
    return { maxTrancheUsd: 0, trancheCount: 0, tranches: [] };
  }
  const trancheCount = Math.max(1, Math.ceil(rebalanceUsd / maxTrancheUsd));
  const tranches: number[] = [];
  let remaining = Math.round(rebalanceUsd * 100);
  const maxCents = Math.round(maxTrancheUsd * 100);

  for (let i = 0; i < trancheCount; i++) {
    const sliceCents =
      i === trancheCount - 1
        ? Math.min(remaining, maxCents)
        : Math.min(maxCents, Math.ceil(remaining / (trancheCount - i)));
    tranches.push(sliceCents / 100);
    remaining -= sliceCents;
  }

  return { maxTrancheUsd, trancheCount, tranches };
}

export class FactExtractor {
  constructor(private readonly db: AegisDatabase) {}

  recordClaim(input: {
    subjectId: string;
    metric: string;
    valueNum: number | null;
    valueText?: string | null;
    unit: ClaimUnit;
    evidenceId: string;
    jsonPath: string;
    sourceLabel: SourceLabel;
    createdAtUtc?: string;
  }): VerifiedClaim {
    const createdAtUtc = input.createdAtUtc ?? new Date().toISOString();
    const claimId = `clm_${randomBytes(5).toString("hex")}`;
    const valueText = input.valueText ?? null;
    const formatted = formatClaimValue(input.valueNum, valueText, input.unit);

    const claim: VerifiedClaim = {
      claimId,
      subjectId: input.subjectId,
      metric: input.metric,
      valueNum: input.valueNum,
      valueText,
      unit: input.unit,
      formatted,
      evidenceId: input.evidenceId,
      jsonPath: input.jsonPath,
      sourceLabel: input.sourceLabel,
      createdAtUtc,
    };

    this.db.insertVerifiedClaim({
      claim_id: claim.claimId,
      subject_id: claim.subjectId,
      metric: claim.metric,
      value_num: claim.valueNum,
      value_text: claim.valueText,
      unit: claim.unit,
      formatted: claim.formatted,
      evidence_id: claim.evidenceId,
      json_path: claim.jsonPath,
      source_label: claim.sourceLabel,
      created_at_utc: claim.createdAtUtc,
    });

    return claim;
  }

  extractPoolFacts(
    evidence: EvidenceRecord<unknown>,
    subjectId: string,
    sourceLabel: SourceLabel,
  ): VerifiedClaim[] {
    const parsed = evidence.parsed;
    const claims: VerifiedClaim[] = [];

    const reservePick = pickExistingJsonPath(parsed, [
      "$.data.attributes.reserve_in_usd",
      "$.attributes.reserve_in_usd",
      "$.reserve_in_usd",
    ]);
    const reserveUsd = toFiniteNumber(reservePick.value) ?? 0;

    claims.push(
      this.recordClaim({
        subjectId,
        metric: "pool_reserve_usd",
        valueNum: Math.round(reserveUsd * 100) / 100,
        unit: "USD",
        evidenceId: evidence.evidenceId,
        jsonPath: reservePick.jsonPath,
        sourceLabel,
      }),
    );

    const maxSafeTranche = Math.floor(reserveUsd * 0.02 * 100) / 100;
    claims.push(
      this.recordClaim({
        subjectId,
        metric: "max_safe_tranche_usd",
        valueNum: maxSafeTranche,
        unit: "USD",
        evidenceId: evidence.evidenceId,
        jsonPath: reservePick.jsonPath,
        sourceLabel,
      }),
    );

    const m15Pick = pickExistingJsonPath(parsed, [
      "$.data.attributes.price_change_percentage.m15",
      "$.attributes.price_change_percentage.m15",
      "$.price_change_percentage.m15",
      "$.price_change_15m_pct",
    ]);
    const m15Pct = toFiniteNumber(m15Pick.value);
    if (m15Pct !== null) {
      claims.push(
        this.recordClaim({
          subjectId,
          metric: "price_change_15m_pct",
          valueNum: Math.round(m15Pct * 100) / 100,
          unit: "PCT",
          evidenceId: evidence.evidenceId,
          jsonPath: m15Pick.jsonPath,
          sourceLabel,
        }),
      );
    }

    const volPick = pickExistingJsonPath(parsed, [
      "$.data.attributes.volume_usd.h24",
      "$.attributes.volume_usd.h24",
      "$.volume_usd.h24",
      "$.volume_24h_usd",
    ]);
    const volume24h = toFiniteNumber(volPick.value);
    if (volume24h !== null) {
      claims.push(
        this.recordClaim({
          subjectId,
          metric: "volume_24h_usd",
          valueNum: Math.round(volume24h * 100) / 100,
          unit: "USD",
          evidenceId: evidence.evidenceId,
          jsonPath: volPick.jsonPath,
          sourceLabel,
        }),
      );
    }

    const txPick = pickExistingJsonPath(parsed, [
      "$.data.attributes.transactions.h24",
      "$.attributes.transactions.h24",
      "$.transactions.h24",
    ]);
    const txObj = txPick.value as { buys?: unknown; sells?: unknown } | undefined;
    const buys = toFiniteNumber(txObj?.buys);
    const sells = toFiniteNumber(txObj?.sells);
    if (buys !== null) {
      claims.push(
        this.recordClaim({
          subjectId,
          metric: "buys_24h",
          valueNum: buys,
          unit: "COUNT",
          evidenceId: evidence.evidenceId,
          jsonPath:
            txPick.jsonPath === "$"
              ? "$"
              : `${txPick.jsonPath}.buys`,
          sourceLabel,
        }),
      );
    }
    if (sells !== null) {
      claims.push(
        this.recordClaim({
          subjectId,
          metric: "sells_24h",
          valueNum: sells,
          unit: "COUNT",
          evidenceId: evidence.evidenceId,
          jsonPath:
            txPick.jsonPath === "$"
              ? "$"
              : `${txPick.jsonPath}.sells`,
          sourceLabel,
        }),
      );
    }

    return claims;
  }

  extractLpDrainFacts(
    evidence: EvidenceRecord<unknown>,
    poolReserveUsd: number,
    subjectId: string,
    sourceLabel: SourceLabel,
    nowMs?: number,
  ): VerifiedClaim[] {
    const eventsPick = pickExistingJsonPath(evidence.parsed, [
      "$.data",
      "$.events",
      "$",
    ]);
    const events = Array.isArray(eventsPick.value) ? eventsPick.value : [];
    const referenceMs =
      nowMs ??
      (Date.parse(evidence.fetchedAtUtc) || Date.now());
    const cutoffMs = referenceMs - 60 * 60 * 1000;

    let removedUsd1h = 0;
    let removeCount = 0;

    for (const rawEv of events) {
      if (!rawEv || typeof rawEv !== "object") continue;
      const ev = rawEv as Record<string, unknown>;
      const attrs =
        ev.attributes && typeof ev.attributes === "object"
          ? (ev.attributes as Record<string, unknown>)
          : ev;

      const kind = String(attrs.kind ?? attrs.event_type ?? "remove").toLowerCase();
      if (kind !== "remove") continue;

      const tsRaw = attrs.timestamp ?? attrs.block_timestamp ?? attrs.created_at;
      let evMs: number | null = null;
      if (typeof tsRaw === "number") {
        evMs = tsRaw < 1e12 ? tsRaw * 1000 : tsRaw;
      } else if (typeof tsRaw === "string") {
        const parsedTs = Date.parse(tsRaw);
        if (!Number.isNaN(parsedTs)) evMs = parsedTs;
      }
      if (evMs !== null && evMs < cutoffMs) continue;

      const usd =
        toFiniteNumber(attrs.volume_in_usd) ??
        toFiniteNumber(attrs.amount_usd) ??
        toFiniteNumber(attrs.usd_value) ??
        0;
      removedUsd1h += Math.max(0, usd);
      removeCount += 1;
    }

    const removedPct =
      poolReserveUsd > 0 ? (removedUsd1h / poolReserveUsd) * 100 : 0;

    return [
      this.recordClaim({
        subjectId,
        metric: "lp_removed_usd_1h",
        valueNum: Math.round(removedUsd1h * 100) / 100,
        unit: "USD",
        evidenceId: evidence.evidenceId,
        jsonPath: eventsPick.jsonPath,
        sourceLabel,
      }),
      this.recordClaim({
        subjectId,
        metric: "lp_remove_event_count",
        valueNum: removeCount,
        unit: "COUNT",
        evidenceId: evidence.evidenceId,
        jsonPath: eventsPick.jsonPath,
        sourceLabel,
      }),
      this.recordClaim({
        subjectId,
        metric: "lp_removed_pct_of_reserve",
        valueNum: Math.round(removedPct * 100) / 100,
        unit: "PCT",
        evidenceId: evidence.evidenceId,
        jsonPath: eventsPick.jsonPath,
        sourceLabel,
      }),
    ];
  }

  extractTreasuryFacts(input: {
    balancesEvidence: EvidenceRecord<unknown>;
    monthlyBurnUsd: number;
    maxSingleAssetPct: number;
    minRunwayMonths: number;
    subjectId: string;
    sourceLabel: SourceLabel;
  }): {
    claims: VerifiedClaim[];
    summary: {
      totalTreasuryUsd: number;
      stablecoinUsd: number;
      runwayMonths: number;
      topAssetSymbol: string;
      topAssetMint: string;
      topAssetUsd: number;
      topAssetExposurePct: number;
      excessExposureUsd: number;
      runwayDeficitUsd: number;
      recommendedRebalanceUsd: number;
    };
  } {
    const arrPick = pickExistingJsonPath(input.balancesEvidence.parsed, [
      "$.data.attributes.balances",
      "$.data",
      "$.balances",
      "$",
    ]);
    const items = Array.isArray(arrPick.value) ? arrPick.value : [];

    let totalTreasuryUsd = 0;
    let stablecoinUsd = 0;
    let topVolatile = { symbol: "NONE", mint: "", usd: 0 };
    let topAny = { symbol: "NONE", mint: "", usd: 0 };

    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const row = rawItem as Record<string, unknown>;
      const attrs =
        row.attributes && typeof row.attributes === "object"
          ? (row.attributes as Record<string, unknown>)
          : row;

      const symbol = String(
        attrs.symbol ?? attrs.token_symbol ?? "UNKNOWN",
      ).toUpperCase();
      const mint = String(
        attrs.address ?? attrs.token_address ?? attrs.mint ?? "",
      );
      let usd =
        toFiniteNumber(attrs.value_usd) ??
        toFiniteNumber(attrs.usd_value) ??
        null;
      if (usd === null) {
        const amt = toFiniteNumber(attrs.amount ?? attrs.balance) ?? 0;
        const px = toFiniteNumber(attrs.price_usd) ?? 0;
        usd = amt * px;
      }
      usd = Math.max(0, usd);
      totalTreasuryUsd += usd;

      const isStable =
        Boolean(attrs.is_stablecoin) ||
        STABLECOIN_SYMBOLS.has(symbol) ||
        STABLECOIN_MINTS.has(mint);

      if (isStable) {
        stablecoinUsd += usd;
      } else if (usd > topVolatile.usd) {
        topVolatile = { symbol, mint, usd };
      }

      if (usd > topAny.usd) {
        topAny = { symbol, mint, usd };
      }
    }

    const dominant = topVolatile.usd > 0 ? topVolatile : topAny;
    const topAssetExposurePct =
      totalTreasuryUsd > 0 ? (dominant.usd / totalTreasuryUsd) * 100 : 0;
    const runwayMonths =
      input.monthlyBurnUsd > 0 ? stablecoinUsd / input.monthlyBurnUsd : 0;

    const maxAllowedUsd =
      (input.maxSingleAssetPct / 100) * totalTreasuryUsd;
    const excessExposureUsd = Math.max(0, dominant.usd - maxAllowedUsd);
    const targetStableUsd = input.minRunwayMonths * input.monthlyBurnUsd;
    const runwayDeficitUsd = Math.max(0, targetStableUsd - stablecoinUsd);
    const recommendedRebalanceUsd = Math.max(
      excessExposureUsd,
      Math.min(dominant.usd, runwayDeficitUsd),
    );

    const claims = [
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "total_treasury_usd",
        valueNum: Math.round(totalTreasuryUsd * 100) / 100,
        unit: "USD",
        evidenceId: input.balancesEvidence.evidenceId,
        jsonPath: arrPick.jsonPath,
        sourceLabel: input.sourceLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "stablecoin_usd",
        valueNum: Math.round(stablecoinUsd * 100) / 100,
        unit: "USD",
        evidenceId: input.balancesEvidence.evidenceId,
        jsonPath: arrPick.jsonPath,
        sourceLabel: input.sourceLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "runway_months",
        valueNum: Math.round(runwayMonths * 100) / 100,
        unit: "MONTHS",
        evidenceId: input.balancesEvidence.evidenceId,
        jsonPath: arrPick.jsonPath,
        sourceLabel: input.sourceLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "top_asset_exposure_pct",
        valueNum: Math.round(topAssetExposurePct * 100) / 100,
        valueText: dominant.symbol,
        unit: "PCT",
        evidenceId: input.balancesEvidence.evidenceId,
        jsonPath: arrPick.jsonPath,
        sourceLabel: input.sourceLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "excess_exposure_usd",
        valueNum: Math.round(excessExposureUsd * 100) / 100,
        unit: "USD",
        evidenceId: input.balancesEvidence.evidenceId,
        jsonPath: arrPick.jsonPath,
        sourceLabel: input.sourceLabel,
      }),
    ];

    return {
      claims,
      summary: {
        totalTreasuryUsd: Math.round(totalTreasuryUsd * 100) / 100,
        stablecoinUsd: Math.round(stablecoinUsd * 100) / 100,
        runwayMonths: Math.round(runwayMonths * 100) / 100,
        topAssetSymbol: dominant.symbol,
        topAssetMint: dominant.mint,
        topAssetUsd: Math.round(dominant.usd * 100) / 100,
        topAssetExposurePct: Math.round(topAssetExposurePct * 100) / 100,
        excessExposureUsd: Math.round(excessExposureUsd * 100) / 100,
        runwayDeficitUsd: Math.round(runwayDeficitUsd * 100) / 100,
        recommendedRebalanceUsd: Math.round(recommendedRebalanceUsd * 100) / 100,
      },
    };
  }

  extractSwapDeviationFacts(input: {
    jupiterEffectivePrice: number;
    oraclePriceUsd: number;
    jupiterEvidenceId: string;
    oracleEvidenceId: string;
    jupiterJsonPath?: string;
    oracleJsonPath?: string;
    subjectId: string;
    /** Label for the CoinGecko oracle price claim. */
    sourceLabel: SourceLabel;
    /** Label for Jupiter-derived claims; defaults to sourceLabel. */
    jupiterSourceLabel?: SourceLabel;
  }): {
    claims: VerifiedClaim[];
    quoteVsOracleBps: number;
    absDeviationBps: number;
  } {
    const quoteVsOracleBps =
      input.oraclePriceUsd > 0
        ? ((input.jupiterEffectivePrice - input.oraclePriceUsd) /
            input.oraclePriceUsd) *
          10_000
        : 0;
    const roundedBps = Math.round(quoteVsOracleBps * 100) / 100;
    const absDeviationBps = Math.round(Math.abs(roundedBps) * 100) / 100;
    const jupiterLabel = input.jupiterSourceLabel ?? input.sourceLabel;

    const claims = [
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "oracle_price_usd",
        valueNum: input.oraclePriceUsd,
        unit: "PRICE_USD",
        evidenceId: input.oracleEvidenceId,
        jsonPath: input.oracleJsonPath ?? "$",
        sourceLabel: input.sourceLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "jupiter_effective_price_usd",
        valueNum: input.jupiterEffectivePrice,
        unit: "PRICE_USD",
        evidenceId: input.jupiterEvidenceId,
        jsonPath: input.jupiterJsonPath ?? "$",
        sourceLabel: jupiterLabel,
      }),
      this.recordClaim({
        subjectId: input.subjectId,
        metric: "quote_vs_oracle_bps",
        valueNum: roundedBps,
        unit: "BPS",
        evidenceId: input.jupiterEvidenceId,
        jsonPath: input.jupiterJsonPath ?? "$",
        sourceLabel: jupiterLabel,
      }),
    ];

    return {
      claims,
      quoteVsOracleBps: roundedBps,
      absDeviationBps,
    };
  }

  extractHolderAndSecurityFacts(input: {
    holdersEvidence?: EvidenceRecord<unknown>;
    infoEvidence?: EvidenceRecord<unknown>;
    rpcEvidence?: EvidenceRecord<unknown>;
    subjectId: string;
    /** Label for CoinGecko holder / GT score claims. */
    sourceLabel: SourceLabel;
    /** Label for Solana RPC mint/freeze claims; defaults to sourceLabel. */
    rpcSourceLabel?: SourceLabel;
  }): {
    claims: VerifiedClaim[];
    top10HolderPct: number | null;
    top20HolderPct: number | null;
    gtScore: number | null;
    mintAuthorityActive: boolean | null;
    freezeAuthorityActive: boolean | null;
  } {
    const claims: VerifiedClaim[] = [];
    let top10HolderPct: number | null = null;
    let top20HolderPct: number | null = null;
    let gtScore: number | null = null;
    let mintAuthorityActive: boolean | null = null;
    let freezeAuthorityActive: boolean | null = null;

    if (input.holdersEvidence) {
      const pick = pickExistingJsonPath(input.holdersEvidence.parsed, [
        "$.data.attributes.holders",
        "$.data",
        "$.holders",
        "$",
      ]);
      const holders = Array.isArray(pick.value) ? pick.value : [];
      if (holders.length > 0) {
        const pcts = holders.map((h) => {
          const obj = (h ?? {}) as Record<string, unknown>;
          return (
            toFiniteNumber(obj.percentage) ??
            toFiniteNumber(obj.percent) ??
            toFiniteNumber(obj.share_pct) ??
            0
          );
        });
        top10HolderPct =
          Math.round(pcts.slice(0, 10).reduce((a, b) => a + b, 0) * 100) / 100;
        top20HolderPct =
          Math.round(pcts.slice(0, 20).reduce((a, b) => a + b, 0) * 100) / 100;

        claims.push(
          this.recordClaim({
            subjectId: input.subjectId,
            metric: "top10_holder_pct",
            valueNum: top10HolderPct,
            unit: "PCT",
            evidenceId: input.holdersEvidence.evidenceId,
            jsonPath: pick.jsonPath,
            sourceLabel: input.sourceLabel,
          }),
          this.recordClaim({
            subjectId: input.subjectId,
            metric: "top20_holder_pct",
            valueNum: top20HolderPct,
            unit: "PCT",
            evidenceId: input.holdersEvidence.evidenceId,
            jsonPath: pick.jsonPath,
            sourceLabel: input.sourceLabel,
          }),
        );
      }
    }

    if (input.infoEvidence) {
      const gtPick = pickExistingJsonPath(input.infoEvidence.parsed, [
        "$.data.attributes.gt_score",
        "$.attributes.gt_score",
        "$.gt_score",
      ]);
      gtScore = toFiniteNumber(gtPick.value);
      if (gtScore !== null) {
        gtScore = Math.round(gtScore * 100) / 100;
        claims.push(
          this.recordClaim({
            subjectId: input.subjectId,
            metric: "gt_score",
            valueNum: gtScore,
            unit: "COUNT",
            evidenceId: input.infoEvidence.evidenceId,
            jsonPath: gtPick.jsonPath,
            sourceLabel: input.sourceLabel,
          }),
        );
      }
    }

    if (input.rpcEvidence) {
      const mintPick = pickExistingJsonPath(input.rpcEvidence.parsed, [
        "$.value.data.parsed.info.mintAuthority",
        "$.data.parsed.info.mintAuthority",
        "$.mintAuthority",
      ]);
      if (mintPick.value !== undefined) {
        mintAuthorityActive =
          mintPick.value !== null && String(mintPick.value).length > 0;
        claims.push(
          this.recordClaim({
            subjectId: input.subjectId,
            metric: "mint_authority_active",
            valueNum: mintAuthorityActive ? 1 : 0,
            valueText: String(mintAuthorityActive),
            unit: "BOOL",
            evidenceId: input.rpcEvidence.evidenceId,
            jsonPath: mintPick.jsonPath,
            sourceLabel: input.rpcSourceLabel ?? input.sourceLabel,
          }),
        );
      }

      const freezePick = pickExistingJsonPath(input.rpcEvidence.parsed, [
        "$.value.data.parsed.info.freezeAuthority",
        "$.data.parsed.info.freezeAuthority",
        "$.freezeAuthority",
      ]);
      if (freezePick.value !== undefined) {
        freezeAuthorityActive =
          freezePick.value !== null && String(freezePick.value).length > 0;
        claims.push(
          this.recordClaim({
            subjectId: input.subjectId,
            metric: "freeze_authority_active",
            valueNum: freezeAuthorityActive ? 1 : 0,
            valueText: String(freezeAuthorityActive),
            unit: "BOOL",
            evidenceId: input.rpcEvidence.evidenceId,
            jsonPath: freezePick.jsonPath,
            sourceLabel: input.rpcSourceLabel ?? input.sourceLabel,
          }),
        );
      }
    }

    return {
      claims,
      top10HolderPct,
      top20HolderPct,
      gtScore,
      mintAuthorityActive,
      freezeAuthorityActive,
    };
  }
}
