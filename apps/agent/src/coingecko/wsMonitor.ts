import { EventEmitter } from "node:events";
import WebSocket from "ws";
import {
  WS_IDLE_SLEEP_MS,
  WS_MAX_SOCKETS,
  WS_PING_INTERVAL_MS,
} from "../config.js";
import type { EvidenceCapture, EvidenceRecord } from "../ledger/evidenceCapture.js";

export type WsMonitorState =
  | "STOPPED"
  | "CONNECTING"
  | "ACTIVE"
  | "SLEEPING_IDLE";

export type WsChannelName = "OnchainPoolStats" | "OnchainTrade";

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(data?: unknown): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface WatchtowerTriggerEvent {
  type: "PRICE_SPIKE_15M" | "IMBALANCE_SPIKE" | "WHALE_TRADE" | "TICK";
  channel: WsChannelName;
  poolAddress: string;
  summary: string;
  metrics: Record<string, number | string>;
  evidence: EvidenceRecord;
  timestampUtc: string;
}

export interface WsQuotaStatus {
  activeSockets: number;
  maxSockets: number;
  state: WsMonitorState;
  subscribedPools: string[];
  activeClients: number;
  idleRemainingMs: number;
}

export interface WsMonitorOptions {
  apiKey: string;
  evidenceCapture: EvidenceCapture;
  wsBaseUrl?: string;
  idleSleepMs?: number;
  pingIntervalMs?: number;
  wsFactory?: (url: string) => WebSocketLike;
}

const WS_OPEN = 1;

export class WsMonitor extends EventEmitter {
  private readonly wsBaseUrl: string;
  private readonly idleSleepMs: number;
  private readonly pingIntervalMs: number;
  private readonly wsFactory: (url: string) => WebSocketLike;

  private readonly sockets = new Map<WsChannelName, WebSocketLike>();
  private readonly confirmedChannels = new Set<WsChannelName>();
  private readonly reconnectTimers = new Map<WsChannelName, NodeJS.Timeout>();
  private readonly backoffAttempts = new Map<WsChannelName, number>();
  private pingTimer: NodeJS.Timeout | null = null;
  private idleCheckTimer: NodeJS.Timeout | null = null;

  private subscribedPools = new Set<string>();
  private state: WsMonitorState = "STOPPED";
  private activeClientCount = 0;
  private lastActivityMs = Date.now();
  private started = false;

  constructor(private readonly options: WsMonitorOptions) {
    super();
    this.wsBaseUrl = options.wsBaseUrl ?? "wss://stream.coingecko.com/v1";
    this.idleSleepMs = options.idleSleepMs ?? WS_IDLE_SLEEP_MS;
    this.pingIntervalMs = options.pingIntervalMs ?? WS_PING_INTERVAL_MS;
    this.wsFactory =
      options.wsFactory ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  }

  start(initialPools: string[] = []): void {
    this.started = true;
    this.lastActivityMs = Date.now();
    for (const p of initialPools) {
      if (p.trim()) this.subscribedPools.add(p.trim());
    }
    this.ensureTimers();
    this.ensureSocketsConnected();
  }

  stop(): void {
    this.started = false;
    this.clearAllTimers();
    this.closeAllSockets();
    this.state = "STOPPED";
  }

  subscribePools(poolAddresses: string[]): void {
    let changed = false;
    for (const p of poolAddresses) {
      const clean = p.trim();
      if (clean && !this.subscribedPools.has(clean)) {
        this.subscribedPools.add(clean);
        changed = true;
      }
    }
    this.touchActivity();
    if (changed) {
      this.pushSetPools("OnchainPoolStats");
      this.pushSetPools("OnchainTrade");
    }
  }

  addClient(): void {
    this.activeClientCount += 1;
    this.touchActivity();
  }

  removeClient(): void {
    this.activeClientCount = Math.max(0, this.activeClientCount - 1);
    if (this.activeClientCount === 0) {
      this.lastActivityMs = Date.now();
    }
  }

  touchActivity(): void {
    this.lastActivityMs = Date.now();
    if (this.started && this.state === "SLEEPING_IDLE") {
      this.ensureSocketsConnected();
    }
  }

