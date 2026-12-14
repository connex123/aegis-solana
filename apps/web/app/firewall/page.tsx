"use client";

import { useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Copy,
  Shield,
  ShieldX,
  Zap,
} from "lucide-react";
import {
  AGENT_API_URL,
  runRogueDemo,
  verifySwapX402,
  type RogueDemoResponse,
  type SwapVerifyResponse,
} from "@/lib/api";
import { ProvenanceTrace } from "@/components/ProvenanceTrace";
import { ProofVerifierModal } from "@/components/ProofVerifierModal";

const PUBLIC_MCP_URL = AGENT_API_URL.includes("localhost")
  ? "https://aegis-solana-agent.fly.dev/mcp"
  : `${AGENT_API_URL}/mcp`;

const HOSTED_CLAUDE_CMD = `claude mcp add --transport http aegis-guard ${PUBLIC_MCP_URL}`;

const MCP_SNIPPET = `{
  "mcpServers": {
    "aegis-guard": {
      "url": "${PUBLIC_MCP_URL}"
    }
  }
}`;

const MCP_STDIO_SNIPPET = `{
  "mcpServers": {
    "aegis-guard": {
      "command": "pnpm",
      "args": ["--filter", "agent", "mcp:guard"],
      "cwd": "/path/to/Aegis"
    }
  }
}`;

