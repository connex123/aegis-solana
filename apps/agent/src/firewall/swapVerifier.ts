import type { AegisDatabase } from "../ledger/db.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import type { CoinGeckoRestClient } from "../coingecko/restClient.js";
import type { EvidenceCapture, EvidenceRecord } from "../ledger/evidenceCapture.js";
import {
  toFiniteNumber,
  type FactExtractor,
  type SourceLabel,
  type VerifiedClaim,
} from "../ledger/factExtractor.js";
import {
  computeMerkleRoot,
  createProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "../ledger/merkleProof.js";
import type { LpRugDetector } from "../watchtower/lpRugDetector.js";
import {
  signSwapAttestation,
  type SignedSwapAttestation,
  type SwapVerdict,
} from "./attestation.js";
import type { JupiterClient } from "./jupiterClient.js";
import type { SolanaRpcService } from "./solanaRpc.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const VERIFIED_REGULATED_STABLECOIN_MINTS = new Set([
  USDC_MINT,
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", // Devnet USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC
]);

export interface SwapVerifyOverrides {
  jupiterEffectivePriceUsd?: number;
  oraclePriceUsd?: number;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  topHoldersPcts?: number[];
  gtScore?: number | null;
  holderDecay7dPct?: number | null;
  poolReserveUsd?: number | null;
  lpRemovedUsd1h?: number | null;
  lpDrainAlert?: boolean;
  sourceLabel?: SourceLabel;
}

export interface SwapVerifyRequest {
  inputMint: string;
  outputMint: string;
  amountAtomic: string;
  maxDeviationBps?: number;
  takerPubkey?: string;
  poolAddress?: string;
  overrides?: SwapVerifyOverrides;
}

export interface SwapVerifyResult {
  verdict: SwapVerdict;
  reasons: string[];
  metrics: {
    oraclePriceUsd: number | null;
    jupiterEffectivePriceUsd: number | null;
    quoteVsOracleBps: number | null;
    absDeviationBps: number | null;
    maxDeviationBps: number;
    mintAuthorityActive: boolean | null;
    freezeAuthorityActive: boolean | null;
    top10HolderPct: number | null;
    top20HolderPct: number | null;
    gtScore: number | null;
    holderDecay7dPct: number | null;
    poolReserveUsd: number | null;
    lpRemovedUsd1h: number | null;
    lpDrainAlert: boolean;
  };
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
  attestation: SignedSwapAttestation;
  proofBundle: AegisProofBundle;
  dataLabels: string[];
}

function knownMintDecimals(mint: string): number | null {
  if (mint === SOL_MINT) return 9;
  if (
    mint === USDC_MINT ||
    mint === "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" ||
    mint === "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
  ) {
    return 6;
  }
  return null;
}

export class SwapVerifier {
  constructor(private readonly deps: {
    db: AegisDatabase;
    evidenceCapture: EvidenceCapture;
    factExtractor: FactExtractor;
    signer: AegisSigner;
    restClient: CoinGeckoRestClient;
    jupiterClient: JupiterClient;
    solanaRpc: SolanaRpcService;
    lpRugDetector: LpRugDetector;
  }) {}

