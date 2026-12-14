"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ExternalLink, Lock, Play, ShieldAlert } from "lucide-react";
import {
  getProposals,
  stageProposal,
  type SquadsProposalItem,
} from "@/lib/api";

export default function ProposalsPage() {
  const [proposals, setProposals] = useState<SquadsProposalItem[]>([]);
  const [rebalanceUsd, setRebalanceUsd] = useState(24000);
  const [poolReserveUsd, setPoolReserveUsd] = useState(500000);
  const [staging, setStaging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await getProposals();
      setProposals(res.proposals);
    } catch {
      // agent offline
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleStage = async () => {
    setStaging(true);
    setErrorMsg(null);
    try {
      await stageProposal({
        rebalanceUsd,
        poolReserveUsd,
        safeTestMode: true,
      });
      await load();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setStaging(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#0F172A]">
            Safe Multisig Exits
          </h1>
          <p className="mt-0.5 text-xs text-[#475569]">
            Aegis never holds private keys. Large exits are split into safe
            chunks (&le;2% of pool depth) and staged as simulated Squads v4
            proposals for human sign-off.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-2 text-xs">
          <label className="flex items-center gap-1.5 text-[#475569]">
            <span>Exit Size ($)</span>
            <input
              type="number"
              value={rebalanceUsd}
              onChange={(e) => setRebalanceUsd(Number(e.target.value))}
              className="w-24 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 font-mono tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[#475569]">
            <span>Pool Liquidity ($)</span>
            <input
              type="number"
              value={poolReserveUsd}
              onChange={(e) => setPoolReserveUsd(Number(e.target.value))}
              className="w-28 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 font-mono tabular-nums"
            />
          </label>
          <button
            type="button"
            onClick={handleStage}
            disabled={staging}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0F172A] px-3 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {staging ? "Staging…" : "Stage Safe Exit"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-xs text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {proposals.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#E2E8F0] bg-[#FFFFFF] p-10 text-center text-xs text-[#64748B]">
          No safe exit proposals staged yet. Click &ldquo;Stage Safe Exit&rdquo;
          above or run the 12-Test Live Proof.
        </div>
      ) : (
        <div className="space-y-4">
          {proposals.map((p) => {
            const blocked = p.status === "BLOCKED_BY_FIREWALL";
            return (
              <div
                key={p.proposalId}
                className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      {blocked ? (
                        <ShieldAlert className="h-4 w-4 text-[#DC2626]" />
                      ) : (
                        <Lock className="h-4 w-4 text-[#10B981]" />
                      )}
                      <span className="text-sm font-semibold text-[#0F172A]">
                        Proposal #{p.transactionIndex} — Tranche{" "}
                        {p.trancheIndex}/{p.trancheTotal} ($
                        {p.amountUsd.toLocaleString("en-US")})
                      </span>
                    </div>
                    <div className="mt-1 space-y-0.5 font-mono text-[11px] text-[#64748B]">
                      <div>Multisig PDA: {p.multisigPda}</div>
                      <div>Vault PDA: {p.vaultAddress}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                        blocked
                          ? "border border-red-200 bg-red-50 text-[#DC2626]"
                          : "border border-emerald-200 bg-emerald-50 text-[#047857]"
                      }`}
                    >
                      {p.status}
                    </span>
                    {p.explorerUrl && (
                      <a
                        href={p.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-[#E2E8F0] px-2.5 py-1 text-xs font-medium text-[#3730A3] hover:bg-[#EEF2FF]"
                      >
                        Explorer <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                {p.simulation.twapPlan && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium text-[#475569]">
                      TWAP Schedule (max $
                      {p.simulation.twapPlan.maxTrancheUsd.toLocaleString(
                        "en-US",
                      )}
                      /tranche):
                    </span>
                    {p.simulation.twapPlan.tranches.map((amt, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-indigo-200 bg-[#EEF2FF] px-2 py-0.5 font-mono text-[11px] text-[#3730A3]"
                      >
                        #{idx + 1}: ${amt.toLocaleString("en-US")}
                      </span>
                    ))}
                  </div>
                )}

                {p.simulation.proposalSimulation && (
                  <details className="group mt-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC]">
                    <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-[#3730A3] hover:bg-slate-100/60">
                      <span>
                        Technical Details: Simulation Logs &amp; Unsigned
                        Base64 Tx
                      </span>
                      <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="grid gap-3 border-t border-[#E2E8F0] p-3 text-xs sm:grid-cols-2">
                      <div className="rounded border border-[#E2E8F0] bg-[#FFFFFF] p-3">
                        <div className="font-semibold text-[#0F172A]">
                          Squads v4 Simulation (
                          {p.simulation.proposalSimulation.simulationMode})
                        </div>
                        <div className="mt-1 font-mono text-[11px] text-[#475569]">
                          Message Size:{" "}
                          {
                            p.simulation.proposalSimulation
                              .serializedMessageSize
                          }{" "}
                          bytes • Units:{" "}
                          {p.simulation.proposalSimulation.unitsConsumed}
                        </div>
                        <pre className="mt-2 max-h-24 overflow-auto font-mono text-[10px] text-[#64748B]">
                          {p.simulation.proposalSimulation.logs.join("\n")}
                        </pre>
                      </div>

                      {p.simulation.unsignedProposalTxBase64 && (
                        <div className="rounded border border-[#E2E8F0] bg-[#FFFFFF] p-3">
                          <div className="font-semibold text-[#0F172A]">
                            Unsigned Multisig Transaction (Base64)
                          </div>
                          <textarea
                            readOnly
                            rows={4}
                            value={p.simulation.unsignedProposalTxBase64}
                            className="mt-1.5 w-full rounded border border-[#E2E8F0] bg-[#F8FAFC] p-1.5 font-mono text-[10px] text-[#475569]"
                          />
                        </div>
                      )}
                    </div>
                  </details>
                )}

                {p.simulation.reasons && p.simulation.reasons.length > 0 && (
                  <div className="mt-3 rounded border border-red-200 bg-red-50 p-2.5 text-xs text-[#DC2626]">
                    {p.simulation.reasons.join(" ")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
