import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { EvidenceCapture, EvidenceRecord } from "../ledger/evidenceCapture.js";

const require = createRequire(import.meta.url);

function resolveLocalCoinGeckoMcpBin(): string | null {
  try {
    const pkgPath = require.resolve("@coingecko/coingecko-mcp/package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      bin?: string | Record<string, string>;
      main?: string;
    };
    const rel =
      typeof pkg.bin === "string"
        ? pkg.bin
        : pkg.bin?.["mcp-server"] ??
          Object.values(pkg.bin ?? {})[0] ??
          pkg.main ??
          "./index.js";
    const resolved = path.resolve(path.dirname(pkgPath), rel);
    return fs.existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

export interface ProvenanceStep {
  step: string;
  source:
    | "MCP"
    | "REST"
    | "WSS"
    | "RPC"
    | "JUPITER"
    | "CITATION_GATE"
    | "ED25519"
    | "INJECTED";
  endpoint: string;
  evidenceId?: string;
  sha256Hash?: string;
  cached?: boolean;
  durationMs: number;
  timestampUtc: string;
  detail?: string;
}

export interface CoinGeckoMcpOptions {
  apiKey: string;
  environment?: "pro" | "demo";
  evidenceCapture: EvidenceCapture;
}

function buildCleanEnv(
  extra: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return { ...out, ...extra };
}

export class CoinGeckoMcpClient {
  private client: Client | null = null;
  private transport: StdioClientTransport | null = null;
  private discoveredTools: string[] = [];
  private connectingPromise: Promise<{
    connected: boolean;
    tools: string[];
    error?: string;
  }> | null = null;

  constructor(private readonly options: CoinGeckoMcpOptions) {}

  async connect(): Promise<{
    connected: boolean;
    tools: string[];
    error?: string;
  }> {
    if (this.client && this.discoveredTools.length > 0) {
      return { connected: true, tools: this.discoveredTools };
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.connectingPromise = (async () => {
      if (!this.options.apiKey) {
        return {
          connected: false,
          tools: [],
          error:
            "COINGECKO_PRO_API_KEY not configured; skipping local @coingecko/coingecko-mcp launch.",
        };
      }

      try {
        const localBin = resolveLocalCoinGeckoMcpBin();
        const isWin = process.platform === "win32";
        this.transport = new StdioClientTransport({
          command: localBin ? process.execPath : isWin ? "cmd.exe" : "npx",
          args: localBin
            ? [localBin]
            : isWin
              ? ["/c", "npx", "-y", "@coingecko/coingecko-mcp"]
              : ["-y", "@coingecko/coingecko-mcp"],
          env: buildCleanEnv({
            COINGECKO_ENVIRONMENT: this.options.environment ?? "pro",
            COINGECKO_PRO_API_KEY: this.options.apiKey,
          }),
          stderr: "pipe",
        });

        this.client = new Client(
          { name: "aegis-v2-agent", version: "2.1.0" },
          { capabilities: {} },
        );

        await Promise.race([
          (async () => {
            await this.client!.connect(this.transport!);
            const listRes = await this.client!.listTools();
            this.discoveredTools = (listRes.tools ?? []).map((t) => t.name);
          })(),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error("@coingecko/coingecko-mcp connect timed out after 30000ms")),
              30_000,
            ),
          ),
        ]);
        return { connected: true, tools: this.discoveredTools };
      } catch (err) {
        await this.close();
        return {
          connected: false,
          tools: [],
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        this.connectingPromise = null;
      }
    })();

    return this.connectingPromise;
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    trace?: ProvenanceStep[],
  ): Promise<{
    ok: boolean;
    evidence?: EvidenceRecord;
    data?: unknown;
    error?: string;
  }> {
    const start = Date.now();
    const conn = await this.connect();
    if (!conn.connected || !this.client) {
      trace?.push({
        step: `MCP ${toolName}`,
        source: "MCP",
        endpoint: `@coingecko/coingecko-mcp/${toolName}`,
        durationMs: Date.now() - start,
        timestampUtc: new Date().toISOString(),
        detail: conn.error ?? "MCP unavailable; using typed Pro REST fallback.",
      });
      return { ok: false, error: conn.error };
    }

    try {
      const result = await this.client.callTool({
        name: toolName,
        arguments: args,
      });

      const content = Array.isArray(result.content) ? result.content : [];
      const firstText = content.find(
        (c): c is { type: "text"; text: string } =>
          typeof c === "object" &&
          c !== null &&
          (c as { type?: unknown }).type === "text" &&
          typeof (c as { text?: unknown }).text === "string",
      );

      let parsedData: unknown = result;
      if (firstText) {
        try {
          parsedData = JSON.parse(firstText.text);
        } catch {
          parsedData = { text: firstText.text };
        }
      }

      const evidence = this.options.evidenceCapture.capture({
        sourceType: "MCP",
        endpoint: `mcp://@coingecko/coingecko-mcp/${toolName}`,
        params: args,
        payload: parsedData,
      });

      trace?.push({
        step: `MCP ${toolName}`,
        source: "MCP",
        endpoint: evidence.endpoint,
        evidenceId: evidence.evidenceId,
        sha256Hash: evidence.sha256Hash,
        cached: false,
        durationMs: Date.now() - start,
        timestampUtc: evidence.fetchedAtUtc,
      });

      return { ok: true, evidence, data: parsedData };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      trace?.push({
        step: `MCP ${toolName} failed`,
        source: "MCP",
        endpoint: `mcp://@coingecko/coingecko-mcp/${toolName}`,
        durationMs: Date.now() - start,
        timestampUtc: new Date().toISOString(),
        detail: msg,
      });
      return { ok: false, error: msg };
    }
  }

  async discoverSolanaContext(
    query: string,
    trace?: ProvenanceStep[],
  ): Promise<{
    ok: boolean;
    evidence?: EvidenceRecord;
    data?: unknown;
    error?: string;
  }> {
    const conn = await this.connect();
    if (!conn.connected) {
      trace?.push({
        step: "MCP context discovery (skipped/fallback)",
        source: "MCP",
        endpoint: "mcp://@coingecko/coingecko-mcp",
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: conn.error,
      });
      return { ok: false, error: conn.error };
    }

    if (conn.tools.includes("get_search")) {
      return this.callTool("get_search", { query }, trace);
    }
    if (conn.tools.includes("search_docs")) {
      return this.callTool(
        "search_docs",
        { query, language: "typescript" },
        trace,
      );
    }
    if (conn.tools.includes("get_id_coins")) {
      return this.callTool("get_id_coins", { id: "solana" }, trace);
    }
    if (conn.tools.length > 0) {
      trace?.push({
        step: "MCP tools discovered",
        source: "MCP",
        endpoint: "mcp://@coingecko/coingecko-mcp/listTools",
        durationMs: 0,
        timestampUtc: new Date().toISOString(),
        detail: `Connected with ${conn.tools.length} tools`,
      });
      return { ok: true, data: { tools: conn.tools } };
    }
    return { ok: false, error: "No tools discovered on @coingecko/coingecko-mcp" };
  }

  async close(): Promise<void> {
    try {
      await this.client?.close();
    } catch {
      // ignore close errors
    }
    try {
      await this.transport?.close();
    } catch {
      // ignore close errors
    }
    this.client = null;
    this.transport = null;
    this.discoveredTools = [];
  }
}
