import { createHash, randomBytes } from "node:crypto";
import type { AegisDatabase, EvidenceRow } from "./db.js";

export type EvidenceSourceType =
  | "REST"
  | "MCP"
  | "WSS"
  | "RPC"
  | "JUPITER"
  | "INJECTED";

export interface EvidenceRecord<T = unknown> {
  evidenceId: string;
  sourceType: EvidenceSourceType;
  endpoint: string;
  paramsJson: string;
  fetchedAtUtc: string;
  sha256Hash: string;
  rawJson: string;
  parsed: T;
}

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? "null" : canonicalJson(item),
    );
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    const maybeToJson = value as { toJSON?: () => unknown };
    if (typeof maybeToJson.toJSON === "function") {
      return canonicalJson(maybeToJson.toJSON());
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const val = record[key];
      if (val === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function parseJsonPathSegments(jsonPath: string): Array<string | number> {
  const trimmed = jsonPath.trim();
  if (!trimmed.startsWith("$")) {
    throw new Error(`Invalid JSONPath (must start with '$'): ${jsonPath}`);
  }
  if (trimmed === "$" || trimmed === "$.") {
    return [];
  }

  const segments: Array<string | number> = [];
  let i = 1;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === ".") {
      i += 1;
      let start = i;
      while (i < trimmed.length && trimmed[i] !== "." && trimmed[i] !== "[") {
        i += 1;
      }
      if (i > start) {
        segments.push(trimmed.slice(start, i));
      }
    } else if (ch === "[") {
      const closeIdx = trimmed.indexOf("]", i);
      if (closeIdx === -1) {
        throw new Error(`Unclosed bracket in JSONPath: ${jsonPath}`);
      }
      const inner = trimmed.slice(i + 1, closeIdx).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        segments.push(inner.slice(1, -1));
      } else if (/^\d+$/.test(inner)) {
        segments.push(Number(inner));
      } else {
        segments.push(inner);
      }
      i = closeIdx + 1;
    } else {
      throw new Error(`Unexpected token in JSONPath '${jsonPath}' at index ${i}`);
    }
  }
  return segments;
}

export function extractJsonPath(data: unknown, jsonPath: string): unknown {
  let segments: Array<string | number>;
  try {
    segments = parseJsonPathSegments(jsonPath);
  } catch {
    return undefined;
  }

  let current: unknown = data;
  for (const seg of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof seg === "number") {
      if (!Array.isArray(current) || seg < 0 || seg >= current.length) {
        return undefined;
      }
      current = current[seg];
    } else {
      if (typeof current !== "object" || Array.isArray(current)) {
        return undefined;
      }
      const rec = current as Record<string, unknown>;
      if (!(seg in rec)) {
        return undefined;
      }
      current = rec[seg];
    }
  }
  return current;
}

export function rowToEvidenceRecord<T = unknown>(
  row: EvidenceRow,
): EvidenceRecord<T> {
  return {
    evidenceId: row.evidence_id,
    sourceType: row.source_type as EvidenceSourceType,
    endpoint: row.endpoint,
    paramsJson: row.params_json,
    fetchedAtUtc: row.fetched_at_utc,
    sha256Hash: row.sha256_hash,
    rawJson: row.raw_json,
    parsed: JSON.parse(row.raw_json) as T,
  };
}

export class EvidenceCapture {
  constructor(private readonly db: AegisDatabase) {}

  capture<T>(input: {
    sourceType: EvidenceSourceType;
    endpoint: string;
    params?: Record<string, unknown>;
    payload: T;
    fetchedAtUtc?: string;
  }): EvidenceRecord<T> {
    const fetchedAtUtc = input.fetchedAtUtc ?? new Date().toISOString();
    const paramsJson = canonicalJson(input.params ?? {});
    const rawJson = canonicalJson(input.payload);
    const sha256Hash = sha256Hex(rawJson);
    const evidenceId = `evd_${randomBytes(6).toString("hex")}`;

    this.db.insertEvidence({
      evidence_id: evidenceId,
      source_type: input.sourceType,
      endpoint: input.endpoint,
      params_json: paramsJson,
      fetched_at_utc: fetchedAtUtc,
      sha256_hash: sha256Hash,
      raw_json: rawJson,
    });

    return {
      evidenceId,
      sourceType: input.sourceType,
      endpoint: input.endpoint,
      paramsJson,
      fetchedAtUtc,
      sha256Hash,
      rawJson,
      parsed: JSON.parse(rawJson) as T,
    };
  }

  getById(evidenceId: string): EvidenceRecord | undefined {
    const row = this.db.getEvidenceById(evidenceId);
    return row ? rowToEvidenceRecord(row) : undefined;
  }

  listRecent(limit = 50): EvidenceRecord[] {
    return this.db.listEvidence(limit).map((r) => rowToEvidenceRecord(r));
  }
}
