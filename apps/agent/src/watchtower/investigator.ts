import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { AegisDatabase } from "../ledger/db.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import type { CoinGeckoMcpClient } from "../coingecko/mcpClient.js";
import type { CoinGeckoRestClient } from "../coingecko/restClient.js";
import {
  buildDeterministicBrief,
  runCitationGatedGeneration,
  type CitationViolation,
  type RedlinedToken,
} from "../ledger/citationGate.js";
import type { VerifiedClaim } from "../ledger/factExtractor.js";
import {
  createProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "../ledger/merkleProof.js";

export interface IncidentInvestigationInput {
  subjectId: string;
  subjectAddress: string;
  title: string;
  severity: "INFO" | "WARN" | "CRITICAL";
  claims: VerifiedClaim[];
  evidenceIds: string[];
  trace: ProvenanceStep[];
  coinId?: string;
  injectHallucination?: string;
  generateDraftOverride?: (
    attemptNumber: number,
    previousViolations: CitationViolation[],
  ) => Promise<string> | string;
}

export interface IncidentCatalyst {
  source: "INSIGHTS" | "NEWS";
  title: string;
  summary?: string;
  url?: string;
  postedAt?: string;
  evidenceId: string;
}

export interface IncidentBriefOutput {
  briefId: string;
  title: string;
  severity: string;
  subjectAddress: string;
  prose: string;
  claims: VerifiedClaim[];
  catalysts: IncidentCatalyst[];
  provenance: ProvenanceStep[];
  hallucinationAttempts: number;
  usedFallback: boolean;
  blockedDrafts: Array<{
    attemptNumber: number;
    rejectedProse: string;
    violations: CitationViolation[];
    redlinedTokens: RedlinedToken[];
  }>;
  proofBundle: AegisProofBundle;
  createdAtUtc: string;
}

export class WatchtowerInvestigator {
  private resolvedModelId: string;
  private anthropicClient: Anthropic | null;
  private readonly isZenMux: boolean;

  constructor(private readonly options: {
    db: AegisDatabase;
    signer: AegisSigner;
    anthropicApiKey: string;
    anthropicModel: string;
    anthropicBaseUrl?: string;
    restClient?: CoinGeckoRestClient;
    mcpClient?: CoinGeckoMcpClient;
  }) {
    this.resolvedModelId = options.anthropicModel;
    const baseURL = options.anthropicBaseUrl?.trim() || undefined;
    this.isZenMux = Boolean(baseURL && baseURL.includes("zenmux.ai"));
    this.anthropicClient = options.anthropicApiKey
      ? new Anthropic({
          apiKey: options.anthropicApiKey,
          ...(baseURL ? { baseURL } : {}),
        })
      : null;
  }

  private formatModelForProvider(modelId: string): string {
    if (this.isZenMux && !modelId.includes("/")) {
      return `anthropic/${modelId}`;
    }
    return modelId;
  }

  private async resolveActiveClaudeModel(): Promise<string> {
    if (!this.options.anthropicApiKey) return this.resolvedModelId;
    try {
      const res = await fetch("https://api.anthropic.com/v1/models", {
        headers: {
          "x-api-key": this.options.anthropicApiKey,
          "anthropic-version": "2023-06-01",
        },
      });
      if (!res.ok) return this.resolvedModelId;
      const json = (await res.json()) as {
        data?: Array<{ id?: string }>;
      };
      const ids = (json.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string");
      const preferred =
        ids.find((id) => id.includes("sonnet")) ??
        ids.find((id) => id.includes("haiku")) ??
        ids[0];
      if (preferred) {
        this.resolvedModelId = preferred;
      }
    } catch {
      // keep existing model id
    }
    return this.resolvedModelId;
  }

  private async callAnthropicDraft(input: {
    title: string;
    subjectAddress: string;
    claims: VerifiedClaim[];
    contextNotes: string[];
    attemptNumber: number;
    previousViolations: CitationViolation[];
    trace: ProvenanceStep[];
  }): Promise<string> {
    if (!this.anthropicClient) {
      return buildDeterministicBrief(
        input.title,
        input.claims,
        input.contextNotes,
      );
    }

    const claimLines = input.claims.map(
      (c) =>
        `- ${c.claimId}: metric=${c.metric}, formatted="${c.formatted}", value=${c.valueNum ?? c.valueText}, unit=${c.unit}, source=${c.sourceLabel}`,
    );

    const violationFeedback =
      input.previousViolations.length > 0
        ? `\n\nPREVIOUS DRAFT WAS REJECTED BY THE CITATION GATE. Fix these exact violations:\n${input.previousViolations
            .map((v) => `- ${v.reason}: ${v.detail}`)
            .join("\n")}`
        : "";

    const prompt = [
      `Write a concise 3-4 sentence Solana treasury/market incident brief titled "${input.title}" for subject ${input.subjectAddress}.`,
      `STRICT CITATION RULES:`,
      `1. You MUST NOT invent, estimate, round differently, or recalculate any number.`,
      `2. EVERY single numeric value (USD amounts, percentages, bps, counts, months) MUST come verbatim from the Verified Claims list below and be followed immediately by [[claim:<claimId>]]. Example: $1,842,310.00 [[claim:clm_abc123]].`,
      `3. Do not include any uncited numbers in narrative text or context notes.`,
      ``,
      `Verified Claims:`,
      ...claimLines,
      ``,
      `Grounded Context Notes (qualitative only — do not invent numbers):`,
      ...(input.contextNotes.length > 0 ? input.contextNotes : ["None"]),
      violationFeedback,
    ].join("\n");

    const invoke = async (modelId: string): Promise<string> => {
      const response = await this.anthropicClient!.messages.create({
        model: this.formatModelForProvider(modelId),
        max_tokens: 450,
        system:
          "You are Aegis v2, an autonomous zero-hallucination Solana risk investigator. Every numeric value must carry an exact [[claim:clm_id]] tag.",
        messages: [{ role: "user", content: prompt }],
      });
      const text = response.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (!text) {
        throw new Error("LLM returned empty text content");
      }
      return text;
    };

    try {
      return await invoke(this.resolvedModelId);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 404 && !this.isZenMux) {
        const nextModel = await this.resolveActiveClaudeModel();
        if (nextModel !== this.resolvedModelId) {
          try {
            return await invoke(nextModel);
          } catch {
            // fall through to deterministic fallback
          }
        }
      }
      const errType =
        (err as { error?: { type?: string } })?.error?.type ??
        (err instanceof Error ? err.name : "error");
      input.trace.push({
        step: "LLM draft fallback",
        source: "CITATION_GATE",
        endpoint: this.isZenMux
          ? "https://zenmux.ai/api/anthropic/v1/messages"
          : "https://api.anthropic.com/v1/messages",
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: `LLM provider returned HTTP ${status ?? "ERR"} (${errType}); fell back cleanly to 100% verified deterministic template`,
      });
      return buildDeterministicBrief(
        input.title,
        input.claims,
        input.contextNotes,
      );
    }
  }

  async investigate(
    input: IncidentInvestigationInput,
  ): Promise<IncidentBriefOutput> {
    const trace = [...input.trace];
    const evidenceIds = [...input.evidenceIds];
    const catalysts: IncidentCatalyst[] = [];
    const contextNotes: string[] = [];

    // Optional live context enrichment (MCP + /insights + /news) when online
    if (this.options.mcpClient) {
      await this.options.mcpClient.discoverSolanaContext(
        input.coinId ?? input.subjectAddress,
        trace,
      );
    }

    if (this.options.restClient) {
      try {
        const insights = await this.options.restClient.getInsights(
          input.coinId,
          trace,
        );
        evidenceIds.push(insights.evidence.evidenceId);
        const rawIns = insights.data as
          | Array<{
              title?: string;
              description?: string;
              posted_at?: string;
            }>
          | {
              data?: Array<{
                title?: string;
                description?: string;
                posted_at?: string;
              }>;
            };
        const list = Array.isArray(rawIns) ? rawIns : rawIns?.data;
        if (Array.isArray(list)) {
          for (const item of list.slice(0, 2)) {
            if (item?.title || item?.description) {
              catalysts.push({
                source: "INSIGHTS",
                title: item.title ?? "CoinGecko Insight",
                summary: item.description,
                postedAt: item.posted_at,
                evidenceId: insights.evidence.evidenceId,
              });
            }
          }
        }
      } catch {
        // optional narrative context should never block incident brief creation
      }

      try {
        const news = await this.options.restClient.getNews(input.coinId, trace);
        evidenceIds.push(news.evidence.evidenceId);
        const rawNews = news.data as
          | Array<{
              title?: string;
              url?: string;
              source_name?: string;
              posted_at?: string;
            }>
          | {
              data?: Array<{
                title?: string;
                url?: string;
                source_name?: string;
                posted_at?: string;
              }>;
            };
        const items = Array.isArray(rawNews) ? rawNews : rawNews?.data;
        if (Array.isArray(items)) {
          for (const item of items.slice(0, 2)) {
            if (item?.title) {
              catalysts.push({
                source: "NEWS",
                title: item.title,
                summary: item.source_name
                  ? `Source: ${item.source_name}`
                  : undefined,
                url: item.url,
                postedAt: item.posted_at,
                evidenceId: news.evidence.evidenceId,
              });
            }
          }
        }
      } catch {
        // optional narrative context should never block incident brief creation
      }
    }

    if (catalysts.length > 0) {
      contextNotes.push(
        "Qualitative market catalysts from CoinGecko /insights and /news are attached alongside this brief.",
      );
    }

    const gateStart = Date.now();
    const gated = await runCitationGatedGeneration({
      subjectId: input.subjectId,
      title: input.title,
      claims: input.claims,
      db: this.options.db,
      maxRetries: 2,
      contextNotes,
      generateDraft: async (attemptNumber, previousViolations) => {
        const baseDraft = input.generateDraftOverride
          ? await input.generateDraftOverride(attemptNumber, previousViolations)
          : await this.callAnthropicDraft({
              title: input.title,
              subjectAddress: input.subjectAddress,
              claims: input.claims,
              contextNotes,
              attemptNumber,
              previousViolations,
              trace,
            });

        if (attemptNumber === 1 && input.injectHallucination) {
          return `${baseDraft}\n${input.injectHallucination}`;
        }
        return baseDraft;
      },
    });

    trace.push({
      step: "Post-LLM AST Citation Gate",
      source: "CITATION_GATE",
      endpoint: "aegis://ledger/citationGate",
      durationMs: Date.now() - gateStart,
      timestampUtc: new Date().toISOString(),
      detail: `${gated.validation.verifiedCount} verified citations, ${gated.validation.uncitedCount} uncited, ${gated.blockedDrafts.length} blocked hallucination attempt(s)`,
    });

    const briefId = `brf_${randomBytes(6).toString("hex")}`;
    const createdAtUtc = new Date().toISOString();

    const signStart = Date.now();
    const proofBundle = createProofBundle({
      db: this.options.db,
      signer: this.options.signer,
      subjectType: "INCIDENT_BRIEF",
      subjectId: briefId,
      evidenceIds,
      claims: input.claims,
      outputPayload: {
        briefId,
        title: input.title,
        severity: input.severity,
        subjectAddress: input.subjectAddress,
        prose: gated.finalProse,
        catalysts,
        hallucinationAttempts: gated.blockedDrafts.length,
        usedFallback: gated.usedFallback,
        attribution: "Onchain intelligence & market data powered by CoinGecko",
      },
      createdAtUtc,
    });

    trace.push({
      step: "Merkle & Ed25519 Proof Bundle",
      source: "ED25519",
      endpoint: `aegis://proof/${proofBundle.bundleId}`,
      durationMs: Date.now() - signStart,
      timestampUtc: createdAtUtc,
      detail: `merkleRoot=${proofBundle.merkleRoot.slice(0, 16)}...`,
    });

    this.options.db.insertIncidentBrief({
      brief_id: briefId,
      title: input.title,
      severity: input.severity,
      subject_address: input.subjectAddress,
      prose: gated.finalProse,
      claims_json: JSON.stringify(input.claims),
      provenance_json: JSON.stringify(trace),
      hallucination_attempts: gated.blockedDrafts.length,
      used_fallback: gated.usedFallback ? 1 : 0,
      proof_bundle_id: proofBundle.bundleId,
      created_at_utc: createdAtUtc,
    });

    return {
      briefId,
      title: input.title,
      severity: input.severity,
      subjectAddress: input.subjectAddress,
      prose: gated.finalProse,
      claims: input.claims,
      catalysts,
      provenance: trace,
      hallucinationAttempts: gated.blockedDrafts.length,
      usedFallback: gated.usedFallback,
      blockedDrafts: gated.blockedDrafts,
      proofBundle,
      createdAtUtc,
    };
  }
}
