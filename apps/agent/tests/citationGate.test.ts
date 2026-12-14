import { describe, expect, it } from "vitest";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import {
  buildDeterministicBrief,
  runCitationGatedGeneration,
  validateCitations,
} from "../src/ledger/citationGate.js";
import { createAegisSigner } from "../src/ledger/merkleProof.js";
import { CoinGeckoRestClient } from "../src/coingecko/restClient.js";
import { WatchtowerInvestigator } from "../src/watchtower/investigator.js";

function seedClaimsFixture() {
  const db = new AegisDatabase(":memory:");
  const capture = new EvidenceCapture(db);
  const extractor = new FactExtractor(db);

  const poolEv = capture.capture({
    sourceType: "REST",
    endpoint: "/onchain/networks/solana/pools/pool_abc",
    payload: {
      data: {
        id: "solana_pool_abc",
        attributes: {
          reserve_in_usd: "1842310.00",
          price_change_percentage: { m15: "-12.40" },
          volume_usd: { h24: "420000.00" },
        },
        relationships: { dex: { data: { id: "pumpswap" } } },
      },
    },
  });

  const poolClaims = extractor.extractPoolFacts(
    poolEv,
    "pool_abc",
    "LIVE_COINGECKO",
  );

  const bpsEv = capture.capture({
    sourceType: "JUPITER",
    endpoint: "https://api.jup.ag/swap/v2/order",
    payload: { effectivePriceUsd: 1.048 },
  });
  const oracleEv = capture.capture({
    sourceType: "REST",
    endpoint: "/onchain/simple/networks/solana/token_price/mint_abc",
    payload: { priceUsd: 1.0 },
  });

  const swapFacts = extractor.extractSwapDeviationFacts({
    jupiterEffectivePrice: 1.048,
    oraclePriceUsd: 1.0,
    jupiterEvidenceId: bpsEv.evidenceId,
    oracleEvidenceId: oracleEv.evidenceId,
    jupiterJsonPath: "$.effectivePriceUsd",
    oracleJsonPath: "$.priceUsd",
    subjectId: "pool_abc",
    sourceLabel: "LIVE_COINGECKO",
  });

  const allClaims = [...poolClaims, ...swapFacts.claims];
  return {
    db,
    poolEv,
    allClaims,
    reserveClaim: allClaims.find((c) => c.metric === "pool_reserve_usd")!,
    m15Claim: allClaims.find((c) => c.metric === "price_change_15m_pct")!,
    bpsClaim: allClaims.find((c) => c.metric === "quote_vs_oracle_bps")!,
  };
}

