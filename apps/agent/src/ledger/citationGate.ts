import { randomBytes } from "node:crypto";
import type { AegisDatabase } from "./db.js";
import type { ClaimUnit, VerifiedClaim } from "./factExtractor.js";

export type DetectedUnitClass = "USD" | "PCT" | "BPS" | "MONTHS" | "BARE";

export interface NumericSpan {
  raw: string;
  start: number;
  end: number;
  normalizedValue: number;
  usedCompactMultiplier: boolean;
  detectedUnitClass: DetectedUnitClass;
  attachedClaimId: string | null;
}

export type CitationViolationReason =
  | "MISSING_CITATION"
  | "UNKNOWN_CLAIM_ID"
  | "UNIT_MISMATCH"
  | "VALUE_MISMATCH";

export interface CitationViolation {
  raw: string;
  start: number;
  end: number;
  reason: CitationViolationReason;
  attachedClaimId: string | null;
  detail: string;
}

export interface RedlinedToken {
  raw: string;
  start: number;
  end: number;
  reason: CitationViolationReason;
  detail: string;
}

export interface CitationValidationResult {
  valid: boolean;
  verifiedCount: number;
  uncitedCount: number;
  violations: CitationViolation[];
  redlinedTokens: RedlinedToken[];
  spans: NumericSpan[];
}

export interface CitationGateGenerationResult {
  finalProse: string;
  attempts: number;
  usedFallback: boolean;
  blockedDrafts: Array<{
    attemptNumber: number;
    rejectedProse: string;
    violations: CitationViolation[];
    redlinedTokens: RedlinedToken[];
  }>;
  validation: CitationValidationResult;
}

function maskRange(chars: string[], start: number, end: number): void {
  for (let i = start; i < end; i++) {
    chars[i] = " ";
  }
}

function maskMatches(chars: string[], source: string, regex: RegExp): void {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    maskRange(chars, match.index, match.index + match[0].length);
  }
}

function isUnitCompatible(
  detected: DetectedUnitClass,
  claimUnit: ClaimUnit,
): boolean {
  switch (detected) {
    case "USD":
      return claimUnit === "USD" || claimUnit === "PRICE_USD";
    case "PCT":
      return claimUnit === "PCT";
    case "BPS":
      return claimUnit === "BPS";
    case "MONTHS":
      return claimUnit === "MONTHS";
    case "BARE":
      return true;
  }
}

function isValueWithinTolerance(
  parsed: number,
  claimVal: number,
  usedCompactMultiplier: boolean,
): boolean {
  const diff = Math.abs(parsed - claimVal);
  if (diff <= 0.01) {
    return true;
  }
  if (usedCompactMultiplier) {
    const tol = Math.max(0.01, Math.abs(claimVal) * 0.006);
    return diff <= tol;
  }
  return false;
}

