"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Play, ShieldCheck, XCircle } from "lucide-react";
import {
  getLatestAudit,
  runAudit,
  type AdversarialAuditReport,
} from "@/lib/api";
import { ProofVerifierModal } from "@/components/ProofVerifierModal";

export default function AuditPage() {
  const [report, setReport] = useState<AdversarialAuditReport | null>(null);
  const [running, setRunning] = useState(false);
  const [showProofModal, setShowProofModal] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    getLatestAudit()
      .then((res) => {
        if (res.latest) setReport(res.latest);
      })
      .catch(() => {
        // agent offline
      });
  }, []);

  const handleRunAudit = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await runAudit();
      setReport(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#0F172A]">
            1-Click 12-Scenario Adversarial Verification Scorecard
          </h1>
          <p className="mt-0.5 text-xs text-[#475569]">
            Live end-to-end verification proving quote spoofing, SPL
            mint/freeze honeypots, LP drains, Squads v4 staging, x402 gates,
            Ed25519 Merkle proofs, and 0/12 uncited numbers.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunAudit}
          disabled={running}
          className="inline-flex items-center gap-2 rounded-md bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {running ? "Running 12 Scenarios…" : "Run 12-Scenario Adversarial Audit"}
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-xs text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {report ? (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
              <div className="text-[11px] font-medium text-[#64748B]">
                Scenarios Passed
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#10B981] tabular-nums">
                {report.passedCount}/{report.totalCount}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
              <div className="text-[11px] font-medium text-[#64748B]">
                Uncited Numbers
              </div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#0F172A] tabular-nums">
                {report.uncitedNumberCount}/{report.totalCount}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
              <div className="text-[11px] font-medium text-[#64748B]">
                Audit Run ID
              </div>
              <div className="mt-1 truncate font-mono text-sm font-semibold text-[#0F172A]">
                {report.runId}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[#64748B]">
                {report.completedAtUtc}
              </div>
            </div>
            <div className="flex flex-col justify-between rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
              <div className="text-[11px] font-medium text-[#64748B]">
                Master Merkle Proof
              </div>
              {report.proofBundle ? (
                <button
                  type="button"
                  onClick={() => setShowProofModal(true)}
                  className="mt-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-indigo-200 bg-[#EEF2FF] px-3 py-1.5 text-xs font-medium text-[#3730A3] hover:bg-indigo-100"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Verify .aegis-proof.json
                </button>
              ) : (
                <span className="text-xs text-[#64748B]">N/A</span>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#FFFFFF]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] font-semibold text-[#475569]">
                  <th className="px-4 py-2.5">#</th>
                  <th className="px-4 py-2.5">Adversarial Scenario</th>
                  <th className="px-4 py-2.5">Data Label</th>
                  <th className="px-4 py-2.5">Expected</th>
                  <th className="px-4 py-2.5">Actual</th>
                  <th className="px-4 py-2.5">Uncited</th>
                  <th className="px-4 py-2.5">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {report.scenarios.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F8FAFC]">
                    <td className="px-4 py-3 font-mono text-[#64748B]">
                      {s.id}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#0F172A]">{s.name}</div>
                      <div className="mt-0.5 text-[11px] text-[#64748B]">
                        {s.detail}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          s.sourceLabel.includes("HYBRID")
                            ? "border border-emerald-200 bg-emerald-50 text-[#047857]"
                            : "border border-amber-200 bg-amber-50 text-amber-800"
                        }`}
                      >
                        {s.sourceLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#475569]">
                      {s.expectedOutcome}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] font-semibold text-[#0F172A]">
                      {s.actualOutcome}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      {s.uncitedNumbers}
                    </td>
                    <td className="px-4 py-3">
                      {s.passed ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#047857]">
                          <CheckCircle2 className="h-3 w-3" />
                          PASS
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#DC2626]">
                          <XCircle className="h-3 w-3" />
                          FAIL
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-dashed border-[#E2E8F0] bg-[#FFFFFF] p-12 text-center text-xs text-[#64748B]">
          Click &ldquo;Run 12-Scenario Adversarial Audit&rdquo; to execute the
          full verification harness live and generate a downloadable Merkle
          proof bundle.
        </div>
      )}

      {showProofModal && report?.proofBundle && (
        <ProofVerifierModal
          bundle={report.proofBundle}
          onClose={() => setShowProofModal(false)}
        />
      )}
    </div>
  );
}
