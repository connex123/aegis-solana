import {
  AccountMeta,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  canonicalJson,
  type EvidenceCapture,
  type EvidenceRecord,
} from "../ledger/evidenceCapture.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";

export class JupiterApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly endpoint: string,
  ) {
    super(message);
    this.name = "JupiterApiError";
  }
}

export interface JupiterRawInstruction {
  programId: string;
  accounts: Array<{
    pubkey: string;
    isSigner: boolean;
    isWritable: boolean;
  }>;
  data: string;
}

export interface JupiterOrderResponse {
  inputMint?: string;
  outputMint?: string;
  inAmount?: string;
  outAmount?: string;
  priceImpactPct?: string | number;
  routePlan?: unknown[];
  transaction?: string | null;
  requestId?: string;
  [key: string]: unknown;
}

export interface JupiterBuildResponse {
  setupInstructions?: JupiterRawInstruction[];
  swapInstruction?: JupiterRawInstruction;
  cleanupInstruction?: JupiterRawInstruction | null;
  otherInstructions?: JupiterRawInstruction[];
  computeBudgetInstructions?: JupiterRawInstruction[];
  addressLookupTableAddresses?: string[];
  [key: string]: unknown;
}

export interface JupiterClientOptions {
  apiKey?: string;
  evidenceCapture: EvidenceCapture;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  minIntervalMs?: number;
}

export function decodeJupiterInstruction(
  rawIx: JupiterRawInstruction,
): TransactionInstruction {
  const keys: AccountMeta[] = rawIx.accounts.map((acc) => ({
    pubkey: new PublicKey(acc.pubkey),
    isSigner: Boolean(acc.isSigner),
    isWritable: Boolean(acc.isWritable),
  }));
  return new TransactionInstruction({
    programId: new PublicKey(rawIx.programId),
    keys,
    data: Buffer.from(rawIx.data, "base64"),
  });
}

export class JupiterClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly quoteCache = new Map<
    string,
    { expiresAt: number; evidence: EvidenceRecord<JupiterOrderResponse> }
  >();
  private lastCallAtMs = 0;

  constructor(private readonly options: JupiterClientOptions) {
    this.baseUrl = options.baseUrl ?? "https://api.jup.ag/swap/v2";
    this.fetchFn = options.fetchFn ?? fetch;
    this.minIntervalMs =
      options.minIntervalMs ??
      (options.fetchFn ? 0 : options.apiKey ? 150 : 2_050);
  }

  private async pace(): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    const now = Date.now();
    const waitMs = this.lastCallAtMs + this.minIntervalMs - now;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    this.lastCallAtMs = Date.now();
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (this.options.apiKey) {
      headers["x-api-key"] = this.options.apiKey;
    }
    return headers;
  }

  async getOrderQuote(
    input: {
      inputMint: string;
      outputMint: string;
      amountAtomic: string;
      taker?: string;
    },
    trace?: ProvenanceStep[],
  ): Promise<{
    evidence: EvidenceRecord<JupiterOrderResponse>;
    data: JupiterOrderResponse;
    cached: boolean;
  }> {
    const start = Date.now();
    const params: Record<string, string> = {
      inputMint: input.inputMint,
      outputMint: input.outputMint,
      amount: input.amountAtomic,
    };
    if (input.taker) {
      params.taker = input.taker;
    }

    const cacheKey = canonicalJson(params);
    const now = Date.now();
    const existing = this.quoteCache.get(cacheKey);
    if (existing && existing.expiresAt > now) {
      trace?.push({
        step: "Fetch Jupiter /swap/v2/order quote",
        source: "JUPITER",
        endpoint: `${this.baseUrl}/order`,
        evidenceId: existing.evidence.evidenceId,
        sha256Hash: existing.evidence.sha256Hash,
        cached: true,
        durationMs: Date.now() - start,
        timestampUtc: new Date().toISOString(),
      });
      return {
        evidence: existing.evidence,
        data: existing.evidence.parsed,
        cached: true,
      };
    }

    await this.pace();
    const qs = new URLSearchParams(params).toString();
    const endpoint = `${this.baseUrl}/order`;
    const res = await this.fetchFn(`${endpoint}?${qs}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new JupiterApiError(
        `Jupiter /order HTTP ${res.status}: ${body.slice(0, 200)}`,
        res.status,
        endpoint,
      );
    }

    const payload = (await res.json()) as JupiterOrderResponse;
    const evidence = this.options.evidenceCapture.capture<JupiterOrderResponse>(
      {
        sourceType: "JUPITER",
        endpoint,
        params,
        payload,
      },
    );

    this.quoteCache.set(cacheKey, {
      expiresAt: Date.now() + 15_000,
      evidence,
    });

    trace?.push({
      step: "Fetch Jupiter /swap/v2/order quote",
      source: "JUPITER",
      endpoint,
      evidenceId: evidence.evidenceId,
      sha256Hash: evidence.sha256Hash,
      cached: false,
      durationMs: Date.now() - start,
      timestampUtc: evidence.fetchedAtUtc,
    });

    return { evidence, data: evidence.parsed, cached: false };
  }

  async getBuildInstructions(
    input: {
      inputMint: string;
      outputMint: string;
      amountAtomic: string;
      taker: string;
      slippageBps?: number;
    },
    trace?: ProvenanceStep[],
  ): Promise<{
    evidence: EvidenceRecord<JupiterBuildResponse>;
    data: JupiterBuildResponse;
    instructions: TransactionInstruction[];
    addressLookupTableAddresses: string[];
  }> {
    const start = Date.now();
    await this.pace();

    const params: Record<string, string> = {
      inputMint: input.inputMint,
      outputMint: input.outputMint,
      amount: input.amountAtomic,
      taker: input.taker,
      slippageBps: String(input.slippageBps ?? 50),
    };
    const qs = new URLSearchParams(params).toString();
    const endpoint = `${this.baseUrl}/build`;

    const res = await this.fetchFn(`${endpoint}?${qs}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new JupiterApiError(
        `Jupiter /build HTTP ${res.status}: ${body.slice(0, 200)}`,
        res.status,
        endpoint,
      );
    }

    const payload = (await res.json()) as JupiterBuildResponse;
    const evidence = this.options.evidenceCapture.capture<JupiterBuildResponse>(
      {
        sourceType: "JUPITER",
        endpoint,
        params,
        payload,
      },
    );

    const rawIxs: JupiterRawInstruction[] = [
      ...(payload.setupInstructions ?? []),
      ...(payload.swapInstruction ? [payload.swapInstruction] : []),
      ...(payload.otherInstructions ?? []),
      ...(payload.cleanupInstruction ? [payload.cleanupInstruction] : []),
    ];
    const instructions = rawIxs.map(decodeJupiterInstruction);

    trace?.push({
      step: "Fetch Jupiter /swap/v2/build instructions",
      source: "JUPITER",
      endpoint,
      evidenceId: evidence.evidenceId,
      sha256Hash: evidence.sha256Hash,
      cached: false,
      durationMs: Date.now() - start,
      timestampUtc: evidence.fetchedAtUtc,
      detail: `${instructions.length} raw swap instruction(s)`,
    });

    return {
      evidence,
      data: evidence.parsed,
      instructions,
      addressLookupTableAddresses: payload.addressLookupTableAddresses ?? [],
    };
  }
}
