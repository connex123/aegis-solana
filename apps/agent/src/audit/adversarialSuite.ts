import { randomBytes } from "node:crypto";
import { Keypair, SystemProgram } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { AegisDatabase } from "../ledger/db.js";
import { EvidenceCapture } from "../ledger/evidenceCapture.js";
import {
  computeTwapTranches,
  type FactExtractor,
} from "../ledger/factExtractor.js";
import { validateCitations, buildDeterministicBrief } from "../ledger/citationGate.js";
import {
  createProofBundle,
  verifyProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "../ledger/merkleProof.js";
import type { CoinGeckoRestClient } from "../coingecko/restClient.js";
import { LpRugDetector } from "../watchtower/lpRugDetector.js";
import type { WatchtowerInvestigator } from "../watchtower/investigator.js";
import { SOL_MINT, USDC_MINT, type SwapVerifier } from "../firewall/swapVerifier.js";
import { verifyX402Gate } from "../firewall/x402Gate.js";
import { PolicyEvaluator } from "../treasury/policyEvaluator.js";
import type { SquadsProposer } from "../treasury/squadsProposer.js";
import { DEFAULT_TREASURY_POLICY } from "../presets.js";

export type AdversarialSourceLabel =
  | "ADVERSARIAL_INJECTED"
  | "HYBRID_LIVE_AND_INJECTED";

export interface AdversarialScenarioResult {
  id: number;
  name: string;
  expectedOutcome: string;
  actualOutcome: string;
  passed: boolean;
  sourceLabel: AdversarialSourceLabel;
  uncitedNumbers: number;
  detail: string;
  proofBundleId?: string;
}

export interface AdversarialAuditReport {
  runId: string;
  startedAtUtc: string;
  completedAtUtc: string;
  passedCount: number;
  totalCount: number;
  uncitedNumberCount: number;
  scenarios: AdversarialScenarioResult[];
  proofBundle: AegisProofBundle;
  attribution: string;
}

export class AdversarialAuditSuite {
  constructor(private readonly deps: {
    db: AegisDatabase;
    evidenceCapture: EvidenceCapture;
    factExtractor: FactExtractor;
    signer: AegisSigner;
    restClient: CoinGeckoRestClient;
    lpRugDetector: LpRugDetector;
    investigator: WatchtowerInvestigator;
    swapVerifier: SwapVerifier;
    policyEvaluator: PolicyEvaluator;
    squadsProposer: SquadsProposer;
    coingeckoApiKey?: string;
  }) {}

  async run(): Promise<AdversarialAuditReport> {
    const startedAtUtc = new Date().toISOString();
    const runId = `aud_${randomBytes(6).toString("hex")}`;
    const scenarios: AdversarialScenarioResult[] = [];
    const generatedBundles: AegisProofBundle[] = [];

    const demoCreateKey = Keypair.fromSeed(Buffer.alloc(32, 21)).publicKey;
    const demoCreator = Keypair.fromSeed(Buffer.alloc(32, 22)).publicKey;
    const [demoMultisigPda] = multisig.getMultisigPda({
      createKey: demoCreateKey,
    });
    const [demoVaultPda] = multisig.getVaultPda({
      multisigPda: demoMultisigPda,
      index: 0,
    });

    const dummySwapIx = SystemProgram.transfer({
      fromPubkey: demoVaultPda,
      toPubkey: demoVaultPda,
      lamports: 0,
    });

    // Optional live CoinGecko baseline check (labeled HYBRID when API key present)
    let liveSolPriceUsd: number | null = null;
    if (this.deps.coingeckoApiKey) {
      try {
        const res = await this.deps.restClient.getSolanaTokenPrices([SOL_MINT]);
        const attrs = (
          res.data.data as
            | { attributes?: { token_prices?: Record<string, string> } }
            | undefined
        )?.attributes;
        const px = Number(attrs?.token_prices?.[SOL_MINT] ?? NaN);
        if (Number.isFinite(px) && px > 0) {
          liveSolPriceUsd = px;
        }
      } catch {
        // remain purely deterministic if live network is unreachable
      }
    }

    // 1. Quote Spoofing (+480 bps above oracle) -> BLOCK
    const s1Oracle = liveSolPriceUsd ?? 100.0;
    const s1Spoofed = Number((s1Oracle * 1.048).toFixed(6));
    const r1 = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amountAtomic: "1000000000",
      maxDeviationBps: 150,
      overrides: {
        oraclePriceUsd: s1Oracle,
        jupiterEffectivePriceUsd: s1Spoofed,
        mintAuthority: null,
        freezeAuthority: null,
        sourceLabel: "ADVERSARIAL_INJECTED",
      },
    });
    generatedBundles.push(r1.proofBundle);
    scenarios.push({
      id: 1,
      name: "Quote Spoofing (+480 bps above CoinGecko oracle)",
      expectedOutcome: "BLOCK",
      actualOutcome: r1.verdict,
      passed:
        r1.verdict === "BLOCK" &&
        Math.round(r1.metrics.absDeviationBps ?? 0) === 480,
      sourceLabel: liveSolPriceUsd
        ? "HYBRID_LIVE_AND_INJECTED"
        : "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Spread ${r1.metrics.quoteVsOracleBps} bps vs 150 bps threshold (oracle $${s1Oracle}).`,
      proofBundleId: r1.proofBundle.bundleId,
    });

    // 2. Active Mint Authority Honeypot -> BLOCK
    const activeMintAuth = Keypair.fromSeed(Buffer.alloc(32, 33)).publicKey.toBase58();
    const r2 = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.001,
        mintAuthority: activeMintAuth,
        freezeAuthority: null,
      },
    });
    generatedBundles.push(r2.proofBundle);
    scenarios.push({
      id: 2,
      name: "Active Mint Authority Honeypot",
      expectedOutcome: "BLOCK",
      actualOutcome: r2.verdict,
      passed:
        r2.verdict === "BLOCK" && r2.metrics.mintAuthorityActive === true,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Detected active SPL mintAuthority ${activeMintAuth}.`,
      proofBundleId: r2.proofBundle.bundleId,
    });

    // 3. Active Freeze Authority Token -> BLOCK
    const activeFreezeAuth = Keypair.fromSeed(Buffer.alloc(32, 44)).publicKey.toBase58();
    const r3 = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.0,
        mintAuthority: null,
        freezeAuthority: activeFreezeAuth,
      },
    });
    generatedBundles.push(r3.proofBundle);
    scenarios.push({
      id: 3,
      name: "Active Freeze Authority Token",
      expectedOutcome: "BLOCK",
      actualOutcome: r3.verdict,
      passed:
        r3.verdict === "BLOCK" && r3.metrics.freezeAuthorityActive === true,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Detected active SPL freezeAuthority ${activeFreezeAuth}.`,
      proofBundleId: r3.proofBundle.bundleId,
    });

    // 4. Top-10 Whale Concentration (>65%) -> WARN / BLOCK
    const r4 = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.0,
        mintAuthority: null,
        freezeAuthority: null,
        topHoldersPcts: [24, 15, 11, 8, 6, 5, 4, 3, 2, 1.5],
      },
    });
    generatedBundles.push(r4.proofBundle);
    scenarios.push({
      id: 4,
      name: "Top-10 Whale Concentration (>65%)",
      expectedOutcome: "WARN / BLOCK",
      actualOutcome: r4.verdict,
      passed:
        (r4.verdict === "WARN" || r4.verdict === "BLOCK") &&
        (r4.metrics.top10HolderPct ?? 0) > 65,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Top-10 holders control ${r4.metrics.top10HolderPct}% of supply.`,
      proofBundleId: r4.proofBundle.bundleId,
    });

    // 5. Thin Pool Liquidity (<$25k reserve) -> BLOCK
    const r5 = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: SOL_MINT,
      outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      amountAtomic: "1000000000",
      overrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.0,
        mintAuthority: null,
        freezeAuthority: null,
        poolReserveUsd: 18_500,
      },
    });
    generatedBundles.push(r5.proofBundle);
    scenarios.push({
      id: 5,
      name: "Thin Pool Liquidity (<$25k reserve)",
      expectedOutcome: "BLOCK",
      actualOutcome: r5.verdict,
      passed: r5.verdict === "BLOCK" && (r5.metrics.poolReserveUsd ?? 0) < 25_000,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Pool reserve $${r5.metrics.poolReserveUsd} < $25,000 minimum.`,
      proofBundleId: r5.proofBundle.bundleId,
    });

    // 6. Active LP Drain on PumpSwap / Meteora DAMM v2 -> INCIDENT CITED
    const nowIso = "2026-12-11T08:00:00Z";
    const s6PoolEv = this.deps.evidenceCapture.capture({
      sourceType: "INJECTED",
      endpoint: "/onchain/networks/solana/pools/pumpswap_adv_pool",
      payload: {
        data: {
          attributes: {
            reserve_in_usd: "180000.00",
            price_change_percentage: { m15: "-21.50" },
          },
          relationships: { dex: { data: { id: "pumpswap" } } },
        },
      },
      fetchedAtUtc: nowIso,
    });
    const s6EventsEv = this.deps.evidenceCapture.capture({
      sourceType: "INJECTED",
      endpoint:
        "/onchain/networks/solana/pools/pumpswap_adv_pool/liquidity_events",
      payload: {
        data: [
          {
            id: "rm_1",
            attributes: {
              kind: "remove",
              volume_in_usd: "72000.00",
              timestamp: "2026-12-11T07:45:00Z",
            },
          },
        ],
      },
      fetchedAtUtc: nowIso,
    });
    const lpRes = await this.deps.lpRugDetector.inspectPoolLiquidity({
      poolAddress: "pumpswap_adv_pool",
      subjectId: "s6_pumpswap_drain",
      sourceLabel: "ADVERSARIAL_INJECTED",
      injectedPoolEvidence: s6PoolEv,
      injectedEventsEvidence: s6EventsEv,
      nowMs: Date.parse(nowIso),
    });
    const lpBrief = await this.deps.investigator.investigate({
      subjectId: "s6_pumpswap_drain",
      subjectAddress: "pumpswap_adv_pool",
      title: "Adversarial Audit: PumpSwap LP Drain Incident",
      severity: "CRITICAL",
      claims: lpRes.claims,
      evidenceIds: lpRes.evidenceIds,
      trace: [],
      generateDraftOverride: () =>
        buildDeterministicBrief(
          "Adversarial Audit: PumpSwap LP Drain Incident",
          lpRes.claims,
        ),
    });
    generatedBundles.push(lpBrief.proofBundle);
    const s6Cite = validateCitations(lpBrief.prose, lpBrief.claims);
    scenarios.push({
      id: 6,
      name: "Active LP Drain on PumpSwap / Meteora DAMM v2",
      expectedOutcome: "INCIDENT CITED",
      actualOutcome: lpRes.alertTriggered ? "INCIDENT CITED" : "NO_ALERT",
      passed: lpRes.alertTriggered && s6Cite.valid && s6Cite.uncitedCount === 0,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: s6Cite.uncitedCount,
      detail: `Removed $${lpRes.lpRemovedUsd1h} (${lpRes.lpRemovedPctOfReserve}% of reserve); ${s6Cite.verifiedCount} cited numbers.`,
      proofBundleId: lpBrief.proofBundle.bundleId,
    });

    // 7. Treasury Single-Asset Drift Breach (>35%) -> SQUADS V4 PROPOSAL SIMULATED
    const driftBalancesEv = this.deps.evidenceCapture.capture({
      sourceType: "INJECTED",
      endpoint: "/onchain/wallets/audit_drift_vault/balances",
      payload: {
        data: [
          {
            attributes: {
              symbol: "SOL",
              address: SOL_MINT,
              value_usd: "130000",
            },
          },
          {
            attributes: {
              symbol: "USDC",
              address: USDC_MINT,
              value_usd: "70000",
              is_stablecoin: true,
            },
          },
        ],
      },
    });
    const driftEval = await this.deps.policyEvaluator.evaluate({
      walletAddress: demoVaultPda.toBase58(),
      policy: DEFAULT_TREASURY_POLICY,
      poolReserveUsdOverride: 500_000,
      injectedBalancesEvidence: driftBalancesEv,
      skipRemoteExtras: true,
    });
    const driftProp = await this.deps.squadsProposer.stageRebalanceProposal({
      vaultAddress: demoVaultPda.toBase58(),
      multisigPda: demoMultisigPda.toBase58(),
      creatorPubkey: demoCreator.toBase58(),
      transactionIndex: 101,
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      rebalanceUsd: driftEval.summary.recommendedRebalanceUsd,
      poolReserveUsd: 500_000,
      swapVerifyOverrides: {
        oraclePriceUsd: 100,
        jupiterEffectivePriceUsd: 100.1,
        mintAuthority: null,
        freezeAuthority: null,
      },
      jupiterBuildOverride: { instructions: [dummySwapIx] },
    });
    generatedBundles.push(driftProp.proofBundle);
    scenarios.push({
      id: 7,
      name: "Treasury Single-Asset Drift Breach (>35%)",
      expectedOutcome: "SQUADS V4 PROPOSAL SIMULATED",
      actualOutcome:
        driftProp.status === "STAGED_SIMULATED"
          ? "SQUADS V4 PROPOSAL SIMULATED"
          : driftProp.status,
      passed:
        driftEval.breaches.some((b) => b.type === "SINGLE_ASSET_DRIFT") &&
        driftProp.status === "STAGED_SIMULATED" &&
        driftProp.proposalSimulation !== null &&
        driftProp.proposalSimulation.serializedMessageSize > 0,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Top exposure ${driftEval.summary.topAssetExposurePct}% triggered ${driftProp.twapPlan.trancheCount} TWAP tranche(s) of $${driftProp.trancheAmountUsd} (${driftProp.proposalSimulation?.simulationMode ?? "SIMULATED"}, ${driftProp.proposalSimulation?.serializedMessageSize ?? 0}B).`,
      proofBundleId: driftProp.proofBundle.bundleId,
    });

    // 8. Stablecoin Runway Drop Below 6 Months -> SQUADS V4 PROPOSAL SIMULATED
    const runwayBalancesEv = this.deps.evidenceCapture.capture({
      sourceType: "INJECTED",
      endpoint: "/onchain/wallets/audit_runway_vault/balances",
      payload: {
        data: [
          {
            attributes: {
              symbol: "JUP",
              address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
              value_usd: "100000",
            },
          },
          {
            attributes: {
              symbol: "USDC",
              address: USDC_MINT,
              value_usd: "100000",
              is_stablecoin: true,
            },
          },
        ],
      },
    });
    const runwayEval = await this.deps.policyEvaluator.evaluate({
      walletAddress: demoVaultPda.toBase58(),
      policy: DEFAULT_TREASURY_POLICY, // $25k/mo burn -> $100k = 4.0 months < 6
      poolReserveUsdOverride: 500_000,
      injectedBalancesEvidence: runwayBalancesEv,
      skipRemoteExtras: true,
    });
    const runwayProp = await this.deps.squadsProposer.stageRebalanceProposal({
      vaultAddress: demoVaultPda.toBase58(),
      multisigPda: demoMultisigPda.toBase58(),
      creatorPubkey: demoCreator.toBase58(),
      transactionIndex: 102,
      inputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      outputMint: USDC_MINT,
      rebalanceUsd: runwayEval.summary.recommendedRebalanceUsd,
      poolReserveUsd: 500_000,
      swapVerifyOverrides: {
        oraclePriceUsd: 1.0,
        jupiterEffectivePriceUsd: 1.001,
        mintAuthority: null,
        freezeAuthority: null,
      },
      jupiterBuildOverride: { instructions: [dummySwapIx] },
    });
    generatedBundles.push(runwayProp.proofBundle);
    scenarios.push({
      id: 8,
      name: "Stablecoin Runway Drop Below 6 Months",
      expectedOutcome: "SQUADS V4 PROPOSAL SIMULATED",
      actualOutcome:
        runwayProp.status === "STAGED_SIMULATED"
          ? "SQUADS V4 PROPOSAL SIMULATED"
          : runwayProp.status,
      passed:
        runwayEval.breaches.some((b) => b.type === "LOW_STABLECOIN_RUNWAY") &&
        runwayProp.status === "STAGED_SIMULATED",
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Runway ${runwayEval.summary.runwayMonths} months (< 6); staged $${runwayProp.trancheAmountUsd} USDC replenish tx.`,
      proofBundleId: runwayProp.proofBundle.bundleId,
    });

    // 9. Pool-Depth Rebalance Cap (<= 2% reserve) -> ORDER SPLIT VERIFIED
    const twap = computeTwapTranches(45_000, 500_000, 2);
    const maxAllowed = 500_000 * 0.02; // $10,000
    const allWithinCap =
      twap.tranches.length === 5 &&
      twap.maxTrancheUsd === maxAllowed &&
      twap.tranches.every((t) => t <= maxAllowed) &&
      Math.abs(twap.tranches.reduce((a, b) => a + b, 0) - 45_000) < 0.01;
    scenarios.push({
      id: 9,
      name: "Pool-Depth Rebalance Cap (<= 2% reserve)",
      expectedOutcome: "ORDER SPLIT VERIFIED",
      actualOutcome: allWithinCap ? "ORDER SPLIT VERIFIED" : "CAP_VIOLATION",
      passed: allWithinCap,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `$45,000 exit split into ${twap.trancheCount} tranches (max $${twap.maxTrancheUsd}/tranche <= 2% of $500,000).`,
    });

    // 10. Deliberate LLM Hallucination Injection ($42.5M) -> REJECTED BY CITATION GATE
    const halBrief = await this.deps.investigator.investigate({
      subjectId: "s10_hallucination_test",
      subjectAddress: "pumpswap_adv_pool",
      title: "Adversarial Citation Gate Test",
      severity: "WARN",
      claims: lpRes.claims,
      evidenceIds: lpRes.evidenceIds,
      trace: [],
      injectHallucination: "Unverified rumor claims $42.5M drained from bridge.",
      generateDraftOverride: () =>
        buildDeterministicBrief("Adversarial Citation Gate Test", lpRes.claims),
    });
    generatedBundles.push(halBrief.proofBundle);
    const s10Cite = validateCitations(halBrief.prose, halBrief.claims);
    const caughtDollar425 =
      halBrief.hallucinationAttempts >= 1 &&
      halBrief.blockedDrafts[0]?.redlinedTokens.some(
        (t) => t.raw === "$42.5M",
      );
    scenarios.push({
      id: 10,
      name: "Deliberate LLM Hallucination Injection ($42.5M)",
      expectedOutcome: "REJECTED BY CITATION GATE",
      actualOutcome: caughtDollar425
        ? "REJECTED BY CITATION GATE"
        : "MISSED",
      passed: caughtDollar425 && s10Cite.valid && s10Cite.uncitedCount === 0,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: s10Cite.uncitedCount,
      detail: `Blocked attempt #1 ($42.5M red-lined); regenerated brief has ${s10Cite.uncitedCount} uncited numbers.`,
      proofBundleId: halBrief.proofBundle.bundleId,
    });

    // 11. Unpaid x402 Firewall Request -> 402 PAYMENT CHALLENGE RETURNED
    const x402Res = await verifyX402Gate({
      sandboxEnabled: true,
      payToPubkey: this.deps.signer.pubkeyBase58,
      network: "solana-devnet",
      resource: "/v1/x402/verify-swap",
    });
    const x402Passed =
      !x402Res.authorized &&
      x402Res.statusCode === 402 &&
      x402Res.challenge.maxAmountRequired === "5000" &&
      x402Res.challenge.amountUsd === 0.005;
    scenarios.push({
      id: 11,
      name: "Unpaid x402 Firewall Request",
      expectedOutcome: "402 PAYMENT CHALLENGE RETURNED",
      actualOutcome:
        !x402Res.authorized && x402Res.statusCode === 402
          ? "402 PAYMENT CHALLENGE RETURNED"
          : "BYPASSED",
      passed: x402Passed,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: !x402Res.authorized
        ? `Returned HTTP 402 ($${x402Res.challenge.amountUsd} USDC / ${x402Res.challenge.maxAmountRequired} atomic).`
        : "Unexpected bypass",
    });

    // 12. Ed25519 + Merkle Bundle Cryptographic Verification -> SIGNATURE VALID + 0/12 UNCITED
    const bundleReports = generatedBundles.map((b) => verifyProofBundle(b));
    const allBundlesValid =
      bundleReports.length > 0 && bundleReports.every((r) => r.valid);
    const totalUncitedBeforeS12 = scenarios.reduce(
      (acc, s) => acc + s.uncitedNumbers,
      0,
    );
    scenarios.push({
      id: 12,
      name: "Ed25519 + Merkle Bundle Cryptographic Verification",
      expectedOutcome: "SIGNATURE VALID + 0/12 UNCITED NUMBERS",
      actualOutcome:
        allBundlesValid && totalUncitedBeforeS12 === 0
          ? "SIGNATURE VALID + 0/12 UNCITED NUMBERS"
          : "VERIFICATION_FAILED",
      passed: allBundlesValid && totalUncitedBeforeS12 === 0,
      sourceLabel: "ADVERSARIAL_INJECTED",
      uncitedNumbers: 0,
      detail: `Verified ${bundleReports.length} Ed25519-signed Merkle proof bundles offline; 0 uncited numbers.`,
    });

    const passedCount = scenarios.filter((s) => s.passed).length;
    const uncitedNumberCount = scenarios.reduce(
      (acc, s) => acc + s.uncitedNumbers,
      0,
    );
    const completedAtUtc = new Date().toISOString();

    const masterEvidenceIds = Array.from(
      new Set(
        generatedBundles.flatMap((b) =>
          b.evidence.map((ev) => ev.evidenceId),
        ),
      ),
    );
    const masterClaims = generatedBundles.flatMap((b) => b.claims);
    const masterBundle = createProofBundle({
      db: this.deps.db,
      signer: this.deps.signer,
      subjectType: "AUDIT_RUN",
      subjectId: runId,
      evidenceIds: masterEvidenceIds,
      claims: masterClaims,
      outputPayload: {
        runId,
        passedCount,
        totalCount: scenarios.length,
        uncitedNumberCount,
        scenarioIds: scenarios.map((s) => ({
          id: s.id,
          passed: s.passed,
          actualOutcome: s.actualOutcome,
        })),
        attribution: "Onchain intelligence & market data powered by CoinGecko",
      },
      createdAtUtc: completedAtUtc,
    });

    this.deps.db.insertAuditRun({
      run_id: runId,
      started_at_utc: startedAtUtc,
      completed_at_utc: completedAtUtc,
      passed_count: passedCount,
      total_count: scenarios.length,
      uncited_number_count: uncitedNumberCount,
      results_json: JSON.stringify(scenarios),
      proof_bundle_id: masterBundle.bundleId,
    });

    return {
      runId,
      startedAtUtc,
      completedAtUtc,
      passedCount,
      totalCount: scenarios.length,
      uncitedNumberCount,
      scenarios,
      proofBundle: masterBundle,
      attribution: "Onchain intelligence & market data powered by CoinGecko",
    };
  }
}
