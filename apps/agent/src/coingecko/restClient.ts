import { CACHE_TTL_MS } from "../config.js";
import {
  canonicalJson,
  type EvidenceCapture,
  type EvidenceRecord,
} from "../ledger/evidenceCapture.js";
import type { ProvenanceStep } from "./mcpClient.js";

export class CoinGeckoApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly endpoint: string,
  ) {
    super(message);
    this.name = "CoinGeckoApiError";
  }
}

interface CacheEntry<T = unknown> {
  expiresAt: number;
  evidence: EvidenceRecord<T>;
}

export type FetchLike = typeof fetch;

export interface CoinGeckoRestClientOptions {
  apiKey: string;
  evidenceCapture: EvidenceCapture;
  baseUrl?: string;
  fetchFn?: FetchLike;
}

export interface CoinGeckoResult<T = unknown> {
  evidence: EvidenceRecord<T>;
  data: T;
  cached: boolean;
}

export class CoinGeckoRestClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly options: CoinGeckoRestClientOptions) {
    this.baseUrl =
      options.baseUrl ?? "https://pro-api.coingecko.com/api/v3";
    this.fetchFn = options.fetchFn ?? fetch;
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async request<T>(
    stepLabel: string,
    endpointPath: string,
    queryParams: Record<string, string | number | boolean | undefined>,
    ttlMs: number,
    trace?: ProvenanceStep[],
  ): Promise<CoinGeckoResult<T>> {
    const start = Date.now();
    const cleanParams: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(queryParams)) {
      if (v !== undefined) {
        cleanParams[k] = v;
      }
    }

