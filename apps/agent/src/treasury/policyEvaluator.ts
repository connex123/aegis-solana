import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import type { CoinGeckoRestClient } from "../coingecko/restClient.js";
import type { EvidenceRecord } from "../ledger/evidenceCapture.js";
import {
  computeTwapTranches,
  type FactExtractor,
  type SourceLabel,
  type TwapPlan,
  type VerifiedClaim,
} from "../ledger/factExtractor.js";
import type { LpRugDetector } from "../watchtower/lpRugDetector.js";

export interface TreasuryPolicy {
  maxSingleAssetPct: number;
  minStablecoinRunwayMonths: number;
  monthlyBurnUsd: number;
  maxPoolDepthPct: number;
  blockOnLpDrain: boolean;
  defaultInputMint: string;
  defaultOutputMint: string;
}

export type PolicyBreachType =
  | "SINGLE_ASSET_DRIFT"
  | "LOW_STABLECOIN_RUNWAY"
  | "ACTIVE_LP_DRAIN";

export interface PolicyEvaluationResult {
  walletAddress: string;
  policy: TreasuryPolicy;
  breaches: Array<{ type: PolicyBreachType; message: string }>;
  healthy: boolean;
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
  poolReserveUsd: number;
  twapPlan: TwapPlan;
  benchmark: {
    coinIdUsed: string;
    totalHoldingsUsd: number | null;
    companyCount: number;
    topHolders: Array<{ name: string; symbol?: string; totalValueUsd?: number }>;
  } | null;
  claims: VerifiedClaim[];
  evidenceIds: string[];
  provenance: ProvenanceStep[];
}

export class PolicyEvaluator {
  constructor(private readonly deps: {
    restClient: CoinGeckoRestClient;
    factExtractor: FactExtractor;
    lpRugDetector: LpRugDetector;
  }) {}

  async evaluate(input: {
    walletAddress: string;
    policy: TreasuryPolicy;
    poolAddress?: string;
    poolReserveUsdOverride?: number;
    injectedBalancesEvidence?: EvidenceRecord<unknown>;
    injectedLpAlert?: boolean;
    skipRemoteExtras?: boolean;
  }): Promise<PolicyEvaluationResult> {
    const subjectId = `pol_${input.walletAddress.slice(0, 12)}`;
    const provenance: ProvenanceStep[] = [];
    const evidenceIds: string[] = [];
    const sourceLabel: SourceLabel = input.injectedBalancesEvidence
      ? "ADVERSARIAL_INJECTED"
      : "LIVE_COINGECKO";

    const balancesEvidence =
      input.injectedBalancesEvidence ??
      (
        await this.deps.restClient.getWalletBalances(
          input.walletAddress,
          provenance,
        )
      ).evidence;
    evidenceIds.push(balancesEvidence.evidenceId);

    const { claims, summary } = this.deps.factExtractor.extractTreasuryFacts({
      balancesEvidence,
      monthlyBurnUsd: input.policy.monthlyBurnUsd,
      maxSingleAssetPct: input.policy.maxSingleAssetPct,
      minRunwayMonths: input.policy.minStablecoinRunwayMonths,
      subjectId,
      sourceLabel,
    });

    if (!input.skipRemoteExtras && !input.injectedBalancesEvidence) {
      try {
        const pnl = await this.deps.restClient.getWalletPnl(
          input.walletAddress,
          provenance,
        );
        evidenceIds.push(pnl.evidence.evidenceId);
      } catch {
        // optional wallet pnl
      }
      try {
        const trades = await this.deps.restClient.getWalletTrades(
          input.walletAddress,
          provenance,
        );
        evidenceIds.push(trades.evidence.evidenceId);
      } catch {
        // optional wallet trades
      }
    }

    let poolReserveUsd = input.poolReserveUsdOverride ?? 500_000;
    let lpAlert = Boolean(input.injectedLpAlert);
    if (input.poolAddress && !input.poolReserveUsdOverride) {
      try {
        const lpRes = await this.deps.lpRugDetector.inspectPoolLiquidity({
          poolAddress: input.poolAddress,
          subjectId,
          trace: provenance,
        });
        evidenceIds.push(...lpRes.evidenceIds);
        claims.push(...lpRes.claims);
        if (lpRes.poolReserveUsd > 0) {
          poolReserveUsd = lpRes.poolReserveUsd;
        }
        lpAlert = lpAlert || lpRes.alertTriggered;
      } catch {
        // keep default reserve floor
      }
    }

    let benchmark: PolicyEvaluationResult["benchmark"] = null;
    if (!input.skipRemoteExtras) {
      try {
        const pub = await this.deps.restClient.getPublicTreasury(
          "solana",
          provenance,
        );
        evidenceIds.push(pub.result.evidence.evidenceId);
        const raw = pub.result.data as {
          total_value_usd?: number;
          companies?: Array<{
            name?: string;
            symbol?: string;
            total_current_value_usd?: number;
          }>;
        };
        const companies = Array.isArray(raw.companies) ? raw.companies : [];
        benchmark = {
          coinIdUsed: pub.coinIdUsed,
          totalHoldingsUsd:
            typeof raw.total_value_usd === "number" ? raw.total_value_usd : null,
          companyCount: companies.length,
          topHolders: companies.slice(0, 5).map((c) => ({
            name: String(c.name ?? "Unknown"),
            symbol: c.symbol,
            totalValueUsd: c.total_current_value_usd,
          })),
        };
      } catch {
        // benchmark optional when offline
      }
    }

    const breaches: PolicyEvaluationResult["breaches"] = [];
    if (summary.topAssetExposurePct > input.policy.maxSingleAssetPct) {
      breaches.push({
        type: "SINGLE_ASSET_DRIFT",
        message: `${summary.topAssetSymbol} concentration ${summary.topAssetExposurePct.toFixed(2)}% exceeds max ${input.policy.maxSingleAssetPct}%.`,
      });
    }
    if (summary.runwayMonths < input.policy.minStablecoinRunwayMonths) {
      breaches.push({
        type: "LOW_STABLECOIN_RUNWAY",
        message: `Stablecoin runway ${summary.runwayMonths.toFixed(2)} months is below minimum ${input.policy.minStablecoinRunwayMonths} months.`,
      });
    }
    if (input.policy.blockOnLpDrain && lpAlert) {
      breaches.push({
        type: "ACTIVE_LP_DRAIN",
        message: "Active LP liquidity withdrawal detected in held pool.",
      });
    }

    const twapPlan = computeTwapTranches(
      summary.recommendedRebalanceUsd,
      poolReserveUsd,
      input.policy.maxPoolDepthPct,
    );

    return {
      walletAddress: input.walletAddress,
      policy: input.policy,
      breaches,
      healthy: breaches.length === 0,
      summary,
      poolReserveUsd,
      twapPlan,
      benchmark,
      claims,
      evidenceIds: Array.from(new Set(evidenceIds)),
      provenance,
    };
  }
}
