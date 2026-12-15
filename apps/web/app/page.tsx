"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  FileSearch,
  Lock,
  Plug,
  Radio,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import {
  AGENT_API_URL,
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

const PUBLIC_MCP_URL = AGENT_API_URL.includes("localhost")
  ? "https://aegis-solana-agent.fly.dev/mcp"
  : `${AGENT_API_URL}/mcp`;
const PUBLIC_API_BASE = PUBLIC_MCP_URL.replace(/\/mcp$/, "");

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

export default function OverviewPage() {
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
  const [policySavedNotice, setPolicySavedNotice] = useState(false);
  const [mcpTab, setMcpTab] = useState<
    "claude_code" | "json" | "x402" | "stdio"
  >("claude_code");
  const [copiedSnippet, setCopiedSnippet] = useState(false);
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
    setPolicySavedNotice(false);
    setErrorMsg(null);
    try {
      const res = await updatePolicy(policy);
      setPolicy(res.policy);
      setPolicySavedNotice(true);
      setTimeout(() => setPolicySavedNotice(false), 2500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  };

  const selectedToken =
    presets?.presets.tokens.find((t) => t.mint === tokenMintInput) ?? null;

  const mcpSnippets = {
    claude_code: `claude mcp add --transport http aegis-guard ${PUBLIC_MCP_URL}`,
    json: `{
  "mcpServers": {
    "aegis-guard": {
      "url": "${PUBLIC_MCP_URL}"
    }
  }
}`,
    x402: `curl -X POST ${PUBLIC_API_BASE}/v1/x402/verify-swap \\
  -H "Content-Type: application/json" \\
  -H "X-AEGIS-SANDBOX: true" \\
  -d '{"inputMint":"So11111111111111111111111111111111111111112","outputMint":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","amountAtomic":"1000000000"}'`,
    stdio: `{
  "mcpServers": {
    "aegis-guard": {
      "command": "pnpm",
      "args": ["--filter", "agent", "mcp:guard"],
      "cwd": "/path/to/Aegis"
    }
  }
}`,
  } as const;

  const copyActiveSnippet = async () => {
    await navigator.clipboard.writeText(mcpSnippets[mcpTab]);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 1800);
  };

  return (
    <div className="space-y-8">
      {/* 1. Clean Hero Section */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-6 py-8 sm:px-8">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-[#EEF2FF] px-3 py-1 font-mono text-[11px] font-semibold text-[#3730A3]">
          <Sparkles className="h-3 w-3" />
          SOLANA AI SAFETY LAYER • MCP + X402 • POWERED BY COINGECKO
        </span>

        <h1 className="mt-4 max-w-3xl text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
          Stop AI agents from lying about prices — or signing into rug pulls.
        </h1>

        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#475569]">
          Plug Aegis into Claude, ChatGPT, Cursor, or any Solana trading bot in
          one command. It fact-checks every number against live CoinGecko data,
          blocks rug pulls before funds move, and never holds your private keys.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <a
            href="#plug-in-mcp"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Plug className="h-3.5 w-3.5" />
            Plug Into Your Agent (MCP)
            <ArrowRight className="h-3.5 w-3.5" />
          </a>
          <Link
            href="/audit"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#3730A3]" />
            Run 12-Test Judge Proof
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </section>

      {/* 1b. Hosted MCP Quickstart Card */}
      <section
        id="plug-in-mcp"
        className="scroll-mt-20 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#0F172A]">
              <Terminal className="h-4 w-4 text-[#3730A3]" />
              Plug Aegis Into Any AI Agent in 10 Seconds
            </h2>
            <p className="mt-1 text-xs text-[#475569]">
              Works with Claude, ChatGPT, Cursor, Hermes, Grok bots, or custom
              trading scripts — connect once over Streamable HTTP MCP.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 font-mono text-[11px] font-medium text-[#047857]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
            Live Hosted MCP — Zero API Keys Needed
          </span>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "claude_code", label: "Claude Code" },
                    { id: "json", label: "Cursor / Claude / ChatGPT" },
                    { id: "x402", label: "Bot API (x402)" },
                    { id: "stdio", label: "Local Stdio" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMcpTab(tab.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      mcpTab === tab.id
                        ? "border-indigo-300 bg-[#EEF2FF] text-[#3730A3]"
                        : "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:text-[#0F172A]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={copyActiveSnippet}
                className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                <Copy className="h-3 w-3 text-[#3730A3]" />
                {copiedSnippet ? "Copied!" : "Copy"}
              </button>
            </div>

            <pre className="overflow-x-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 font-mono text-xs leading-relaxed text-[#0F172A]">
              {mcpSnippets[mcpTab]}
            </pre>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
              <span>
                Endpoint:{" "}
                <a
                  href={PUBLIC_MCP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-[#3730A3] hover:underline"
                >
                  {PUBLIC_MCP_URL}
                </a>
              </span>
              <a
                href="#quick-check"
                className="font-medium text-[#3730A3] hover:underline"
              >
                Try tools interactively below &darr;
              </a>
            </div>
          </div>

          <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 lg:col-span-5">
            <div className="text-xs font-semibold text-[#0F172A]">
              3 Safety Tools Your Agent Gains Instantly
            </div>
            <div className="space-y-2 text-xs">
              <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-2.5">
                <div className="font-mono text-[11px] font-semibold text-[#3730A3]">
                  inspect_solana_token
                </div>
                <p className="mt-0.5 text-[11px] text-[#475569]">
                  Scores any Solana token for rug risk (live price, mint/freeze
                  authority, top-10 whales, GT Score).
                </p>
              </div>
              <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-2.5">
                <div className="font-mono text-[11px] font-semibold text-[#3730A3]">
                  verify_solana_swap
                </div>
                <p className="mt-0.5 text-[11px] text-[#475569]">
                  Checks Jupiter v2 vs CoinGecko oracle &amp; token traps &rarr;
                  Ed25519-signed ALLOW | WARN | BLOCK.
                </p>
              </div>
              <div className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] p-2.5">
                <div className="font-mono text-[11px] font-semibold text-[#3730A3]">
                  verify_proof_bundle
                </div>
                <p className="mt-0.5 text-[11px] text-[#475569]">
                  Offline cryptographic proof check so zero numbers are
                  hallucinated.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. At-a-Glance Comparison: Why Aegis Matters */}
      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-red-200/80 bg-red-50/40 p-5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#DC2626]">
            <XCircle className="h-4 w-4" />
            Without Aegis
          </div>
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[#0F172A]">
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#DC2626]" />
              <span>
                AI agents hallucinate fake losses (like a made-up $42.5M crash)
                during panic.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#DC2626]" />
              <span>
                Trading bots blind-sign spoofed prices, honeypots, and draining
                pools.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#DC2626]" />
              <span>
                Giving an AI private keys means one bug can empty a treasury.
              </span>
            </li>
          </ul>
        </div>

        <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#047857]">
            <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
            With Aegis
          </div>
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[#0F172A]">
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981]" />
              <span>
                Every number is checked against live CoinGecko data; fake claims
                are struck out automatically.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981]" />
              <span>
                Every swap is screened in real time — risky trades get a signed{" "}
                <code className="rounded bg-[#FFFFFF] px-1 py-0.5 font-mono text-[11px] font-semibold text-[#DC2626]">
                  BLOCK
                </code>{" "}
                before execution.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981]" />
              <span>
                Your keys stay in your multisig — Aegis only stages small,
                human-approved exits.
              </span>
            </li>
          </ul>
        </div>
      </section>

      {/* 3. Simple 3-Step Visual Flow: How It Works */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F172A]">
            How Aegis Works in 3 Steps
          </h2>
          <span className="text-xs text-[#64748B]">
            Click any step to try the live demo
          </span>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-5">
            <div>
              <div className="flex items-center justify-between">
                <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                  Step 1
                </span>
                <FileSearch className="h-4 w-4 text-[#3730A3]" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">
                Catch AI Lies
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#475569]">
                Fact-checks market reports against live CoinGecko feeds and
                blocks any invented number.
              </p>
            </div>
            <Link
              href="/incidents"
              className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
            >
              Try $42.5M Lie Detector
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-5">
            <div>
              <div className="flex items-center justify-between">
                <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                  Step 2
                </span>
                <Shield className="h-4 w-4 text-[#3730A3]" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">
                Block Bad Swaps
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#475569]">
                Screens trades for other AI bots via x402 &amp; MCP and stops
                spoofed prices or token traps.
              </p>
            </div>
            <Link
              href="/firewall"
              className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
            >
              Watch Rogue Bot Stopped
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-5">
            <div>
              <div className="flex items-center justify-between">
                <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#3730A3]">
                  Step 3
                </span>
                <Lock className="h-4 w-4 text-[#3730A3]" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">
                Stage Safe Exits
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#475569]">
                Splits large treasury exits into &le;2% pool chunks for Squads
                v4 human multisig approval.
              </p>
            </div>
            <Link
              href="/proposals"
              className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[#3730A3] hover:underline"
            >
              View Safe Exit Queue
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </section>

      {/* 4. Compact On-Chain Proof Strip */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <Link
            href="/audit"
            className="inline-flex items-center gap-1.5 font-medium text-[#047857] hover:underline"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-[#10B981]" />
            12/12 Attack Tests Passing
          </Link>
          <span className="text-[#CBD5E1]">•</span>
          <span className="font-medium text-[#0F172A]">
            0 Uncited Numbers Allowed
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-[11px] text-[#64748B]">Solana Devnet:</span>
          <a
            href={DEVNET_MULTISIG_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[#3730A3] hover:underline"
          >
            Squads Multisig
            <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={DEVNET_PROPOSAL_TX_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[#3730A3] hover:underline"
          >
            Proposal #1
            <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={DEVNET_MEMO_ANCHOR_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[#3730A3] hover:underline"
          >
            Merkle Proof Anchor
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </section>

      {/* 5. Simplified Live Sandbox + Collapsible Technical Drawers */}
      <section id="quick-check" className="scroll-mt-20 space-y-4">
        {errorMsg && (
          <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-[#DC2626]">
            {errorMsg}
          </div>
        )}

        {/* Primary Card: Try a Live Solana Safety Check */}
        <div className="space-y-5 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-[#0F172A]">
                <Search className="h-4 w-4 text-[#3730A3]" />
                Try a Live Solana Safety Check
              </h2>
              <p className="mt-1 text-xs text-[#475569]">
                Pick a popular Solana token below to run an instant live rug
                scan or evaluate a sample treasury against risk limits.
              </p>
            </div>
            <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-medium text-[#475569]">
              Live CoinGecko + Solana RPC
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#475569]">
                Choose a Solana token preset:
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {presets ? (
                  presets.presets.tokens.map((tok) => {
                    const isSelected = tok.mint === tokenMintInput;
                    return (
                      <button
                        key={tok.mint}
                        type="button"
                        onClick={() => {
                          setTokenMintInput(tok.mint);
                          setPoolInput(tok.poolAddress);
                        }}
                        className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
                          isSelected
                            ? "border-indigo-300 bg-[#EEF2FF] text-[#3730A3]"
                            : "border-[#E2E8F0] bg-[#FFFFFF] text-[#0F172A] hover:bg-[#F1F5F9]"
                        }`}
                      >
                        {tok.symbol}
                      </button>
                    );
                  })
                ) : (
                  <span className="text-xs text-[#64748B]">
                    Loading presets…
                  </span>
                )}
              </div>
              {selectedToken && (
                <div className="text-[11px] text-[#64748B]">
                  Selected:{" "}
                  <span className="font-medium text-[#0F172A]">
                    {selectedToken.label}
                  </span>{" "}
                  — {selectedToken.notes}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleTokenRadar}
                disabled={loadingRadar || !tokenMintInput}
                className="rounded-md bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {loadingRadar ? "Scanning Token…" : "Check Token Safety"}
              </button>
              <button
                type="button"
                onClick={handleEvaluate}
                disabled={loadingEval || !walletInput}
                className="rounded-md border border-indigo-200 bg-[#EEF2FF] px-4 py-2 text-xs font-medium text-[#3730A3] hover:bg-indigo-100 disabled:opacity-50"
              >
                {loadingEval ? "Checking Treasury…" : "Check Treasury Health"}
              </button>
            </div>
          </div>

          {radarResult && (
            <div className="space-y-3 border-t border-[#E2E8F0] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Token Safety Report
                  </span>
                  <span className="ml-2 font-mono text-[11px] text-[#64748B]">
                    {radarResult.mintAddress.slice(0, 6)}…
                    {radarResult.mintAddress.slice(-6)}
                  </span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    radarResult.riskGrade === "LOW"
                      ? "border border-emerald-200 bg-emerald-50 text-[#047857]"
                      : radarResult.riskGrade === "MEDIUM"
                        ? "border border-amber-200 bg-amber-50 text-amber-800"
                        : radarResult.riskGrade === "UNVERIFIED"
                          ? "border border-slate-300 bg-slate-100 text-slate-700"
                          : "border border-red-200 bg-red-50 text-[#DC2626]"
                  }`}
                >
                  {radarResult.riskGrade === "UNVERIFIED"
                    ? "UNVERIFIED: not enough live data"
                    : `RISK ${radarResult.riskScore}/100 (${radarResult.riskGrade})`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">Live Price</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {radarResult.priceUsd !== null
                      ? `$${radarResult.priceUsd}`
                      : "N/A"}
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Mint Authority
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {radarResult.mintAuthorityActive === null
                      ? "Unknown"
                      : radarResult.mintAuthorityActive
                        ? "ACTIVE (RISK)"
                        : "Revoked"}
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Top-10 Holders
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {radarResult.top10HolderPct !== null
                      ? `${radarResult.top10HolderPct.toFixed(2)}%`
                      : "N/A"}
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">GT Score</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {radarResult.gtScore !== null ? radarResult.gtScore : "N/A"}
                  </div>
                </div>
              </div>

              <details className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
                <summary className="cursor-pointer font-medium text-[#3730A3]">
                  Technical Evidence Trace ({radarResult.provenance.length}{" "}
                  steps) • Proof {radarResult.proofBundle.bundleId}
                </summary>
                <div className="mt-2">
                  <ProvenanceTrace steps={radarResult.provenance} />
                </div>
              </details>
            </div>
          )}

          {evalResult && (
            <div className="space-y-3 border-t border-[#E2E8F0] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">
                  Treasury Health Summary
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
                    : `${evalResult.breaches.length} RISK ALERT(S)`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Total Treasury
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    $
                    {evalResult.summary.totalTreasuryUsd.toLocaleString("en-US")}
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Stablecoin Runway
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.summary.runwayMonths.toFixed(2)} mo
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Top Exposure ({evalResult.summary.topAssetSymbol})
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.summary.topAssetExposurePct.toFixed(2)}%
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#64748B]">
                    Safe Exit Split (&le;2% depth)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                    {evalResult.twapPlan.trancheCount} chunk(s)
                  </div>
                </div>
              </div>

              {evalResult.breaches.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-[#DC2626]">
                  {evalResult.breaches.map((b, i) => (
                    <div key={i}>
                      • <strong>{b.type}:</strong> {b.message}
                    </div>
                  ))}
                </div>
              )}

              {evalResult.benchmark && (
                <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
                  <div className="font-medium text-[#0F172A]">
                    Public Treasury Benchmark (CoinGecko{" "}
                    <code>
                      /companies/public_treasury/
                      {evalResult.benchmark.coinIdUsed}
                    </code>
                    )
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
        </div>

        {/* Collapsible Drawer 1: Advanced Custom Addresses & Risk Policy Rules */}
        <details className="group rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-3.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]">
            <span className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-[#3730A3]" />
              Advanced: Custom Addresses &amp; Risk Policy Rules
            </span>
            <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
          </summary>

          <div className="grid gap-6 border-t border-[#E2E8F0] p-5 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-7">
              <div className="text-xs font-semibold text-[#0F172A]">
                Custom Solana Addresses
              </div>
              <p className="text-xs text-[#64748B]">
                Paste any Solana treasury wallet, liquidity pool, or SPL token
                mint to test with the buttons above.
              </p>
              <div className="space-y-2.5 text-xs">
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
                    Pool Address (Optional)
                  </label>
                  <input
                    type="text"
                    value={poolInput}
                    onChange={(e) => setPoolInput(e.target.value)}
                    placeholder="Solana pool address..."
                    className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                    Token Mint Address (Token Safety Check)
                  </label>
                  <input
                    type="text"
                    value={tokenMintInput}
                    onChange={(e) => setTokenMintInput(e.target.value)}
                    placeholder="Solana SPL mint address..."
                    className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3 border-t border-[#E2E8F0] pt-4 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
              <div className="text-xs font-semibold text-[#0F172A]">
                Treasury Risk Policy
              </div>
              {policy ? (
                <div className="space-y-2.5 text-xs">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                        Max Single-Asset (%)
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
                        Min Runway (Months)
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
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                        Monthly Burn (USD)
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
                        Max Pool Depth (&le;2%)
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
                  </div>
                  <label className="flex items-center gap-2 pt-1 text-xs text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={policy.blockOnLpDrain}
                      onChange={(e) =>
                        setPolicy({
                          ...policy,
                          blockOnLpDrain: e.target.checked,
                        })
                      }
                    />
                    <span>
                      Block &amp; stage exit on PumpSwap/Meteora LP drain
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={handleSavePolicy}
                    disabled={savingPolicy}
                    className="w-full rounded-md bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {savingPolicy
                      ? "Saving…"
                      : policySavedNotice
                        ? "Policy Saved!"
                        : "Save Policy"}
                  </button>
                </div>
              ) : (
                <div className="text-xs text-[#64748B]">Loading policy…</div>
              )}
            </div>
          </div>
        </details>

        {/* Collapsible Drawer 2: Live Telemetry CoinGecko Real-Time Pool Stream */}
        <details className="group rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-3.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]">
            <span className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#10B981]" />
              Live Telemetry: CoinGecko Real-Time Pool Stream
            </span>
            <span className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#475569]">
                <Radio className="h-3 w-3 text-[#10B981]" />
                {streamStatus} • {streamEvents.length} events
              </span>
              <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
            </span>
          </summary>

          <div className="border-t border-[#E2E8F0] p-4">
            <p className="mb-3 text-xs text-[#475569]">
              Monitors Solana pools over CoinGecko WebSockets (WSS G5
              OnchainPoolStats + G2 OnchainTrade, max 2 sockets + 15m idle
              sleep) for &gt;8% 15m drops, liquidity drains, and &ge;$25k whale
              swaps.
            </p>
            {streamEvents.length === 0 ? (
              <div className="rounded-md border border-dashed border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
                Stream connected ({streamStatus}). Live pool alerts and whale
                swaps appear here automatically as pools emit events.
              </div>
            ) : (
              <div className="space-y-1.5">
                {streamEvents.map((ev, i) => (
                  <div
                    key={`${ev.timestampUtc}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs"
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
        </details>
      </section>
    </div>
  );
}