    const cacheKey = `${endpointPath}::${canonicalJson(cleanParams)}`;
    const now = Date.now();
    const existing = this.cache.get(cacheKey);
    if (existing && existing.expiresAt > now) {
      trace?.push({
        step: stepLabel,
        source: "REST",
        endpoint: endpointPath,
        evidenceId: existing.evidence.evidenceId,
        sha256Hash: existing.evidence.sha256Hash,
        cached: true,
        durationMs: Date.now() - start,
        timestampUtc: new Date().toISOString(),
      });
      return {
        evidence: existing.evidence as EvidenceRecord<T>,
        data: existing.evidence.parsed as T,
        cached: true,
      };
    }

    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(cleanParams)) {
      search.set(k, String(v));
    }
    const qs = search.toString();
    const url = `${this.baseUrl}${endpointPath}${qs ? `?${qs}` : ""}`;

    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (this.options.apiKey) {
      headers["x-cg-pro-api-key"] = this.options.apiKey;
    }

    const res = await this.fetchFn(url, { method: "GET", headers });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new CoinGeckoApiError(
        `CoinGecko REST ${res.status} on ${endpointPath}: ${bodyText.slice(0, 200)}`,
        res.status,
        endpointPath,
      );
    }

    const payload = (await res.json()) as T;
    const evidence = this.options.evidenceCapture.capture<T>({
      sourceType: "REST",
      endpoint: endpointPath,
      params: cleanParams,
      payload,
    });

    this.cache.set(cacheKey, {
      expiresAt: now + ttlMs,
      evidence,
    });

    trace?.push({
      step: stepLabel,
      source: "REST",
      endpoint: endpointPath,
      evidenceId: evidence.evidenceId,
      sha256Hash: evidence.sha256Hash,
      cached: false,
      durationMs: Date.now() - start,
      timestampUtc: evidence.fetchedAtUtc,
    });

    return {
      evidence,
      data: evidence.parsed,
      cached: false,
    };
  }

  getWalletBalances(address: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana wallet balances",
      `/onchain/wallets/${encodeURIComponent(address)}/balances`,
      { networks: "solana" },
      CACHE_TTL_MS.walletBalances,
      trace,
    );
  }

  getWalletPnl(address: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana wallet PnL",
      `/onchain/wallets/${encodeURIComponent(address)}/pnl`,
      { networks: "solana" },
      CACHE_TTL_MS.walletPnl,
      trace,
    );
  }

  getWalletTrades(address: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana wallet trades",
      `/onchain/networks/solana/wallets/${encodeURIComponent(address)}/trades`,
      {},
      CACHE_TTL_MS.walletTrades,
      trace,
    );
  }

  getPoolInfo(poolAddress: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana pool stats",
      `/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}`,
      {},
      CACHE_TTL_MS.walletBalances,
      trace,
    );
  }

  getPoolLiquidityEvents(
    poolAddress: string,
    kind: "add" | "remove" = "remove",
    trace?: ProvenanceStep[],
  ) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana pool liquidity events",
      `/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/liquidity_events`,
      { kind },
      CACHE_TTL_MS.liquidityEvents,
      trace,
    );
  }

  getPoolsMegafilter(
    params: {
      reserveUsdMin?: number;
      volume24hUsdMin?: number;
      sort?: string;
      page?: number;
    } = {},
    trace?: ProvenanceStep[],
  ) {
    return this.request<Record<string, unknown>>(
      "Screen Solana DEX pools (megafilter)",
      `/onchain/pools/megafilter`,
      {
        networks: "solana",
        reserve_usd_min: params.reserveUsdMin,
        volume_24h_usd_min: params.volume24hUsdMin,
        sort: params.sort ?? "h24_volume_usd_desc",
        page: params.page ?? 1,
      },
      CACHE_TTL_MS.poolMegafilter,
      trace,
    );
  }

  getSolanaTokenPrices(addresses: string[], trace?: ProvenanceStep[]) {
    const joined = addresses.map((a) => a.trim()).filter(Boolean).join(",");
    return this.request<Record<string, unknown>>(
      "Fetch Solana token oracle price",
      `/onchain/simple/networks/solana/token_price/${encodeURIComponent(joined)}`,
      { include_market_cap: true, include_24hr_vol: true },
      CACHE_TTL_MS.oraclePrice,
      trace,
    );
  }

  getSimplePrice(coinIds: string[], trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch CoinGecko simple price",
      `/simple/price`,
      {
        ids: coinIds.join(","),
        vs_currencies: "usd",
        include_24hr_change: true,
      },
      CACHE_TTL_MS.oraclePrice,
      trace,
    );
  }

  getTokenTopHolders(
    tokenAddress: string,
    holders = 20,
    trace?: ProvenanceStep[],
  ) {
    return this.request<Record<string, unknown>>(
      "Fetch top token holders",
      `/onchain/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/top_holders`,
      { holders },
      CACHE_TTL_MS.tokenHolders,
      trace,
    );
  }

  getTokenHoldersChart(
    tokenAddress: string,
    days = "7",
    trace?: ProvenanceStep[],
  ) {
    return this.request<Record<string, unknown>>(
      "Fetch token holder count chart",
      `/onchain/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/holders_chart`,
      { days },
      CACHE_TTL_MS.tokenHolders,
      trace,
    );
  }

  getTokenInfo(tokenAddress: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch Solana token metadata & GT score",
      `/onchain/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/info`,
      {},
      CACHE_TTL_MS.tokenInfo,
      trace,
    );
  }

  getInsights(coinId?: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch CoinGecko AI insights",
      `/insights`,
      { coin_id: coinId, per_page: 10 },
      CACHE_TTL_MS.insightsAndNews,
      trace,
    );
  }

  getNews(coinId?: string, trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch CoinGecko crypto news",
      `/news`,
      { coin_id: coinId, language: "en", per_page: 10 },
      CACHE_TTL_MS.insightsAndNews,
      trace,
    );
  }

  getTopGainersLosers(trace?: ProvenanceStep[]) {
    return this.request<Record<string, unknown>>(
      "Fetch top gainers & losers",
      `/coins/top_gainers_losers`,
      { vs_currency: "usd" },
      CACHE_TTL_MS.categoriesAndGainers,
      trace,
    );
  }

  getCategories(trace?: ProvenanceStep[]) {
    return this.request<unknown[]>(
      "Fetch coin categories",
      `/coins/categories`,
      {},
      CACHE_TTL_MS.categoriesAndGainers,
      trace,
    );
  }

  async getPublicTreasury(
    preferredCoinId = "solana",
    trace?: ProvenanceStep[],
  ): Promise<{
    coinIdUsed: string;
    result: CoinGeckoResult<Record<string, unknown>>;
  }> {
    const candidates = Array.from(
      new Set([preferredCoinId, "ethereum", "bitcoin"]),
    );
    let lastError: unknown;
    for (const coinId of candidates) {
      try {
        const result = await this.request<Record<string, unknown>>(
          `Fetch public treasury benchmark (${coinId})`,
          `/companies/public_treasury/${encodeURIComponent(coinId)}`,
          {},
          CACHE_TTL_MS.publicTreasury,
          trace,
        );
        const companies = (result.data as { companies?: unknown[] }).companies;
        if (Array.isArray(companies) && companies.length > 0) {
          return { coinIdUsed: coinId, result };
        }
        if (coinId === candidates[candidates.length - 1]) {
          return { coinIdUsed: coinId, result };
        }
      } catch (err) {
        lastError = err;
        if (
          err instanceof CoinGeckoApiError &&
          (err.statusCode === 404 || err.statusCode === 400)
        ) {
          continue;
        }
        throw err;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to fetch public_treasury benchmark");
  }
}
