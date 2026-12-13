"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Lock,
  Radio,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
} from "lucide-react";
import {
  evaluateWatchtower,
  getPresets,
  getWatchtowerStreamUrl,
  inspectToken,
  updatePolicy,
  type PolicyEvaluationResponse,
  type PresetsResponse,
  type TokenRadarResponse,
  type TreasuryPolicy,
} from "@/lib/api";
import { ProvenanceTrace } from "@/components/ProvenanceTrace";

const DEVNET_MULTISIG_URL =
  "https://explorer.solana.com/address/8mVPYm3RQRrdqGHETrKwvZ9JNpU1UgF2PBocUAEER5cp?cluster=devnet";
const DEVNET_PROPOSAL_TX_URL =
  "https://explorer.solana.com/tx/5V8k7azXJzkLMbDpqtqpFoaMxTQKzqNZjT5f4yxZdoMmRmknNAn5w12qsQuvFJdvfJT2Bk6vMtJsfKBP9Jci8ATW?cluster=devnet";
const DEVNET_MEMO_ANCHOR_URL =
  "https://explorer.solana.com/tx/2RJ9uRwJMQxvmwoEFj3AvzihE1vvy8dwoRbGLRrAnp5g8gfTRYiXFyCQX3tF8wB5VFt8bHWetf6MzzdzKUfgzD3K?cluster=devnet";

interface StreamEventItem {
  type: string;
  channel?: string;
  poolAddress?: string;
  summary: string;
  timestampUtc: string;
}