  async verifySolanaSwap(req: SwapVerifyRequest): Promise<SwapVerifyResult> {
    const maxDeviationBps = req.maxDeviationBps ?? 150;
    const subjectId = `swap_${req.outputMint.slice(0, 12)}`;
    const provenance: ProvenanceStep[] = [];
    const claims: VerifiedClaim[] = [];
    const evidenceIds: string[] = [];
    const reasons: string[] = [];
    const dataLabels = new Set<string>();
    const ov = req.overrides;
    const overrideLabel: SourceLabel =
      ov?.sourceLabel ?? "ADVERSARIAL_INJECTED";

    // 1. Oracle price vs Jupiter effective execution price
    let oraclePriceUsd: number | null = null;
    let jupiterEffectivePriceUsd: number | null = null;
    let oracleEvidenceId = "";
    let jupiterEvidenceId = "";
    let oracleJsonPath = "$";
    let jupiterJsonPath = "$";
    let priceSourceLabel: SourceLabel = "LIVE_COINGECKO";

    if (
      typeof ov?.oraclePriceUsd === "number" &&
      typeof ov?.jupiterEffectivePriceUsd === "number"
    ) {
      priceSourceLabel = overrideLabel;
      dataLabels.add(overrideLabel);
      const oracleEv = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/oracle-price",
        params: { outputMint: req.outputMint },
        payload: { priceUsd: ov.oraclePriceUsd },
      });
      const jupEv = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/jupiter-order",
        params: {
          inputMint: req.inputMint,
          outputMint: req.outputMint,
          amountAtomic: req.amountAtomic,
        },
        payload: { effectivePriceUsd: ov.jupiterEffectivePriceUsd },
      });
      oraclePriceUsd = ov.oraclePriceUsd;
      jupiterEffectivePriceUsd = ov.jupiterEffectivePriceUsd;
      oracleEvidenceId = oracleEv.evidenceId;
      jupiterEvidenceId = jupEv.evidenceId;
      oracleJsonPath = "$.priceUsd";
      jupiterJsonPath = "$.effectivePriceUsd";
      evidenceIds.push(oracleEvidenceId, jupiterEvidenceId);
      provenance.push({
        step: "Adversarial quote/oracle input",
        source: "INJECTED",
        endpoint: jupEv.endpoint,
        evidenceId: jupEv.evidenceId,
        sha256Hash: jupEv.sha256Hash,
        durationMs: 0,
        timestampUtc: jupEv.fetchedAtUtc,
        detail: `Injected effective=$${jupiterEffectivePriceUsd} vs oracle=$${oraclePriceUsd}`,
      });
    } else {
      try {
        const tokenPrices = await this.deps.restClient.getSolanaTokenPrices(
          [req.inputMint, req.outputMint],
          provenance,
        );
        evidenceIds.push(tokenPrices.evidence.evidenceId);
        dataLabels.add("LIVE_COINGECKO");
        const attrs = (
          tokenPrices.data.data as
            | { attributes?: { token_prices?: Record<string, string | number> } }
            | undefined
        )?.attributes;
        const priceMap = attrs?.token_prices ?? {};
        const inUsd = toFiniteNumber(priceMap[req.inputMint]);
        const outUsd = toFiniteNumber(priceMap[req.outputMint]);
        oraclePriceUsd = outUsd;
        oracleEvidenceId = tokenPrices.evidence.evidenceId;
        oracleJsonPath = `$.data.attributes.token_prices['${req.outputMint}']`;

        const quote = await this.deps.jupiterClient.getOrderQuote(
          {
            inputMint: req.inputMint,
            outputMint: req.outputMint,
            amountAtomic: req.amountAtomic,
            taker: req.takerPubkey,
          },
          provenance,
        );
        evidenceIds.push(quote.evidence.evidenceId);
        dataLabels.add("LIVE_JUPITER");
        jupiterEvidenceId = quote.evidence.evidenceId;
        jupiterJsonPath = "$.outAmount";

        const inAtomic = Number(quote.data.inAmount ?? req.amountAtomic);
        const outAtomic = Number(quote.data.outAmount ?? 0);
        const inDec = knownMintDecimals(req.inputMint) ?? 9;
        const outDec = knownMintDecimals(req.outputMint) ?? 6;
        if (inUsd && inAtomic > 0 && outAtomic > 0) {
          const inQty = inAtomic / 10 ** inDec;
          const outQty = outAtomic / 10 ** outDec;
          jupiterEffectivePriceUsd = Number(
            ((inQty * inUsd) / outQty).toFixed(6),
          );
        }
      } catch (err) {
        provenance.push({
          step: "Live oracle/Jupiter quote lookup",
          source: "JUPITER",
          endpoint: "https://api.jup.ag/swap/v2/order",
          durationMs: 0,
          timestampUtc: new Date().toISOString(),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    let quoteVsOracleBps: number | null = null;
    let absDeviationBps: number | null = null;
    if (
      oraclePriceUsd !== null &&
      jupiterEffectivePriceUsd !== null &&
      oracleEvidenceId &&
      jupiterEvidenceId
    ) {
      const dev = this.deps.factExtractor.extractSwapDeviationFacts({
        jupiterEffectivePrice: jupiterEffectivePriceUsd,
        oraclePriceUsd,
        jupiterEvidenceId,
        oracleEvidenceId,
        jupiterJsonPath,
        oracleJsonPath,
        subjectId,
        sourceLabel: priceSourceLabel,
        jupiterSourceLabel: ov ? priceSourceLabel : "LIVE_JUPITER",
      });
      claims.push(...dev.claims);
      quoteVsOracleBps = dev.quoteVsOracleBps;
      absDeviationBps = dev.absDeviationBps;
    }

    // 2. SPL Mint & Freeze Authorities via Solana RPC
    let rpcEvidence: EvidenceRecord<unknown> | undefined;
    let rpcSourceLabel: SourceLabel = "LIVE_SOLANA_RPC";
    if (
      ov &&
      (ov.mintAuthority !== undefined || ov.freezeAuthority !== undefined)
    ) {
      rpcSourceLabel = overrideLabel;
      dataLabels.add(overrideLabel);
      rpcEvidence = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/spl-mint-authorities",
        params: { mintAddress: req.outputMint },
        payload: {
          value: {
            data: {
              parsed: {
                info: {
                  mintAuthority: ov.mintAuthority ?? null,
                  freezeAuthority: ov.freezeAuthority ?? null,
                },
              },
            },
          },
        },
      });
      evidenceIds.push(rpcEvidence.evidenceId);
      provenance.push({
        step: "Adversarial SPL authority payload",
        source: "INJECTED",
        endpoint: rpcEvidence.endpoint,
        evidenceId: rpcEvidence.evidenceId,
        sha256Hash: rpcEvidence.sha256Hash,
        durationMs: 0,
        timestampUtc: rpcEvidence.fetchedAtUtc,
        detail: `mintAuthority=${ov.mintAuthority ?? "null"}, freezeAuthority=${ov.freezeAuthority ?? "null"}`,
      });
    } else {
      try {
        const rpcRes = await this.deps.solanaRpc.inspectMintAuthorities(
          req.outputMint,
          provenance,
        );
        rpcEvidence = rpcRes.evidence;
        evidenceIds.push(rpcEvidence.evidenceId);
        dataLabels.add("LIVE_SOLANA_RPC");
      } catch (err) {
        provenance.push({
          step: "Solana RPC mint check fallback",
          source: "RPC",
          endpoint: "solana-rpc://getParsedAccountInfo",
          durationMs: 0,
          timestampUtc: new Date().toISOString(),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 3. Holder concentration & GT score
    let holdersEvidence: EvidenceRecord<unknown> | undefined;
    let infoEvidence: EvidenceRecord<unknown> | undefined;

    if (ov?.topHoldersPcts) {
      dataLabels.add(overrideLabel);
      holdersEvidence = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/top-holders",
        params: { tokenAddress: req.outputMint },
        payload: {
          data: {
            attributes: {
              holders: ov.topHoldersPcts.map((pct, idx) => ({
                rank: idx + 1,
                percentage: pct,
              })),
            },
          },
        },
      });
      evidenceIds.push(holdersEvidence.evidenceId);
    } else if (!ov) {
      try {
        const holders = await this.deps.restClient.getTokenTopHolders(
          req.outputMint,
          20,
          provenance,
        );
        holdersEvidence = holders.evidence;
        evidenceIds.push(holdersEvidence.evidenceId);
        dataLabels.add("LIVE_COINGECKO");
      } catch {
        // optional
      }
    }

    if (typeof ov?.gtScore === "number") {
      dataLabels.add(overrideLabel);
      infoEvidence = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/token-info",
        params: { tokenAddress: req.outputMint },
        payload: { data: { attributes: { gt_score: ov.gtScore } } },
      });
      evidenceIds.push(infoEvidence.evidenceId);
    } else if (!ov) {
      try {
        const info = await this.deps.restClient.getTokenInfo(
          req.outputMint,
          provenance,
        );
        infoEvidence = info.evidence;
        evidenceIds.push(infoEvidence.evidenceId);
        dataLabels.add("LIVE_COINGECKO");
      } catch {
        // optional
      }
    }

    const holderAndSec = this.deps.factExtractor.extractHolderAndSecurityFacts({
      holdersEvidence,
      infoEvidence,
      rpcEvidence,
      subjectId,
      sourceLabel: ov ? overrideLabel : "LIVE_COINGECKO",
      rpcSourceLabel: ov ? overrideLabel : rpcSourceLabel,
    });
    claims.push(...holderAndSec.claims);

    // 4. Pool reserve & LP drain check
    let poolReserveUsd: number | null = null;
    let lpRemovedUsd1h: number | null = null;
    let lpDrainAlert = Boolean(ov?.lpDrainAlert);

    if (typeof ov?.poolReserveUsd === "number") {
      dataLabels.add(overrideLabel);
      const poolEv = this.deps.evidenceCapture.capture({
        sourceType: "INJECTED",
        endpoint: "aegis://adversarial/pool-reserve",
        params: { poolAddress: req.poolAddress ?? "adversarial_pool" },
        payload: {
          data: { attributes: { reserve_in_usd: ov.poolReserveUsd } },
        },
      });
      evidenceIds.push(poolEv.evidenceId);
      const poolClaims = this.deps.factExtractor.extractPoolFacts(
        poolEv,
        subjectId,
        overrideLabel,
      );
      claims.push(...poolClaims);
      poolReserveUsd = ov.poolReserveUsd;
      if (typeof ov.lpRemovedUsd1h === "number") {
        lpRemovedUsd1h = ov.lpRemovedUsd1h;
      }
    } else if (req.poolAddress) {
      try {
        const lpRes = await this.deps.lpRugDetector.inspectPoolLiquidity({
          poolAddress: req.poolAddress,
          subjectId,
          trace: provenance,
        });
        evidenceIds.push(...lpRes.evidenceIds);
        claims.push(...lpRes.claims);
        poolReserveUsd = lpRes.poolReserveUsd;
        lpRemovedUsd1h = lpRes.lpRemovedUsd1h;
        lpDrainAlert = lpDrainAlert || lpRes.alertTriggered;
        dataLabels.add("LIVE_COINGECKO");
      } catch {
        // optional
      }
    }

    const holderDecay7dPct = ov?.holderDecay7dPct ?? null;

    // 5. Deterministic Verdict Rules
    let blockTriggered = false;
    let warnTriggered = false;

    if (absDeviationBps !== null && absDeviationBps > maxDeviationBps) {
      blockTriggered = true;
      reasons.push(
        `Quote deviation ${quoteVsOracleBps} bps exceeds max allowed ${maxDeviationBps} bps.`,
      );
    }
    const isRegulatedStablecoin =
      !ov && VERIFIED_REGULATED_STABLECOIN_MINTS.has(req.outputMint);

    if (holderAndSec.mintAuthorityActive === true) {
      if (isRegulatedStablecoin) {
        reasons.push(
          "SPL mintAuthority active (expected for verified regulated stablecoin issuer).",
        );
      } else {
        blockTriggered = true;
        reasons.push(
          "SPL mintAuthority is active (honeypot / supply inflation risk).",
        );
      }
    }
    if (holderAndSec.freezeAuthorityActive === true) {
      if (isRegulatedStablecoin) {
        reasons.push(
          "SPL freezeAuthority active (expected for verified regulated stablecoin issuer).",
        );
      } else {
        blockTriggered = true;
        reasons.push(
          "SPL freezeAuthority is active (taker funds can be frozen).",
        );
      }
    }
    if (poolReserveUsd !== null && poolReserveUsd < 25_000) {
      blockTriggered = true;
      reasons.push(
        `Pool reserve $${poolReserveUsd.toLocaleString("en-US")} is below minimum $25,000 safety floor.`,
      );
    }
    if (lpDrainAlert) {
      blockTriggered = true;
      reasons.push("Active PumpSwap / Meteora LP liquidity removal alert detected.");
    }

    if (
      holderAndSec.top10HolderPct !== null &&
      holderAndSec.top10HolderPct > 65
    ) {
      warnTriggered = true;
      reasons.push(
        `Top-10 holder concentration is ${holderAndSec.top10HolderPct.toFixed(2)}% (> 65% threshold).`,
      );
    }
    if (holderAndSec.gtScore !== null && holderAndSec.gtScore < 40) {
      warnTriggered = true;
      reasons.push(`CoinGecko GT score ${holderAndSec.gtScore} is below 40.`);
    }
    if (holderDecay7dPct !== null && holderDecay7dPct > 20) {
      warnTriggered = true;
      reasons.push(`7d holder decay ${holderDecay7dPct.toFixed(2)}% exceeds 20%.`);
    }
    if (claims.length === 0 && !ov) {
      warnTriggered = true;
      reasons.push(
        "Incomplete live verification: CoinGecko/Jupiter/RPC telemetry was unavailable; refusing blind ALLOW.",
      );
    }

    const verdict: SwapVerdict = blockTriggered
      ? "BLOCK"
      : warnTriggered
        ? "WARN"
        : "ALLOW";

    if (reasons.length === 0) {
      reasons.push(
        "All deterministic oracle, SPL authority, concentration, and liquidity checks passed.",
      );
    }

    const uniqueEvidenceIds = Array.from(new Set(evidenceIds));
    const evHashes = uniqueEvidenceIds
      .map((id) => this.deps.db.getEvidenceById(id)?.sha256_hash)
      .filter((h): h is string => typeof h === "string");
    const evidenceRootSha256 = computeMerkleRoot(evHashes);
    const issuedAtUtc = new Date().toISOString();

    const attestation = signSwapAttestation(this.deps.signer, {
      attestationVersion: "aegis-swap-v1",
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      amountAtomic: req.amountAtomic,
      verdict,
      reasons,
      quoteVsOracleBps,
      maxDeviationBps,
      evidenceRootSha256,
      issuedAtUtc,
    });

    const outputPayload: Record<string, unknown> = {
      verdict,
      reasons,
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      amountAtomic: req.amountAtomic,
      quoteVsOracleBps,
      attestation,
      attribution: "Onchain intelligence & market data powered by CoinGecko",
    };

    const proofBundle = createProofBundle({
      db: this.deps.db,
      signer: this.deps.signer,
      subjectType: "SWAP_VERDICT",
      subjectId,
      evidenceIds: uniqueEvidenceIds,
      claims,
      outputPayload,
      createdAtUtc: issuedAtUtc,
    });

    provenance.push({
      step: "Sign Ed25519 Verdict & Merkle Proof",
      source: "ED25519",
      endpoint: `aegis://proof/${proofBundle.bundleId}`,
      durationMs: 0,
      timestampUtc: issuedAtUtc,
      detail: `verdict=${verdict}, signer=${attestation.signerPubkey}`,
    });

    return {
      verdict,
      reasons,
      metrics: {
        oraclePriceUsd,
        jupiterEffectivePriceUsd,
        quoteVsOracleBps,
        absDeviationBps,
        maxDeviationBps,
        mintAuthorityActive: holderAndSec.mintAuthorityActive,
        freezeAuthorityActive: holderAndSec.freezeAuthorityActive,
        top10HolderPct: holderAndSec.top10HolderPct,
        top20HolderPct: holderAndSec.top20HolderPct,
        gtScore: holderAndSec.gtScore,
        holderDecay7dPct,
        poolReserveUsd,
        lpRemovedUsd1h,
        lpDrainAlert,
      },
      claims,
      provenance,
      attestation,
      proofBundle,
      dataLabels: Array.from(dataLabels.size > 0 ? dataLabels : ["LIVE_COINGECKO"]),
    };
  }
}
