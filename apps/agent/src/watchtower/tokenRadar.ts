import { PublicKey } from "@solana/web3.js";
import type { AegisDatabase } from "../ledger/db.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import type { CoinGeckoRestClient } from "../coingecko/restClient.js";
import {
  toFiniteNumber,
  type FactExtractor,
  type VerifiedClaim,
} from "../ledger/factExtractor.js";
import {
  createProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "../ledger/merkleProof.js";
import type { SolanaRpcService } from "../firewall/solanaRpc.js";
import { VERIFIED_REGULATED_STABLECOIN_MINTS } from "../firewall/swapVerifier.js";
import type { LpRugDetector } from "./lpRugDetector.js";

/**
 * UNVERIFIED means Aegis could not gather enough live data to grade the token.
 * It is never reported as LOW: a safety check that cannot see must not say "safe".
 */
export type RiskGrade = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "UNVERIFIED";

export class InvalidMintAddressError extends Error {
  constructor(mintAddress: string) {
    super(
      `Invalid Solana mint address: "${mintAddress}" is not a base58-encoded 32-byte public key.`,
    );
    this.name = "InvalidMintAddressError";
  }
}

export function assertValidSolanaAddress(address: string): void {
  try {
    const key = new PublicKey(address);
    if (key.toBase58() !== address) throw new Error("non-canonical");
  } catch {
    throw new InvalidMintAddressError(address);
  }
}

export interface TokenRadarReport {
  mintAddress: string;
  priceUsd: number | null;
  riskScore: number;
  riskGrade: RiskGrade;
  flags: string[];
  topPoolAddress: string | null;
  poolReserveUsd: number | null;
  top10HolderPct: number | null;
  gtScore: number | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
  proofBundle: AegisProofBundle;
  attribution: string;
}

export class TokenRadar {
  constructor(private readonly deps: {
    db: AegisDatabase;
    factExtractor: FactExtractor;
    signer: AegisSigner;
    restClient: CoinGeckoRestClient;
    solanaRpc: SolanaRpcService;
    lpRugDetector: LpRugDetector;
  }) {}

  async inspectToken(input: {
    mintAddress: string;
    poolAddress?: string;
  }): Promise<TokenRadarReport> {
    assertValidSolanaAddress(input.mintAddress);
    if (input.poolAddress) assertValidSolanaAddress(input.poolAddress);
    const subjectId = `tok_${input.mintAddress.slice(0, 12)}`;
    const provenance: ProvenanceStep[] = [];
    const claims: VerifiedClaim[] = [];
    const evidenceIds: string[] = [];
    const flags: string[] = [];

    let priceUsd: number | null = null;
    try {
      const priceRes = await this.deps.restClient.getSolanaTokenPrices(
        [input.mintAddress],
        provenance,
      );
      evidenceIds.push(priceRes.evidence.evidenceId);
      const map = (
        priceRes.data.data as
          | { attributes?: { token_prices?: Record<string, string | number> } }
          | undefined
      )?.attributes?.token_prices;
      priceUsd = toFiniteNumber(map?.[input.mintAddress]);
      if (priceUsd !== null) {
        claims.push(
          this.deps.factExtractor.recordClaim({
            subjectId,
            metric: "token_price_usd",
            valueNum: priceUsd,
            unit: "PRICE_USD",
            evidenceId: priceRes.evidence.evidenceId,
            jsonPath: `$.data.attributes.token_prices['${input.mintAddress}']`,
            sourceLabel: "LIVE_COINGECKO",
          }),
        );
      }
    } catch (err) {
      provenance.push({
        step: "Token price fallback",
        source: "REST",
        endpoint: `/onchain/simple/networks/solana/token_price/${input.mintAddress}`,
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    let infoEvidenceId: string | undefined;
    let infoParsed: unknown;
    try {
      const infoRes = await this.deps.restClient.getTokenInfo(
        input.mintAddress,
        provenance,
      );
      infoEvidenceId = infoRes.evidence.evidenceId;
      infoParsed = infoRes.evidence.parsed;
      evidenceIds.push(infoEvidenceId);
    } catch {
      // optional
    }

    let holdersEvidenceId: string | undefined;
    let holdersParsed: unknown;
    try {
      const holdersRes = await this.deps.restClient.getTokenTopHolders(
        input.mintAddress,
        20,
        provenance,
      );
      holdersEvidenceId = holdersRes.evidence.evidenceId;
      holdersParsed = holdersRes.evidence.parsed;
      evidenceIds.push(holdersEvidenceId);
    } catch {
      // optional
    }

    let holderDecay7dPct: number | null = null;
    try {
      const chartRes = await this.deps.restClient.getTokenHoldersChart(
        input.mintAddress,
        "7",
        provenance,
      );
      evidenceIds.push(chartRes.evidence.evidenceId);
      const attrs = (
        chartRes.data.data as
          | {
              attributes?: {
                token_holders_list?: Array<[string, number]>;
                holders_list?: Array<{ count?: number }>;
              };
            }
          | undefined
      )?.attributes;

      const tupleList = attrs?.token_holders_list;
      if (Array.isArray(tupleList) && tupleList.length > 0) {
        const first = toFiniteNumber(tupleList[0]?.[1]);
        const last = toFiniteNumber(tupleList[tupleList.length - 1]?.[1]);
        if (last !== null) {
          claims.push(
            this.deps.factExtractor.recordClaim({
              subjectId,
              metric: "holder_count_latest",
              valueNum: last,
              unit: "COUNT",
              evidenceId: chartRes.evidence.evidenceId,
              jsonPath: "$.data.attributes.token_holders_list",
              sourceLabel: "LIVE_COINGECKO",
            }),
          );
        }
        if (
          tupleList.length >= 2 &&
          first &&
          last !== null &&
          first > 0 &&
          last < first
        ) {
          holderDecay7dPct = ((first - last) / first) * 100;
        }
      } else {
        const objList = attrs?.holders_list;
        if (Array.isArray(objList) && objList.length >= 2) {
          const first = toFiniteNumber(objList[0]?.count);
          const last = toFiniteNumber(objList[objList.length - 1]?.count);
          if (first && last !== null && first > 0 && last < first) {
            holderDecay7dPct = ((first - last) / first) * 100;
          }
        }
      }
    } catch {
      // optional
    }

    let rpcEvidence;
    try {
      const rpcRes = await this.deps.solanaRpc.inspectMintAuthorities(
        input.mintAddress,
        provenance,
      );
      rpcEvidence = rpcRes.evidence;
      evidenceIds.push(rpcEvidence.evidenceId);
    } catch (err) {
      provenance.push({
        step: "Solana RPC mint authorities fallback",
        source: "RPC",
        endpoint: "solana-rpc://getParsedAccountInfo",
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    const secFacts = this.deps.factExtractor.extractHolderAndSecurityFacts({
      holdersEvidence: holdersEvidenceId
        ? {
            evidenceId: holdersEvidenceId,
            sourceType: "REST",
            endpoint: "/top_holders",
            paramsJson: "{}",
            fetchedAtUtc: new Date().toISOString(),
            sha256Hash: "",
            rawJson: "",
            parsed: holdersParsed,
          }
        : undefined,
      infoEvidence: infoEvidenceId
        ? {
            evidenceId: infoEvidenceId,
            sourceType: "REST",
            endpoint: "/info",
            paramsJson: "{}",
            fetchedAtUtc: new Date().toISOString(),
            sha256Hash: "",
            rawJson: "",
            parsed: infoParsed,
          }
        : undefined,
      rpcEvidence,
      subjectId,
      sourceLabel: "LIVE_COINGECKO",
      rpcSourceLabel: "LIVE_SOLANA_RPC",
    });
    claims.push(...secFacts.claims);

    let topPoolAddress = input.poolAddress ?? null;
    let poolReserveUsd: number | null = null;
    let lpDrainAlert = false;

    if (topPoolAddress) {
      try {
        const lpRes = await this.deps.lpRugDetector.inspectPoolLiquidity({
          poolAddress: topPoolAddress,
          subjectId,
          trace: provenance,
        });
        evidenceIds.push(...lpRes.evidenceIds);
        claims.push(...lpRes.claims);
        poolReserveUsd = lpRes.poolReserveUsd;
        lpDrainAlert = lpRes.alertTriggered;
      } catch {
        // optional
      }
    }

    let riskScore = 0;
    const isRegulatedStablecoin = VERIFIED_REGULATED_STABLECOIN_MINTS.has(
      input.mintAddress,
    );
    if (secFacts.mintAuthorityActive) {
      if (isRegulatedStablecoin) {
        flags.push("REGULATED_STABLECOIN_MINT_AUTHORITY");
      } else {
        riskScore += 35;
        flags.push("ACTIVE_MINT_AUTHORITY");
      }
    }
    if (secFacts.freezeAuthorityActive) {
      if (isRegulatedStablecoin) {
        flags.push("REGULATED_STABLECOIN_FREEZE_AUTHORITY");
      } else {
        riskScore += 25;
        flags.push("ACTIVE_FREEZE_AUTHORITY");
      }
    }
    if (secFacts.top10HolderPct !== null && secFacts.top10HolderPct > 65) {
      riskScore += 20;
      flags.push("WHALE_CONCENTRATION_GT_65_PCT");
    } else if (
      secFacts.top10HolderPct !== null &&
      secFacts.top10HolderPct > 45
    ) {
      riskScore += 10;
      flags.push("ELEVATED_TOP10_CONCENTRATION");
    }
    if (poolReserveUsd !== null && poolReserveUsd < 25_000) {
      riskScore += 20;
      flags.push("THIN_POOL_LT_25K");
    } else if (poolReserveUsd !== null && poolReserveUsd < 100_000) {
      riskScore += 10;
    }
    if (lpDrainAlert) {
      riskScore += 30;
      flags.push("ACTIVE_LP_DRAIN");
    }
    if (secFacts.gtScore !== null && secFacts.gtScore < 40) {
      riskScore += 15;
      flags.push("LOW_GT_SCORE");
    }
    if (holderDecay7dPct !== null && holderDecay7dPct > 20) {
      riskScore += 10;
      flags.push("HOLDER_DECAY_GT_20_PCT");
    }

    riskScore = Math.min(100, Math.max(0, riskScore));

    // Fail closed: without the SPL authority check or any CoinGecko data we
    // cannot tell a safe token from a honeypot, so never report LOW.
    const authoritiesUnknown =
      secFacts.mintAuthorityActive === null ||
      secFacts.freezeAuthorityActive === null;
    const noCoinGeckoData =
      priceUsd === null &&
      secFacts.top10HolderPct === null &&
      secFacts.gtScore === null;
    if (authoritiesUnknown) flags.push("MINT_AUTHORITY_CHECK_UNAVAILABLE");
    if (noCoinGeckoData) flags.push("NO_COINGECKO_MARKET_DATA");
    const unverified = authoritiesUnknown || noCoinGeckoData;

    const riskGrade: RiskGrade = unverified && riskScore < 45
      ? "UNVERIFIED"
      : riskScore >= 70
        ? "CRITICAL"
        : riskScore >= 45
          ? "HIGH"
          : riskScore >= 20
            ? "MEDIUM"
            : "LOW";

    const proofBundle = createProofBundle({
      db: this.deps.db,
      signer: this.deps.signer,
      subjectType: "TOKEN_RADAR",
      subjectId,
      evidenceIds,
      claims,
      outputPayload: {
        mintAddress: input.mintAddress,
        riskScore,
        riskGrade,
        flags,
        attribution: "Onchain intelligence & market data powered by CoinGecko",
      },
    });

    return {
      mintAddress: input.mintAddress,
      priceUsd,
      riskScore,
      riskGrade,
      flags,
      topPoolAddress,
      poolReserveUsd,
      top10HolderPct: secFacts.top10HolderPct,
      gtScore: secFacts.gtScore,
      mintAuthorityActive: secFacts.mintAuthorityActive,
      freezeAuthorityActive: secFacts.freezeAuthorityActive,
      claims,
      provenance,
      proofBundle,
      attribution: "Onchain intelligence & market data powered by CoinGecko",
    };
  }
}