export default function WatchtowerPage() {
  const [presets, setPresets] = useState<PresetsResponse | null>(null);
  const [policy, setPolicy] = useState<TreasuryPolicy | null>(null);
  const [walletInput, setWalletInput] = useState("");
  const [tokenMintInput, setTokenMintInput] = useState("");
  const [poolInput, setPoolInput] = useState("");

  const [evalResult, setEvalResult] =
    useState<PolicyEvaluationResponse | null>(null);
  const [radarResult, setRadarResult] = useState<TokenRadarResponse | null>(
    null,
  );
  const [streamEvents, setStreamEvents] = useState<StreamEventItem[]>([]);
  const [streamStatus, setStreamStatus] = useState<string>("Connecting");
  const [loadingEval, setLoadingEval] = useState(false);
  const [loadingRadar, setLoadingRadar] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    getPresets()
      .then((res) => {
        setPresets(res);
        setPolicy(res.policy);
        if (res.presets.wallets[0]) {
          setWalletInput(res.presets.wallets[0].address);
        }
        if (res.presets.tokens[0]) {
          setTokenMintInput(res.presets.tokens[0].mint);
          setPoolInput(res.presets.tokens[0].poolAddress);
        }
      })
      .catch(() => {
        // agent might still be booting
      });
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource(getWatchtowerStreamUrl());
      es.addEventListener("status", (e) => {
        const data = JSON.parse((e as MessageEvent).data) as {
          wsQuota: { state: string };
          recentEvents: StreamEventItem[];
        };
        setStreamStatus(data.wsQuota.state);
        if (Array.isArray(data.recentEvents)) {
          setStreamEvents(data.recentEvents);
        }
      });
      es.addEventListener("trigger", (e) => {
        const ev = JSON.parse((e as MessageEvent).data) as StreamEventItem;
        setStreamEvents((prev) => [ev, ...prev].slice(0, 20));
      });
      es.addEventListener("heartbeat", (e) => {
        const data = JSON.parse((e as MessageEvent).data) as {
          wsQuota: { state: string };
        };
        setStreamStatus(data.wsQuota.state);
      });
      es.onerror = () => setStreamStatus("Reconnecting");
    } catch {
      setStreamStatus("Offline");
    }
    return () => {
      es?.close();
    };
  }, []);

  const handleEvaluate = async () => {
    setErrorMsg(null);
    setLoadingEval(true);
    try {
      const res = await evaluateWatchtower({
        walletAddress: walletInput.trim(),
        poolAddress: poolInput.trim() || undefined,
      });
      setEvalResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingEval(false);
    }
  };

  const handleTokenRadar = async () => {
    if (!tokenMintInput.trim()) return;
    setErrorMsg(null);
    setLoadingRadar(true);
    try {
      const res = await inspectToken({
        mintAddress: tokenMintInput.trim(),
        poolAddress: poolInput.trim() || undefined,
      });
      setRadarResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingRadar(false);
    }
  };

  const handleSavePolicy = async () => {
    if (!policy) return;
    setSavingPolicy(true);
    setErrorMsg(null);
    try {
      const res = await updatePolicy(policy);
      setPolicy(res.policy);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Hero Overview Card ("What Aegis Does") */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-[#EEF2FF] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
            <Sparkles className="h-3 w-3" />
            SOLANA TREASURY SECURITY • ZERO-HALLUCINATION ENGINE • COINGECKO PRO
          </span>
        </div>

        <div className="mt-3 max-w-4xl">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            The AI Bodyguard &amp; Lie Detector for Solana Treasuries &amp;
            Trading Agents
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#475569]">
            Autonomous treasury bots fail in two ways: hallucinating fake
            market numbers during volatility and blind-signing into rug pulls.
            Aegis grounds every financial decision in live CoinGecko market and
            onchain data, rejects uncited LLM claims with SHA-256 + Ed25519
            Merkle proofs, blocks unsafe bot trades via{" "}
            <code className="rounded bg-[#F8FAFC] px-1 py-0.5 font-mono text-xs text-[#0F172A]">
              x402
            </code>{" "}
            and MCP, and stages non-custodial Squads v4 multisig proposals for
            human sign-off.
          </p>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <Link
            href="/audit"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Run 12-Scenario Judge Proof
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/incidents"
            className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-[#EEF2FF] px-3.5 py-2 text-xs font-medium text-[#3730A3] hover:bg-indigo-100"
          >
            <FileSearch className="h-3.5 w-3.5" />
            Try $42.5M Lie Detector
          </Link>
          <Link
            href="/firewall"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
          >
            <Shield className="h-3.5 w-3.5 text-[#3730A3]" />
            Watch Rogue Bot Blocked
          </Link>
        </div>

        <div className="mt-5 grid gap-3 border-t border-[#E2E8F0] pt-4 md:grid-cols-3">
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
              <FileSearch className="h-3.5 w-3.5 text-[#3730A3]" />
              Zero Hallucinations (Citation Gate)
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Every dollar, %, and bps claim is bound to a SHA-256 CoinGecko
              JSONPath. Uncited or altered figures are red-lined and blocked.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
              <Shield className="h-3.5 w-3.5 text-[#3730A3]" />
              Pre-Trade Bouncer (x402 + MCP)
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              External AI bots pay $0.005 USDC (x402) or call{" "}
              <code className="font-mono text-[11px]">aegis-guard-mcp</code>{" "}
              for a signed ALLOW | WARN | BLOCK verdict before swapping.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
              <Lock className="h-3.5 w-3.5 text-[#3730A3]" />
              Non-Custodial Defense (Squads v4)
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Never holds treasury private keys. Stages simulated multisig exits
              split into &le;2% pool-depth TWAP tranches for human sign-off.
            </p>
          </div>
        </div>
      </section>

      {/* 2. 4-Step Interactive Pipeline */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col justify-between rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div>
            <div className="flex items-center justify-between">
              <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                01 · Watch
              </span>
              <Activity className="h-4 w-4 text-[#10B981]" />
            </div>
            <h2 className="mt-2.5 text-sm font-semibold text-[#0F172A]">
              Watchtower
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Live CoinGecko WebSocket pool monitoring (G5/G2), wallet
              concentration &amp; runway checks, and SPL token rug radar.
            </p>
          </div>
          <a
            href="#live-watchtower"
            className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
          >
            Try live scanner below
            <ArrowRight className="h-3 w-3" />
          </a>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div>
            <div className="flex items-center justify-between">
              <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                02 · Prove
              </span>
              <FileSearch className="h-4 w-4 text-[#3730A3]" />
            </div>
            <h2 className="mt-2.5 text-sm font-semibold text-[#0F172A]">
              Incidents
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Investigates sudden pool drops with CoinGecko news/insights and
              catches fabricated LLM figures (like a fake $42.5M loss) in real
              time.
            </p>
          </div>
          <Link
            href="/incidents"
            className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
          >
            Open Lie Detector
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div>
            <div className="flex items-center justify-between">
              <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                03 · Verify
              </span>
              <Shield className="h-4 w-4 text-[#3730A3]" />
            </div>
            <h2 className="mt-2.5 text-sm font-semibold text-[#0F172A]">
              Trade Firewall
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Guards autonomous bots via x402 micropayments &amp; MCP using
              Jupiter Swap V2 quotes, Solana RPC authority checks, and Ed25519
              verdicts.
            </p>
          </div>
          <Link
            href="/firewall"
            className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
          >
            Run Rogue Bot Demo
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <div>
            <div className="flex items-center justify-between">
              <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                04 · Defend
              </span>
              <Lock className="h-4 w-4 text-[#3730A3]" />
            </div>
            <h2 className="mt-2.5 text-sm font-semibold text-[#0F172A]">
              Proposals &amp; Audit
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Builds simulated Squads v4 multisig proposals (&le;2% depth TWAP)
              and exports offline-verifiable .aegis-proof.json bundles.
            </p>
          </div>
          <div className="mt-3 flex items-center gap-3">
            <Link
              href="/proposals"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
            >
              Proposals
              <ArrowRight className="h-3 w-3" />
            </Link>
            <Link
              href="/audit"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
            >
              12/12 Audit
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </section>

      {/* 3. Live Solana Devnet Receipts Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-[#FFFFFF] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#047857]">
            <CheckCircle2 className="h-3 w-3 text-[#10B981]" />
            VERIFIED ON SOLANA DEVNET
          </span>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            <a
              href={DEVNET_MULTISIG_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[#047857] hover:underline"
            >
              Squads v4 Multisig (8mVPYm…R5cp)
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="text-emerald-300">•</span>
            <a
              href={DEVNET_PROPOSAL_TX_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[#047857] hover:underline"
            >
              Proposal #1 Tx (5V8k7a…8ATW)
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="text-emerald-300">•</span>
            <a
              href={DEVNET_MEMO_ANCHOR_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[#047857] hover:underline"
            >
              12/12 Audit Merkle Anchor (2RJ9uR…zD3K)
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
        <span className="font-mono text-[11px] text-[#047857]">
          Offline check: <code>pnpm verify:proof</code>
        </span>
      </section>

      <div
        id="live-watchtower"
        className="flex scroll-mt-20 flex-wrap items-center justify-between gap-4 pt-2"
      >
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#0F172A]">
            Live Watchtower Console
          </h2>
          <p className="mt-0.5 text-xs text-[#475569]">
            Live Solana vault policy monitoring, public-treasury benchmarking,
            long-tail token radar, and CoinGecko WSS streams (max 2 sockets +
            15m idle sleep).
          </p>
        </div>

        {presets && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-[#64748B]">
              Mainnet Presets:
            </span>
            {presets.presets.tokens.map((tok) => (
              <button
                key={tok.mint}
                type="button"
                onClick={() => {
                  setTokenMintInput(tok.mint);
                  setPoolInput(tok.poolAddress);
                }}
                className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#EEF2FF] hover:text-[#3730A3]"
              >
                {tok.symbol}
              </button>
            ))}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {/* Inspect Any Solana Wallet / Token Mint / Pool */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4 lg:col-span-8">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
                <Search className="h-4 w-4 text-[#3730A3]" />
                Inspect Any Solana Wallet, Pool, or Long-Tail Token
              </h2>
              <span className="font-mono text-[11px] text-[#64748B]">
                100% CoinGecko + Solana RPC grounded
              </span>
            </div>
            <p className="text-xs text-[#475569]">
              <strong>Evaluate Treasury Policy</strong> checks vault balance,
              stablecoin runway, and public-treasury benchmarks;{" "}
              <strong>Run Token Radar</strong> scores rug risk using mint/freeze
              authorities, holder concentration, and GT Score.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                Solana Treasury / Wallet Address
              </label>
              <input
                type="text"
                value={walletInput}
                onChange={(e) => setWalletInput(e.target.value)}
                placeholder="Solana wallet address..."
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                Pool Address (Optional / PumpSwap / Meteora / Raydium)
              </label>
              <input
                type="text"
                value={poolInput}
                onChange={(e) => setPoolInput(e.target.value)}
                placeholder="Solana pool address..."
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[240px] flex-1">
              <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                Long-Tail Token Mint Address (Token Radar)
              </label>
              <input
                type="text"
                value={tokenMintInput}
                onChange={(e) => setTokenMintInput(e.target.value)}
                placeholder="Solana SPL mint address..."
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleEvaluate}
              disabled={loadingEval}
              className="rounded-md bg-[#0F172A] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loadingEval ? "Evaluating…" : "Evaluate Treasury Policy"}
            </button>
            <button
              type="button"
              onClick={handleTokenRadar}
              disabled={loadingRadar}
              className="rounded-md border border-indigo-200 bg-[#EEF2FF] px-3.5 py-1.5 text-xs font-medium text-[#3730A3] hover:bg-indigo-100 disabled:opacity-50"
            >
              {loadingRadar ? "Scanning Mint…" : "Run Token Radar"}
            </button>
          </div>

          {evalResult && (
            <div className="mt-4 space-y-3 border-t border-[#E2E8F0] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">
                  Treasury Evaluation Summary
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    evalResult.healthy
                      ? "border border-emerald-200 bg-emerald-50 text-[#047857]"
                      : "border border-red-200 bg-red-50 text-[#DC2626]"
                  }`}
                >
                  {evalResult.healthy ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <AlertTriangle className="h-3 w-3" />
                  )}
                  {evalResult.healthy
                    ? "POLICY HEALTHY"
                    : `${evalResult.breaches.length} BREACH(ES)`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">
                    Total Treasury
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    ${evalResult.summary.totalTreasuryUsd.toLocaleString("en-US")}
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">
                    Stablecoin Runway
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.summary.runwayMonths.toFixed(2)} mo
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">
                    Top Exposure ({evalResult.summary.topAssetSymbol})
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.summary.topAssetExposurePct.toFixed(2)}%
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">
                    TWAP Exit Plan (&le;2% depth)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.twapPlan.trancheCount} tranche(s)
                  </div>
                </div>
              </div>

              {evalResult.breaches.length > 0 && (
                <div className="rounded border border-red-200 bg-red-50 p-2.5 text-xs text-[#DC2626]">
                  {evalResult.breaches.map((b, i) => (
                    <div key={i}>
                      • <strong>{b.type}:</strong> {b.message}
                    </div>
                  ))}
                </div>
              )}

              {evalResult.benchmark && (
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
                  <div className="font-medium text-[#0F172A]">
                    Public Treasury Benchmark (CoinGecko{" "}
                    <code>/companies/public_treasury/{evalResult.benchmark.coinIdUsed}</code>)
                  </div>
                  <div className="mt-1 text-[#475569]">
                    Tracked public entities:{" "}
                    <span className="font-mono font-medium">
                      {evalResult.benchmark.companyCount}
                    </span>
                    {evalResult.benchmark.totalHoldingsUsd !== null && (
                      <>
                        {" "}
                        • Aggregate holdings:{" "}
                        <span className="font-mono font-medium">
                          $
                          {evalResult.benchmark.totalHoldingsUsd.toLocaleString(
                            "en-US",
                          )}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {radarResult && (
            <div className="mt-4 space-y-3 border-t border-[#E2E8F0] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Token Radar Assessment
                  </span>
                  <span className="ml-2 font-mono text-[11px] text-[#64748B]">
                    {radarResult.mintAddress}
                  </span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    radarResult.riskGrade === "LOW"
                      ? "border border-emerald-200 bg-emerald-50 text-[#047857]"
                      : radarResult.riskGrade === "MEDIUM"
                        ? "border border-amber-200 bg-amber-50 text-amber-800"
                        : "border border-red-200 bg-red-50 text-[#DC2626]"
                  }`}
                >
                  RISK {radarResult.riskScore}/100 ({radarResult.riskGrade})
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">Oracle Price</div>
                  <div className="font-mono font-semibold">
                    {radarResult.priceUsd !== null
                      ? `$${radarResult.priceUsd}`
                      : "N/A"}
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">Mint Authority</div>
                  <div className="font-mono font-semibold">
                    {radarResult.mintAuthorityActive === null
                      ? "Unknown"
                      : radarResult.mintAuthorityActive
                        ? "ACTIVE (RISK)"
                        : "Revoked"}
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">
                    Top-10 Holders
                  </div>
                  <div className="font-mono font-semibold">
                    {radarResult.top10HolderPct !== null
                      ? `${radarResult.top10HolderPct.toFixed(2)}%`
                      : "N/A"}
                  </div>
                </div>
                <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="text-[11px] text-[#64748B]">GT Score</div>
                  <div className="font-mono font-semibold">
                    {radarResult.gtScore !== null ? radarResult.gtScore : "N/A"}
                  </div>
                </div>
              </div>

              <details className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
                <summary className="cursor-pointer font-medium text-[#3730A3]">
                  Glass-Box Provenance Trace ({radarResult.provenance.length}{" "}
                  steps) • Proof {radarResult.proofBundle.bundleId}
                </summary>
                <div className="mt-2">
                  <ProvenanceTrace steps={radarResult.provenance} />
                </div>
              </details>
            </div>
          )}
        </div>

        {/* Policy Editor */}
        <div className="space-y-3 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4 lg:col-span-4">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
                <Sliders className="h-4 w-4 text-[#3730A3]" />
                Treasury Risk Policy
              </h2>
            </div>
            <p className="text-xs text-[#475569]">
              Guardrails that trigger breach alerts and cap automated TWAP exit
              tranches per pool.
            </p>
          </div>

          {policy ? (
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Max Single-Asset Concentration (%)
                </label>
                <input
                  type="number"
                  value={policy.maxSingleAssetPct}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      maxSingleAssetPct: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Min Stablecoin Runway (Months)
                </label>
                <input
                  type="number"
                  value={policy.minStablecoinRunwayMonths}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      minStablecoinRunwayMonths: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Monthly Burn Rate (USD)
                </label>
                <input
                  type="number"
                  value={policy.monthlyBurnUsd}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      monthlyBurnUsd: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Max Rebalance Pool Depth (% &le; 2%)
                </label>
                <input
                  type="number"
                  step="0.5"
                  max={2}
                  min={0.1}
                  value={policy.maxPoolDepthPct}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      maxPoolDepthPct: Math.min(2, Number(e.target.value)),
                    })
                  }
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono tabular-nums"
                />
              </div>
              <label className="flex items-center gap-2 pt-1 text-xs text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={policy.blockOnLpDrain}
                  onChange={(e) =>
                    setPolicy({ ...policy, blockOnLpDrain: e.target.checked })
                  }
                />
                <span>Block &amp; stage exit on PumpSwap/Meteora LP drain</span>
              </label>
              <button
                type="button"
                onClick={handleSavePolicy}
                disabled={savingPolicy}
                className="w-full rounded-md bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingPolicy ? "Saving…" : "Save Policy"}
              </button>
            </div>
          ) : (
            <div className="text-xs text-[#64748B]">Loading policy…</div>
          )}
        </div>
      </div>

      {/* Live Watchtower SSE Stream */}
      <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
        <div className="mb-3 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
              <Activity className="h-4 w-4 text-[#10B981]" />
              Live Watchtower Event Stream (WSS G5 OnchainPoolStats + G2
              OnchainTrade)
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 font-mono text-[11px] text-[#475569]">
              <Radio className="h-3 w-3 text-[#10B981]" />
              {streamStatus}
            </span>
          </div>
          <p className="text-xs text-[#475569]">
            Streams real-time alerts from CoinGecko WebSockets whenever watched
            Solana pools suffer sharp 15-minute drops, liquidity drains, or
            &ge;$25k whale swaps.
          </p>
        </div>

        {streamEvents.length === 0 ? (
          <div className="rounded-md border border-dashed border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
            SSE stream connected. Live CoinGecko WebSocket triggers (&gt;8% 15m
            moves, orderflow imbalances, whale swaps &ge; $25k) appear here
            when active pools emit events.
          </div>
        ) : (
          <div className="space-y-1.5">
            {streamEvents.map((ev, i) => (
              <div
                key={`${ev.timestampUtc}-${i}`}
                className="flex items-center justify-between rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#3730A3]">
                    {ev.type}
                  </span>
                  <span className="text-[#0F172A]">{ev.summary}</span>
                </div>
                <span className="font-mono text-[11px] text-[#64748B]">
                  {ev.timestampUtc}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