export default function FirewallPage() {
  const [inputMint, setInputMint] = useState(
    "So11111111111111111111111111111111111111112",
  );
  const [outputMint, setOutputMint] = useState(
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  );
  const [amountAtomic, setAmountAtomic] = useState("1000000000");
  const [maxDeviationBps, setMaxDeviationBps] = useState(150);
  const [sandboxMode, setSandboxMode] = useState(true);

  const [httpStatus, setHttpStatus] = useState<number | null>(null);
  const [swapResult, setSwapResult] = useState<SwapVerifyResponse | null>(null);
  const [challengeData, setChallengeData] = useState<unknown>(null);
  const [rogueResult, setRogueResult] = useState<RogueDemoResponse | null>(
    null,
  );
  const [loadingVerify, setLoadingVerify] = useState(false);
  const [loadingRogue, setLoadingRogue] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [showProofModal, setShowProofModal] = useState(false);

  const handleVerifySwap = async () => {
    setLoadingVerify(true);
    setChallengeData(null);
    setSwapResult(null);
    try {
      const res = await verifySwapX402(
        {
          inputMint: inputMint.trim(),
          outputMint: outputMint.trim(),
          amountAtomic: amountAtomic.trim(),
          maxDeviationBps,
        },
        { sandbox: sandboxMode },
      );
      setHttpStatus(res.status);
      if (res.status === 402) {
        setChallengeData(res.data);
      } else {
        setSwapResult(res.data as SwapVerifyResponse);
      }
    } finally {
      setLoadingVerify(false);
    }
  };

  const handleRogueDemo = async (
    scenario: "quote_spoof" | "mint_honeypot",
  ) => {
    setLoadingRogue(true);
    try {
      const res = await runRogueDemo(scenario);
      setRogueResult(res);
    } finally {
      setLoadingRogue(false);
    }
  };

  const copyMcp = async () => {
    await navigator.clipboard.writeText(MCP_SNIPPET);
    setCopiedMcp(true);
    setTimeout(() => setCopiedMcp(false), 1800);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[#0F172A]">
          Trade Guard
        </h1>
        <p className="mt-0.5 text-xs text-[#475569]">
          Pre-trade firewall for autonomous Solana bots. Screens swaps against
          live CoinGecko prices, Jupiter quotes, and token traps before funds
          move.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left Column (Primary Showcase): 1-Click Rogue Bot Demo */}
        <div className="space-y-4 lg:col-span-6">
          <div className="space-y-3 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
                <Bot className="h-4 w-4 text-[#DC2626]" />
                1-Click Rogue Bot Demo
              </h2>
              <span className="rounded bg-[#F8FAFC] px-2 py-0.5 font-mono text-[10px] text-[#64748B]">
                Live x402 Protocol Dance
              </span>
            </div>
            <p className="text-xs text-[#475569]">
              Watch an AI trading bot try a dangerous swap, hit Aegis&apos;s
              $0.005 USDC x402 paywall, receive a signed BLOCK verdict, and abort
              before losing funds.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleRogueDemo("quote_spoof")}
                disabled={loadingRogue}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#DC2626] px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" />
                Stop Spoofed Price (+480 bps)
              </button>
              <button
                type="button"
                onClick={() => handleRogueDemo("mint_honeypot")}
                disabled={loadingRogue}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-[#DC2626] hover:bg-red-100 disabled:opacity-50"
              >
                <ShieldX className="h-3.5 w-3.5" />
                Stop Honeypot Token
              </button>
            </div>

            {rogueResult && (
              <div className="mt-3 space-y-2 border-t border-[#E2E8F0] pt-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#047857]">
                    <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
                    Rogue Swap Aborted ({rogueResult.finalVerdict}) • Ed25519{" "}
                    {rogueResult.signatureVerified ? "VALID" : "INVALID"}
                  </span>
                </div>
                {rogueResult.steps.map((st) => (
                  <div
                    key={st.stepNumber}
                    className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between font-mono text-[11px] font-semibold text-[#3730A3]">
                      <span>
                        Step {st.stepNumber}: {st.phase}
                      </span>
                      {st.statusCode && <span>HTTP {st.statusCode}</span>}
                    </div>
                    <div className="mt-0.5 text-[#0F172A]">{st.summary}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Test Any Swap + Collapsible MCP Drawer */}
        <div className="space-y-4 lg:col-span-6">
          <div className="space-y-4 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
                <Shield className="h-4 w-4 text-[#3730A3]" />
                Test Any Swap
              </h2>
              <label className="flex items-center gap-1.5 text-xs text-[#475569]">
                <input
                  type="checkbox"
                  checked={sandboxMode}
                  onChange={(e) => setSandboxMode(e.target.checked)}
                />
                <span>Free Judge Sandbox (skip $0.005 USDC x402 fee)</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[11px] font-medium text-[#64748B]">
                Quick pairs:
              </span>
              <button
                type="button"
                onClick={() => {
                  setInputMint("So11111111111111111111111111111111111111112");
                  setOutputMint(
                    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                  );
                  setAmountAtomic("1000000000");
                }}
                className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-medium text-[#0F172A] hover:bg-[#EEF2FF] hover:text-[#3730A3]"
              >
                1 SOL &rarr; USDC (Safe)
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMint("So11111111111111111111111111111111111111112");
                  setOutputMint(
                    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
                  );
                  setAmountAtomic("1000000000");
                }}
                className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-medium text-[#0F172A] hover:bg-[#EEF2FF] hover:text-[#3730A3]"
              >
                1 SOL &rarr; JUP
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Input Token Mint
                </label>
                <input
                  type="text"
                  value={inputMint}
                  onChange={(e) => setInputMint(e.target.value)}
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                  Output Token Mint
                </label>
                <input
                  type="text"
                  value={outputMint}
                  onChange={(e) => setOutputMint(e.target.value)}
                  className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                    Amount (Atomic Units)
                  </label>
                  <input
                    type="text"
                    value={amountAtomic}
                    onChange={(e) => setAmountAtomic(e.target.value)}
                    className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono"
                  />
                  <div className="mt-0.5 text-[10px] text-[#64748B]">
                    1000000000 = 1 SOL
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                    Max Price Deviation (bps)
                  </label>
                  <input
                    type="number"
                    value={maxDeviationBps}
                    onChange={(e) => setMaxDeviationBps(Number(e.target.value))}
                    className="w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={handleVerifySwap}
                disabled={loadingVerify}
                className="w-full rounded-md bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {loadingVerify
                  ? "Checking Oracle + Solana RPC…"
                  : sandboxMode
                    ? "Check Swap Safety"
                    : "Send Unpaid Request (Triggers HTTP 402 Paywall)"}
              </button>
            </div>

            {httpStatus === 402 && challengeData !== null && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs">
                <div className="font-semibold text-amber-900">
                  HTTP 402 Payment Required — x402 Challenge Returned
                </div>
                <pre className="mt-2 overflow-auto rounded border border-amber-200 bg-[#FFFFFF] p-2 font-mono text-[11px] text-[#0F172A]">
                  {JSON.stringify(challengeData, null, 2)}
                </pre>
              </div>
            )}

            {swapResult && (
              <div className="space-y-3 border-t border-[#E2E8F0] pt-3 text-xs">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded-full px-3 py-1 font-mono text-xs font-semibold ${
                      swapResult.verdict === "ALLOW"
                        ? "border border-emerald-200 bg-emerald-50 text-[#047857]"
                        : swapResult.verdict === "WARN"
                          ? "border border-amber-200 bg-amber-50 text-amber-800"
                          : "border border-red-200 bg-red-50 text-[#DC2626]"
                    }`}
                  >
                    VERDICT: {swapResult.verdict}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowProofModal(true)}
                    className="rounded border border-indigo-200 bg-[#EEF2FF] px-2.5 py-1 font-medium text-[#3730A3]"
                  >
                    Verify Merkle Proof
                  </button>
                </div>
                <ul className="space-y-1 text-[#0F172A]">
                  {swapResult.reasons.map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>
                <ProvenanceTrace steps={swapResult.provenance} />
              </div>
            )}
          </div>

          <details className="group rounded-lg border border-[#E2E8F0] bg-[#FFFFFF]">
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]">
              <span>Developer Integration: Connect via Hosted or Local MCP</span>
              <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
            </summary>
            <div className="space-y-3 border-t border-[#E2E8F0] p-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-xs font-medium text-[#0F172A]">
                    1-Command Hosted MCP (Zero API Keys Required)
                  </span>
                  <button
                    type="button"
                    onClick={copyMcp}
                    className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] px-2 py-1 text-[11px] font-medium text-[#475569] hover:bg-[#F8FAFC]"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedMcp ? "Copied!" : "Copy JSON"}
                  </button>
                </div>
                <pre className="overflow-auto rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 font-mono text-[11px] text-[#0F172A]">
                  {HOSTED_CLAUDE_CMD}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[11px] text-[#475569]">
                  Remote URL Config (<code>{PUBLIC_MCP_URL}</code>):
                </div>
                <pre className="overflow-auto rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 font-mono text-[11px] text-[#0F172A]">
                  {MCP_SNIPPET}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[11px] text-[#475569]">
                  Local Stdio Config:
                </div>
                <pre className="overflow-auto rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 font-mono text-[11px] text-[#0F172A]">
                  {MCP_STDIO_SNIPPET}
                </pre>
              </div>
            </div>
          </details>
        </div>
      </div>

      {showProofModal && swapResult?.proofBundle && (
        <ProofVerifierModal
          bundle={swapResult.proofBundle}
          onClose={() => setShowProofModal(false)}
        />
      )}
    </div>
  );
}
