"use client";

import { useEffect, useState } from "react";
import { ChevronDown, FileWarning, ShieldCheck, Sparkles } from "lucide-react";
import {
  getIncidentById,
  getIncidents,
  investigateIncident,
  type IncidentBrief,
} from "@/lib/api";
import { CitedProse } from "@/components/CitationPopover";
import { HallucinationDiff } from "@/components/HallucinationDiff";
import { ProvenanceTrace } from "@/components/ProvenanceTrace";
import { ProofVerifierModal } from "@/components/ProofVerifierModal";

// Briefs built from injected (synthetic) data must never read as live telemetry,
// including ones recorded before their titles carried the label.
function isSyntheticBrief(brief: IncidentBrief): boolean {
  return (brief.claims ?? []).some(
    (c) => c.sourceLabel === "ADVERSARIAL_INJECTED",
  );
}

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentBrief[]>([]);
  const [selected, setSelected] = useState<IncidentBrief | null>(null);
  const [running, setRunning] = useState(false);
  const [showProofModal, setShowProofModal] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadList = async () => {
    try {
      const res = await getIncidents();
      setIncidents(res.incidents);
      if (res.incidents[0] && !selected) {
        const detail = await getIncidentById(res.incidents[0].briefId);
        setSelected(detail);
      }
    } catch {
      // agent offline
    }
  };

  useEffect(() => {
    loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectIncident = async (briefId: string) => {
    setErrorMsg(null);
    try {
      const detail = await getIncidentById(briefId);
      setSelected(detail);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const runDemoInvestigation = async (injectHallucination: boolean) => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const brief = await investigateIncident({
        injectHallucination,
        useSyntheticDemoPool: injectHallucination,
      });
      setSelected(brief);
      const list = await getIncidents();
      setIncidents(list.incidents);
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
            AI Lie Detector
          </h1>
          <p className="mt-0.5 text-xs text-[#475569]">
            Watch Aegis catch an AI inventing a fake $42.5M loss, strike it out
            automatically, and cite every verified number back to live CoinGecko
            data.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => runDemoInvestigation(false)}
            disabled={running}
            className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50"
          >
            Check Live Pool
          </button>
          <button
            type="button"
            onClick={() => runDemoInvestigation(true)}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0F172A] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {running ? "Running Lie Detector…" : "Test Fake $42.5M Claim"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-xs text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* List */}
        <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-3 lg:col-span-4">
          <div className="px-1 text-xs font-semibold text-[#475569]">
            Recorded Briefs ({incidents.length})
          </div>
          {incidents.length === 0 ? (
            <div className="rounded border border-dashed border-[#E2E8F0] bg-[#F8FAFC] p-4 text-center text-xs text-[#64748B]">
              No incident briefs recorded yet. Run an investigation or run the
              12-Scenario Audit.
            </div>
          ) : (
            <div className="space-y-1.5">
              {incidents.map((item) => {
                const active = selected?.briefId === item.briefId;
                return (
                  <button
                    key={item.briefId}
                    type="button"
                    onClick={() => selectIncident(item.briefId)}
                    className={`w-full rounded-md border p-2.5 text-left transition-colors ${
                      active
                        ? "border-indigo-300 bg-[#EEF2FF]/60"
                        : "border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#F8FAFC]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[#0F172A]">
                        {item.title}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          item.severity === "CRITICAL"
                            ? "bg-red-100 text-[#DC2626]"
                            : item.severity === "WARN"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-[#475569]"
                        }`}
                      >
                        {item.severity}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[#64748B]">
                      <span>
                        {item.claims.length} claims
                        {isSyntheticBrief(item) && (
                          <span className="ml-2 rounded bg-slate-200 px-1 py-0.5 font-semibold text-slate-700">
                            SYNTHETIC DATA
                          </span>
                        )}
                      </span>
                      {item.hallucinationAttempts > 0 && (
                        <span className="text-[#DC2626]">
                          {item.hallucinationAttempts} hallucination blocked
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Detail */}
        <div className="space-y-4 lg:col-span-8">
          {selected ? (
            <>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-5">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <FileWarning className="h-4 w-4 text-[#3730A3]" />
                      <h2 className="text-base font-semibold text-[#0F172A]">
                        {selected.title}
                      </h2>
                    </div>
                    {isSyntheticBrief(selected) && (
                      <p className="mt-2 rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs text-slate-700">
                        <span className="font-semibold">Synthetic demo data.</span>{" "}
                        The pool figures in this brief were injected to test the
                        citation gate. They are not live telemetry for this
                        address.
                      </p>
                    )}
                    <p className="mt-0.5 font-mono text-[11px] text-[#64748B]">
                      {selected.briefId} • {selected.subjectAddress} •{" "}
                      {selected.createdAtUtc}
                    </p>
                  </div>

                  {selected.proofBundle && (
                    <button
                      type="button"
                      onClick={() => setShowProofModal(true)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-[#047857] hover:bg-emerald-100"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Inspect &amp; Verify .aegis-proof.json
                    </button>
                  )}
                </div>

                <CitedProse prose={selected.prose} claims={selected.claims} />
              </div>

              {selected.catalysts && selected.catalysts.length > 0 && (
                <div className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-4">
                  <h3 className="mb-2.5 text-xs font-semibold text-[#0F172A]">
                    CoinGecko Catalysts (/insights &amp; /news)
                  </h3>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {selected.catalysts.map((cat, idx) => (
                      <div
                        key={`${cat.evidenceId}-${idx}`}
                        className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs"
                      >
                        <div className="mb-1 flex items-center justify-between">
                          <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#3730A3]">
                            {cat.source}
                          </span>
                          <span className="font-mono text-[10px] text-[#64748B]">
                            {cat.evidenceId}
                          </span>
                        </div>
                        <div className="font-medium text-[#0F172A]">
                          {cat.title}
                        </div>
                        {cat.summary && (
                          <div className="mt-1 line-clamp-2 text-[11px] text-[#475569]">
                            {cat.summary}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(selected.blockedDrafts?.length ||
                selected.hallucinationEvents?.length) && (
                <HallucinationDiff
                  blockedDrafts={
                    selected.blockedDrafts ??
                    (selected.hallucinationEvents ?? []).map((h) => ({
                      attemptNumber: h.attemptNumber,
                      rejectedProse: h.rejectedProse,
                      violations: h.violations,
                    }))
                  }
                  verifiedProse={selected.prose}
                  claims={selected.claims}
                />
              )}

              <details className="group rounded-lg border border-[#E2E8F0] bg-[#FFFFFF]">
                <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]">
                  <span>
                    Technical Evidence Log ({selected.provenance.length} steps)
                  </span>
                  <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
                </summary>
                <div className="border-t border-[#E2E8F0] p-4">
                  <ProvenanceTrace steps={selected.provenance} />
                </div>
              </details>
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-[#E2E8F0] bg-[#FFFFFF] p-10 text-center text-xs text-[#64748B]">
              Select a report on the left or click &ldquo;Test Fake $42.5M
              Claim&rdquo; above to watch Aegis catch and strike out an invented
              AI number live.
            </div>
          )}
        </div>
      </div>

      {showProofModal && selected?.proofBundle && (
        <ProofVerifierModal
          bundle={selected.proofBundle}
          onClose={() => setShowProofModal(false)}
        />
      )}
    </div>
  );
}
