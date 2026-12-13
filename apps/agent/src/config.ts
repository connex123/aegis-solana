import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ROOT = path.resolve(__dirname, "..");

let envLoaded = false;

function ensureEnvLoaded(): void {
  if (envLoaded) return;
  envLoaded = true;
  const candidates = [
    path.join(AGENT_ROOT, ".env"),
    path.resolve(process.cwd(), ".env"),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false, quiet: true });
      break;
    }
  }
}

function stripPlaceholder(value: string): string {
  const trimmed = value.trim();
  if (
    /^your_.*_here$/i.test(trimmed) ||
    /^optional_/i.test(trimmed)
  ) {
    return "";
  }
  return trimmed;
}

export const CACHE_TTL_MS = {
  oraclePrice: 15_000,
  walletBalances: 30_000,
  walletPnl: 30_000,
  walletTrades: 30_000,
  liquidityEvents: 30_000,
  poolMegafilter: 60_000,
  tokenHolders: 60_000,
  tokenInfo: 300_000,
  insightsAndNews: 300_000,
  categoriesAndGainers: 300_000,
  publicTreasury: 900_000,
} as const;

export const WS_MAX_SOCKETS = 2;
export const WS_IDLE_SLEEP_MS = 15 * 60 * 1000;
export const WS_PING_INTERVAL_MS = 10_000;

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8788),
  COINGECKO_PRO_API_KEY: z.string().optional().default(""),
  COINGECKO_ENVIRONMENT: z.enum(["pro", "demo"]).optional().default("pro"),
  SOLANA_MAINNET_RPC_URL: z
    .string()
    .url()
    .optional()
    .default("https://api.mainnet-beta.solana.com"),
  SOLANA_DEVNET_RPC_URL: z
    .string()
    .url()
    .optional()
    .default("https://api.devnet.solana.com"),
  JUPITER_API_KEY: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  ANTHROPIC_MODEL: z.string().optional().default("claude-sonnet-5-5"),
  ANTHROPIC_BASE_URL: z.string().optional().default(""),
  LLM_API_KEY: z.string().optional().default(""),
  AEGIS_SIGNER_SECRET_KEY: z.string().optional().default(""),
  X402_SANDBOX_ENABLED: z.string().optional().default("true"),
  AEGIS_DB_PATH: z.string().optional().default("./data/aegis.sqlite"),
});

export interface AegisConfig {
  port: number;
  coingeckoApiKey: string;
  coingeckoEnv: "pro" | "demo";
  solanaMainnetRpcUrl: string;
  solanaDevnetRpcUrl: string;
  jupiterApiKey: string;
  anthropicApiKey: string;
  anthropicModel: string;
  anthropicBaseUrl: string;
  aegisSignerSecretKey: string;
  x402SandboxEnabled: boolean;
  dbPath: string;
}

export function loadConfig(envOverride?: NodeJS.ProcessEnv): AegisConfig {
  if (!envOverride) {
    ensureEnvLoaded();
  }
  const raw = envOverride ?? process.env;
  const parsed = EnvSchema.parse({
    PORT: raw.PORT || undefined,
    COINGECKO_PRO_API_KEY: raw.COINGECKO_PRO_API_KEY || "",
    COINGECKO_ENVIRONMENT:
      raw.COINGECKO_ENVIRONMENT === "demo" ? "demo" : "pro",
    SOLANA_MAINNET_RPC_URL:
      raw.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com",
    SOLANA_DEVNET_RPC_URL:
      raw.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com",
    JUPITER_API_KEY: raw.JUPITER_API_KEY || "",
    ANTHROPIC_API_KEY: raw.ANTHROPIC_API_KEY || "",
    ANTHROPIC_MODEL: raw.ANTHROPIC_MODEL || "claude-sonnet-5-5",
    ANTHROPIC_BASE_URL: raw.ANTHROPIC_BASE_URL || "",
    LLM_API_KEY: raw.LLM_API_KEY || "",
    AEGIS_SIGNER_SECRET_KEY: raw.AEGIS_SIGNER_SECRET_KEY || "",
    X402_SANDBOX_ENABLED: raw.X402_SANDBOX_ENABLED ?? "true",
    AEGIS_DB_PATH: raw.AEGIS_DB_PATH || "./data/aegis.sqlite",
  });

  const sandboxFlag = parsed.X402_SANDBOX_ENABLED.trim().toLowerCase();
  const x402SandboxEnabled =
    sandboxFlag !== "false" && sandboxFlag !== "0" && sandboxFlag !== "no";

  const anthropicApiKey = stripPlaceholder(
    parsed.ANTHROPIC_API_KEY || parsed.LLM_API_KEY,
  );
  let anthropicBaseUrl = stripPlaceholder(parsed.ANTHROPIC_BASE_URL);
  if (
    !anthropicBaseUrl &&
    (anthropicApiKey.startsWith("sk-ai-v") ||
      anthropicApiKey.startsWith("sk-ss-v"))
  ) {
    anthropicBaseUrl = "https://zenmux.ai/api/anthropic";
  }

  return {
    port: parsed.PORT,
    coingeckoApiKey: stripPlaceholder(parsed.COINGECKO_PRO_API_KEY),
    coingeckoEnv: parsed.COINGECKO_ENVIRONMENT,
    solanaMainnetRpcUrl: parsed.SOLANA_MAINNET_RPC_URL,
    solanaDevnetRpcUrl: parsed.SOLANA_DEVNET_RPC_URL,
    jupiterApiKey: stripPlaceholder(parsed.JUPITER_API_KEY),
    anthropicApiKey,
    anthropicModel: parsed.ANTHROPIC_MODEL.trim() || "claude-sonnet-5-5",
    anthropicBaseUrl,
    aegisSignerSecretKey: stripPlaceholder(parsed.AEGIS_SIGNER_SECRET_KEY),
    x402SandboxEnabled,
    dbPath: parsed.AEGIS_DB_PATH,
  };
}