export function parseNumericSpans(prose: string): NumericSpan[] {
  const tagLocations: Array<{ claimId: string; start: number; end: number }> =
    [];
  const tagRegex = /\[\[claim:([a-zA-Z0-9_-]+)\]\]/g;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(prose)) !== null) {
    tagLocations.push({
      claimId: tagMatch[1],
      start: tagMatch.index,
      end: tagMatch.index + tagMatch[0].length,
    });
  }

  const chars = prose.split("");

  // Mask claim tags themselves so IDs with digits aren't treated as numeric literals
  for (const tag of tagLocations) {
    maskRange(chars, tag.start, tag.end);
  }

  // Mask URLs
  maskMatches(chars, prose, /https?:\/\/[^\s)\]]+/g);
  // Mask ISO timestamps & YYYY-MM-DD dates
  maskMatches(
    chars,
    prose,
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?\b/g,
  );
  // Mask 0x hex hashes and 16+ char pure hex hashes
  maskMatches(chars, prose, /\b0x[0-9a-fA-F]{4,}\b/g);
  maskMatches(chars, prose, /\b[0-9a-fA-F]{16,}\b/g);
  // Mask Solana base58 pubkeys / signatures (32-88 base58 chars containing at least 1 letter and 1 digit)
  maskMatches(chars, prose, /\b(?=[1-9A-HJ-NP-Za-km-z]{32,88}\b)[1-9A-HJ-NP-Za-km-z]*\d[1-9A-HJ-NP-Za-km-z]*[A-Za-z][1-9A-HJ-NP-Za-km-z]*\b/g);
  maskMatches(chars, prose, /\b(?=[1-9A-HJ-NP-Za-km-z]{32,88}\b)[1-9A-HJ-NP-Za-km-z]*[A-Za-z][1-9A-HJ-NP-Za-km-z]*\d[1-9A-HJ-NP-Za-km-z]*\b/g);

  // Explicit structural allowlist tokens
  const structuralPatterns: RegExp[] = [
    /\bv[1-4]\b/gi,
    /\bx402\b/gi,
    /\bHTTP\s+(?:200|400|402|404|429|500)\b/gi,
    /\b402\s+Payment\s+Required\b/gi,
    /\bG[1-5]\b/g,
    /\bSHA-?256\b/gi,
    /\bEd25519\b/gi,
    /\bTop[-\s](?:10|20)\b/gi,
    /\b(?:15m|5m|1m|1h|4h|12h|24h|7d|14d|30d|30s|60s)\b/g,
    /\bSPL-2022\b/gi,
    /\bToken-2022\b/gi,
    /\b1-click\b/gi,
    /\b24\/7\b/g,
    /\b0\/12\b/g,
    /\b12\/12\b/g,
    /\b12-scenario\b/gi,
    /(?:^|\n)\s*\d+\.(?=\s)/g,
    /(?:^|\n)\s*[-*](?=\s)/g,
  ];
  for (const pat of structuralPatterns) {
    maskMatches(chars, prose, pat);
  }

  const masked = chars.join("");

  // Extract numeric literals with optional directly-bound sign, $, compact multiplier, and unit suffix
  const numRegex =
    /(?<![A-Za-z0-9_])((?:[+-]?\$[+-]?|[+-])?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:K|M|B|(?<=\$[\d.,]+)[kmb])(?![A-Za-z]))?(?:\s*(?:%|bps|months?|mo|tranches?|events?|USDC|SOL|USD))?)(?![A-Za-z0-9_])/g;

  const spans: NumericSpan[] = [];
  let match: RegExpExecArray | null;
  while ((match = numRegex.exec(masked)) !== null) {
    const raw = match[1];
    const start = match.index;
    const end = start + raw.length;

    const trimmed = raw.trim();
    const hasDollar = trimmed.includes("$");
    const hasPct = trimmed.endsWith("%");
    const lower = trimmed.toLowerCase();
    const hasBps = /\bbps$/.test(lower);
    const hasMonths = /\b(?:months?|mo)$/.test(lower);
    const hasUsdWord = /\b(?:USDC|USD)$/.test(trimmed);

    let detectedUnitClass: DetectedUnitClass = "BARE";
    if (hasPct) detectedUnitClass = "PCT";
    else if (hasBps) detectedUnitClass = "BPS";
    else if (hasMonths) detectedUnitClass = "MONTHS";
    else if (hasDollar || hasUsdWord) detectedUnitClass = "USD";

    // Parse core numeric value + optional K/M/B suffix (strictly bounded against unit words like bps)
    const coreMatch =
      /^(?:([+-])?\$?([+-])?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*(K|M|B|(?<=\$[\d.,]+)[kmb])(?![A-Za-z]))?/.exec(
        trimmed,
      );
    if (!coreMatch) continue;

    const sign =
      coreMatch[1] === "-" || coreMatch[2] === "-" ? -1 : 1;
    const baseNum = Number(coreMatch[3].replace(/,/g, ""));
    if (!Number.isFinite(baseNum)) continue;

    const suffix = coreMatch[4]?.toUpperCase();
    let multiplier = 1;
    let usedCompactMultiplier = false;
    if (suffix === "K") {
      multiplier = 1_000;
      usedCompactMultiplier = true;
    } else if (suffix === "M") {
      multiplier = 1_000_000;
      usedCompactMultiplier = true;
    } else if (suffix === "B") {
      multiplier = 1_000_000_000;
      usedCompactMultiplier = true;
    }

    const normalizedValue = sign * baseNum * multiplier;

    // Look ahead in original prose for an immediately following [[claim:...]]
    let attachedClaimId: string | null = null;
    for (const tag of tagLocations) {
      if (tag.start >= end) {
        const between = prose.slice(end, tag.start);
        if (/^[\s()"':,;]*$/.test(between)) {
          attachedClaimId = tag.claimId;
        }
        break;
      }
    }

    spans.push({
      raw: trimmed,
      start,
      end,
      normalizedValue,
      usedCompactMultiplier,
      detectedUnitClass,
      attachedClaimId,
    });
  }

  return spans;
}