  checkIdleSleep(nowMs = Date.now()): boolean {
    if (!this.started || this.state === "SLEEPING_IDLE") {
      return false;
    }
    if (this.activeClientCount > 0) {
      return false;
    }
    if (nowMs - this.lastActivityMs >= this.idleSleepMs) {
      this.closeAllSockets();
      this.state = "SLEEPING_IDLE";
      this.emit("sleep", this.getQuotaStatus());
      return true;
    }
    return false;
  }

  getQuotaStatus(nowMs = Date.now()): WsQuotaStatus {
    const activeSockets = Array.from(this.sockets.values()).filter(
      (s) => s.readyState === WS_OPEN,
    ).length;
    const elapsed = nowMs - this.lastActivityMs;
    const idleRemainingMs =
      this.state === "SLEEPING_IDLE" || this.activeClientCount > 0
        ? 0
        : Math.max(0, this.idleSleepMs - elapsed);

    return {
      activeSockets: Math.min(this.sockets.size, WS_MAX_SOCKETS),
      maxSockets: WS_MAX_SOCKETS,
      state:
        activeSockets > 0 && this.state === "CONNECTING"
          ? "ACTIVE"
          : this.state,
      subscribedPools: Array.from(this.subscribedPools),
      activeClients: this.activeClientCount,
      idleRemainingMs,
    };
  }

  private ensureTimers(): void {
    if (!this.pingTimer) {
      this.pingTimer = setInterval(() => {
        for (const ws of this.sockets.values()) {
          if (ws.readyState === WS_OPEN && typeof ws.ping === "function") {
            try {
              ws.ping();
            } catch {
              // handled by close/error
            }
          }
        }
      }, this.pingIntervalMs);
      this.pingTimer.unref?.();
    }

    if (!this.idleCheckTimer) {
      const interval = Math.min(30_000, Math.max(500, this.idleSleepMs / 4));
      this.idleCheckTimer = setInterval(() => {
        this.checkIdleSleep();
      }, interval);
      this.idleCheckTimer.unref?.();
    }
  }