describe("Zero-Hallucination Citation Gate", () => {
  it("accepts properly cited numbers alongside structural allowlist tokens", () => {
    const { db, reserveClaim, m15Claim, bpsClaim, allClaims } =
      seedClaimsFixture();

    const prose = [
      `On Squads v4 (24h & 15m telemetry, Top-10 monitor, x402 firewall, SHA-256 + Ed25519 proof) for vault 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU:`,
      `Pool reserve stands at $1.84M [[claim:${reserveClaim.claimId}]] after a -12.40% [[claim:${m15Claim.claimId}]] 15m drawdown.`,
      `Observed quote spread was +480 bps [[claim:${bpsClaim.claimId}]].`,
    ].join(" ");

    const res = validateCitations(prose, allClaims);
    expect(res.valid).toBe(true);
    expect(res.uncitedCount).toBe(0);
    expect(res.verifiedCount).toBe(3);
    expect(res.violations).toHaveLength(0);
    db.close();
  });

  it("rejects deliberate uncited $42.5M hallucination injection", () => {
    const { db, reserveClaim, allClaims } = seedClaimsFixture();
    const prose = `Pool reserve is $1,842,310.00 [[claim:${reserveClaim.claimId}]], while unverified bridge losses hit $42.5M.`;

    const res = validateCitations(prose, allClaims);
    expect(res.valid).toBe(false);
    expect(res.uncitedCount).toBe(1);
    expect(res.violations[0].reason).toBe("MISSING_CITATION");
    expect(res.redlinedTokens[0].raw).toBe("$42.5M");
    db.close();
  });

  it("rejects altered numeric values even when carrying a valid claim tag", () => {
    const { db, reserveClaim, allClaims } = seedClaimsFixture();
    const prose = `Pool reserve is $2.50M [[claim:${reserveClaim.claimId}]].`;

    const res = validateCitations(prose, allClaims);
    expect(res.valid).toBe(false);
    expect(res.violations[0].reason).toBe("VALUE_MISMATCH");
    db.close();
  });

  it("rejects unit mismatches (USD cited as % and PCT cited as $)", () => {
    const { db, reserveClaim, m15Claim, allClaims } = seedClaimsFixture();
    const prose = `Reserve jumped 1842310% [[claim:${reserveClaim.claimId}]] with fee $-12.40 [[claim:${m15Claim.claimId}]].`;

    const res = validateCitations(prose, allClaims);
    expect(res.valid).toBe(false);
    expect(res.violations).toHaveLength(2);
    expect(res.violations[0].reason).toBe("UNIT_MISMATCH");
    expect(res.violations[1].reason).toBe("UNIT_MISMATCH");
    db.close();
  });

  it("logs hallucination_events and falls back to deterministic template after max retries", async () => {
    const { db, allClaims } = seedClaimsFixture();

    const result = await runCitationGatedGeneration({
      subjectId: "pool_abc",
      title: "Incident Brief: Liquidity Shock",
      claims: allClaims,
      db,
      maxRetries: 2,
      generateDraft: () => "Rogue output: $42.5M drained across 99 wallets.",
    });

    expect(result.usedFallback).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.blockedDrafts).toHaveLength(3);
    expect(result.validation.valid).toBe(true);
    expect(result.validation.uncitedCount).toBe(0);

    const rows = db.listHallucinationEvents("pool_abc");
    expect(rows).toHaveLength(3);
    db.close();
  });

  it("rejects empty or zero-citation LLM drafts and falls back cleanly to cited brief", async () => {
    const { db, allClaims } = seedClaimsFixture();

    const result = await runCitationGatedGeneration({
      subjectId: "pool_empty",
      title: "Incident Brief: Empty Draft Guard",
      claims: allClaims,
      db,
      maxRetries: 2,
      generateDraft: () => "",
    });

    expect(result.usedFallback).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.blockedDrafts).toHaveLength(3);
    expect(result.finalProse.trim().length).toBeGreaterThan(20);
    expect(result.validation.valid).toBe(true);
    expect(result.validation.verifiedCount).toBeGreaterThan(0);
    expect(result.validation.uncitedCount).toBe(0);
    db.close();
  });

  it("recovers via WatchtowerInvestigator when hallucination is injected on attempt 1", async () => {
    const { db, poolEv, reserveClaim, allClaims } = seedClaimsFixture();
    const signer = createAegisSigner();
    const investigator = new WatchtowerInvestigator({
      db,
      signer,
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-5-5",
    });

    const output = await investigator.investigate({
      subjectId: "pool_abc",
      subjectAddress: "pool_abc",
      title: "PumpSwap Volatility Alert",
      severity: "WARN",
      claims: allClaims,
      evidenceIds: [poolEv.evidenceId],
      trace: [],
      injectHallucination: "Hallucinated claim: $42.5M disappeared.",
      generateDraftOverride: () =>
        buildDeterministicBrief("PumpSwap Volatility Alert", [reserveClaim]),
    });

    expect(output.hallucinationAttempts).toBe(1);
    expect(output.usedFallback).toBe(false);
    expect(output.blockedDrafts[0].redlinedTokens[0].raw).toBe("$42.5M");
    expect(validateCitations(output.prose, allClaims).uncitedCount).toBe(0);
    expect(output.proofBundle.merkleRoot).toMatch(/^[0-9a-f]{64}$/);
    db.close();
  });

  it("handles top-level array /insights & /news with numbers cleanly via catalysts without poisoning Citation Gate", async () => {
    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const extractor = new FactExtractor(db);
    const signer = createAegisSigner();

    const poolEv = capture.capture({
      sourceType: "REST",
      endpoint: "/onchain/networks/solana/pools/pool_cat",
      payload: {
        data: { attributes: { reserve_in_usd: "500000.00" } },
      },
    });
    const claims = extractor.extractPoolFacts(
      poolEv,
      "pool_cat",
      "LIVE_COINGECKO",
    );

    const restClient = new CoinGeckoRestClient({
      apiKey: "cg_test",
      evidenceCapture: capture,
      fetchFn: async (url) => {
        if (String(url).includes("/insights")) {
          return new Response(
            JSON.stringify([
              {
                title: "Solana ETFs Net $6.7985 million on December 10",
                description:
                  "U.S. spot Solana ETFs recorded $6.7985 million in inflows.",
                posted_at: "2026-12-11T05:55:00Z",
              },
            ]),
            { status: 200 },
          );
        }
        if (String(url).includes("/news")) {
          return new Response(
            JSON.stringify([
              {
                title: "Solana DEX Volume Jumps 45% in Q4",
                source_name: "BlockNews",
                url: "https://example.com/news",
                posted_at: "2026-12-11T06:00:00Z",
              },
            ]),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      },
    });

    const investigator = new WatchtowerInvestigator({
      db,
      signer,
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-5-5",
      restClient,
    });

    const brief = await investigator.investigate({
      subjectId: "pool_cat",
      subjectAddress: "pool_cat",
      title: "Catalyst Isolation Brief",
      severity: "INFO",
      claims,
      evidenceIds: [poolEv.evidenceId],
      trace: [],
      coinId: "solana",
    });

    expect(brief.hallucinationAttempts).toBe(0);
    expect(brief.usedFallback).toBe(false);
    expect(validateCitations(brief.prose, claims).uncitedCount).toBe(0);
    expect(brief.catalysts).toHaveLength(2);
    expect(brief.catalysts[0].source).toBe("INSIGHTS");
    expect(brief.catalysts[0].title).toContain("$6.7985 million");
    expect(brief.catalysts[1].source).toBe("NEWS");
    db.close();
  });
});