export function validateCitations(
  prose: string,
  claims: VerifiedClaim[],
): CitationValidationResult {
  const claimMap = new Map<string, VerifiedClaim>();
  for (const c of claims) {
    claimMap.set(c.claimId, c);
  }

  const spans = parseNumericSpans(prose);
  const violations: CitationViolation[] = [];
  const redlinedTokens: RedlinedToken[] = [];
  let verifiedCount = 0;

  for (const span of spans) {
    if (!span.attachedClaimId) {
      const detail = `Uncited numeric literal "${span.raw}" has no [[claim:...]] tag.`;
      violations.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "MISSING_CITATION",
        attachedClaimId: null,
        detail,
      });
      redlinedTokens.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "MISSING_CITATION",
        detail,
      });
      continue;
    }

    const claim = claimMap.get(span.attachedClaimId);
    if (!claim) {
      const detail = `Literal "${span.raw}" references unknown claim ID "${span.attachedClaimId}".`;
      violations.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "UNKNOWN_CLAIM_ID",
        attachedClaimId: span.attachedClaimId,
        detail,
      });
      redlinedTokens.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "UNKNOWN_CLAIM_ID",
        detail,
      });
      continue;
    }

    if (!isUnitCompatible(span.detectedUnitClass, claim.unit)) {
      const detail = `Unit mismatch for "${span.raw}": detected ${span.detectedUnitClass} but claim ${claim.claimId} (${claim.metric}) has unit ${claim.unit}.`;
      violations.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "UNIT_MISMATCH",
        attachedClaimId: span.attachedClaimId,
        detail,
      });
      redlinedTokens.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "UNIT_MISMATCH",
        detail,
      });
      continue;
    }

    if (
      claim.valueNum === null ||
      !isValueWithinTolerance(
        span.normalizedValue,
        claim.valueNum,
        span.usedCompactMultiplier,
      )
    ) {
      const detail = `Value mismatch for "${span.raw}" (${span.normalizedValue}): claim ${claim.claimId} (${claim.metric}) is ${claim.valueNum} (${claim.formatted}).`;
      violations.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "VALUE_MISMATCH",
        attachedClaimId: span.attachedClaimId,
        detail,
      });
      redlinedTokens.push({
        raw: span.raw,
        start: span.start,
        end: span.end,
        reason: "VALUE_MISMATCH",
        detail,
      });
      continue;
    }

    verifiedCount += 1;
  }

  return {
    valid: violations.length === 0,
    verifiedCount,
    uncitedCount: violations.length,
    violations,
    redlinedTokens,
    spans,
  };
}

export function buildDeterministicBrief(
  title: string,
  claims: VerifiedClaim[],
  contextNotes: string[] = [],
): string {
  const lines: string[] = [title, ""];
  if (claims.length === 0) {
    lines.push("No numeric claims were emitted for this investigation.");
  } else {
    lines.push("Verified Onchain Telemetry:");
    for (const c of claims) {
      const label = c.metric.replace(/_/g, " ");
      lines.push(`- ${label}: ${c.formatted} [[claim:${c.claimId}]]`);
    }
  }
  if (contextNotes.length > 0) {
    lines.push("");
    lines.push("Grounded Context:");
    for (const note of contextNotes) {
      lines.push(`- ${note}`);
    }
  }
  return lines.join("\n");
}

export async function runCitationGatedGeneration(input: {
  subjectId: string;
  title: string;
  claims: VerifiedClaim[];
  generateDraft: (
    attemptNumber: number,
    previousViolations: CitationViolation[],
  ) => Promise<string> | string;
  db: AegisDatabase;
  maxRetries?: number;
  contextNotes?: string[];
}): Promise<CitationGateGenerationResult> {
  const maxRetries = input.maxRetries ?? 2;
  const maxAttempts = maxRetries + 1;
  const blockedDrafts: CitationGateGenerationResult["blockedDrafts"] = [];

  let previousViolations: CitationViolation[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const draft = await input.generateDraft(attempt, previousViolations);
    const validation = validateCitations(draft, input.claims);
    const isEmpty = !draft.trim();
    const evadesClaims =
      input.claims.length > 0 && validation.verifiedCount === 0;

    if (validation.valid && !isEmpty && !evadesClaims) {
      return {
        finalProse: draft,
        attempts: attempt,
        usedFallback: false,
        blockedDrafts,
        validation,
      };
    }

    const effectiveViolations: CitationViolation[] =
      validation.violations.length > 0
        ? validation.violations
        : [
            {
              raw: isEmpty ? "(empty draft)" : "(0 citations)",
              start: 0,
              end: Math.min(draft.length, 40),
              reason: "MISSING_CITATION",
              attachedClaimId: null,
              detail:
                "Draft must contain non-empty prose citing at least one verified claim.",
            },
          ];

    input.db.insertHallucinationEvent({
      event_id: `hal_${randomBytes(6).toString("hex")}`,
      subject_id: input.subjectId,
      attempt_number: attempt,
      rejected_prose: draft,
      violations_json: JSON.stringify(effectiveViolations),
      created_at_utc: new Date().toISOString(),
    });

    blockedDrafts.push({
      attemptNumber: attempt,
      rejectedProse: draft,
      violations: effectiveViolations,
      redlinedTokens: validation.redlinedTokens,
    });
    previousViolations = effectiveViolations;
  }

  const fallbackProse = buildDeterministicBrief(
    input.title,
    input.claims,
    input.contextNotes,
  );
  const fallbackValidation = validateCitations(fallbackProse, input.claims);
  if (!fallbackValidation.valid) {
    throw new Error(
      `Deterministic fallback brief unexpectedly failed citation gate: ${JSON.stringify(
        fallbackValidation.violations,
      )}`,
    );
  }

  return {
    finalProse: fallbackProse,
    attempts: maxAttempts,
    usedFallback: true,
    blockedDrafts,
    validation: fallbackValidation,
  };
}