  private clearAllTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.idleCheckTimer) {
      clearInterval(this.idleCheckTimer);
      this.idleCheckTimer = null;
    }
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
  }

  private closeAllSockets(): void {
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const [channel, ws] of this.sockets.entries()) {
      try {
        ws.close(1000, "Aegis idle/stop");
      } catch {
        // ignore
      }
      this.sockets.delete(channel);
    }
    this.confirmedChannels.clear();
  }

  private ensureSocketsConnected(): void {
    if (!this.started || !this.options.apiKey) {
      return;
    }
    this.state = "CONNECTING";
    const channels: WsChannelName[] = ["OnchainPoolStats", "OnchainTrade"];
    for (const channel of channels) {
      if (!this.sockets.has(channel) && this.sockets.size < WS_MAX_SOCKETS) {
        this.connectChannel(channel);
      }
    }
  }

  private connectChannel(channel: WsChannelName): void {
    if (!this.started || this.state === "SLEEPING_IDLE") return;
    if (this.sockets.size >= WS_MAX_SOCKETS && !this.sockets.has(channel)) {
      return;
    }

    const url = `${this.wsBaseUrl}?x_cg_pro_api_key=${encodeURIComponent(
      this.options.apiKey,
    )}`;
    const ws = this.wsFactory(url);
    this.sockets.set(channel, ws);

    const identifier = JSON.stringify({ channel });

    ws.on("open", () => {
      this.backoffAttempts.set(channel, 0);
      this.state = "ACTIVE";
      ws.send(
        JSON.stringify({
          command: "subscribe",
          identifier,
        }),
      );
    });

    ws.on("message", (raw: unknown) => {
      const text = typeof raw === "string" ? raw : String(raw);
      this.handleMessage(channel, text);
    });

    ws.on("close", () => {
      this.sockets.delete(channel);
      this.confirmedChannels.delete(channel);
      if (this.started && this.state !== "SLEEPING_IDLE") {
        this.scheduleReconnect(channel);
      }
    });

    ws.on("error", () => {
      // close handler triggers reconnect
    });
  }

  private scheduleReconnect(channel: WsChannelName): void {
    if (this.reconnectTimers.has(channel)) return;
    const attempt = (this.backoffAttempts.get(channel) ?? 0) + 1;
    this.backoffAttempts.set(channel, attempt);
    const delayMs = Math.min(30_000, 1000 * 2 ** (attempt - 1));
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(channel);
      this.connectChannel(channel);
    }, delayMs);
    timer.unref?.();
    this.reconnectTimers.set(channel, timer);
  }

  private pushSetPools(channel: WsChannelName): void {
    const ws = this.sockets.get(channel);
    if (!ws || ws.readyState !== WS_OPEN) return;
    if (!this.confirmedChannels.has(channel)) return;
    if (this.subscribedPools.size === 0) return;

    const identifier = JSON.stringify({ channel });
    const data = JSON.stringify({
      "network_id:pool_addresses": Array.from(this.subscribedPools).map(
        (p) => `solana:${p}`,
      ),
      action: "set_pools",
    });

    ws.send(
      JSON.stringify({
        command: "message",
        identifier,
        data,
      }),
    );
  }

  handleMessage(channel: WsChannelName, rawText: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.type === "ping") {
      return;
    }

    if (parsed.type === "confirm_subscription") {
      this.confirmedChannels.add(channel);
      this.pushSetPools(channel);
      return;
    }

    const msg =
      parsed.message && typeof parsed.message === "object"
        ? (parsed.message as Record<string, unknown>)
        : parsed;

    const poolAddress = String(
      msg.pa ?? msg.pool_address ?? msg.address ?? "unknown_pool",
    );
    if (poolAddress === "unknown_pool" && !msg.c && !msg.vo) {
      return;
    }

    const trigger = this.evaluateTrigger(channel, poolAddress, msg);
    if (trigger) {
      this.emit("trigger", trigger);
    }
  }

  private evaluateTrigger(
    channel: WsChannelName,
    poolAddress: string,
    msg: Record<string, unknown>,
  ): WatchtowerTriggerEvent | null {
    const nowUtc = new Date().toISOString();
    const endpoint = `wss://stream.coingecko.com/v1/${channel}`;

    if (channel === "OnchainPoolStats") {
      const m15Change = Number(msg.pc_15m ?? msg.price_change_15m_pct ?? 0);
      const buys15m = Number(msg.buys_15m ?? msg.b15m ?? 0);
      const sells15m = Number(msg.sells_15m ?? msg.s15m ?? 0);
      const ratio = sells15m > 0 ? buys15m / sells15m : buys15m;
      const isSpike = Math.abs(m15Change) > 8;
      const isImbalance = buys15m + sells15m >= 10 && (ratio >= 4 || ratio <= 0.25);

      const type: WatchtowerTriggerEvent["type"] = isSpike
        ? "PRICE_SPIKE_15M"
        : isImbalance
          ? "IMBALANCE_SPIKE"
          : "TICK";

      const evidence = this.options.evidenceCapture.capture({
        sourceType: "WSS",
        endpoint,
        params: { poolAddress, channel },
        payload: msg,
        fetchedAtUtc: nowUtc,
      });

      return {
        type,
        channel,
        poolAddress,
        summary: isSpike
          ? `15m move ${m15Change.toFixed(2)}% on pool ${poolAddress}`
          : isImbalance
            ? `Orderflow imbalance (${buys15m} buys / ${sells15m} sells) on ${poolAddress}`
            : `Pool stats tick on ${poolAddress}`,
        metrics: {
          price_change_15m_pct: m15Change,
          buys_15m: buys15m,
          sells_15m: sells15m,
        },
        evidence,
        timestampUtc: nowUtc,
      };
    }

    // OnchainTrade (G2)
    const volumeUsd = Number(msg.vo ?? msg.volume_in_usd ?? msg.amount_usd ?? 0);
    const isWhale = volumeUsd >= 25_000;
    const evidence = this.options.evidenceCapture.capture({
      sourceType: "WSS",
      endpoint,
      params: { poolAddress, channel },
      payload: msg,
      fetchedAtUtc: nowUtc,
    });

    return {
      type: isWhale ? "WHALE_TRADE" : "TICK",
      channel,
      poolAddress,
      summary: isWhale
        ? `Whale swap $${volumeUsd.toLocaleString("en-US")} detected on ${poolAddress}`
        : `Trade tick ($${volumeUsd.toFixed(2)}) on ${poolAddress}`,
      metrics: {
        trade_volume_usd: volumeUsd,
        kind: String(msg.ty ?? msg.kind ?? "swap"),
      },
      evidence,
      timestampUtc: nowUtc,
    };
  }
}
