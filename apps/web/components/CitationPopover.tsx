"use client";

import { useState } from "react";
import { CheckCircle2, ExternalLink, Hash, X } from "lucide-react";
import {
  getEvidence,
  type EvidenceRecord,
  type VerifiedClaim,
} from "@/lib/api";

export function CitedProse({
  prose,
  claims,
}: {
  prose: string;
  claims: VerifiedClaim[];
}) {
  const [selectedClaim, setSelectedClaim] = useState<VerifiedClaim | null>(
    null,
  );
  const [evidence, setEvidence] = useState<EvidenceRecord | null>(null);
  const [loadingEv, setLoadingEv] = useState(false);

  const claimMap = new Map(claims.map((c) => [c.claimId, c]));

  const openClaim = async (claim: VerifiedClaim) => {
    setSelectedClaim(claim);
    setEvidence(null);
    setLoadingEv(true);
    try {
      const ev = await getEvidence(claim.evidenceId);
      setEvidence(ev);
    } catch {
      setEvidence(null);
    } finally {
      setLoadingEv(false);
    }
  };

  // Render prose line-by-line, converting `[[claim:clm_id]]` tags into clickable indigo badges
  const parts = prose.split(/(\[\[claim:[a-zA-Z0-9_-]+\]\])/g);

  return (
    <>
      <div className="whitespace-pre-wrap text-sm leading-relaxed text-[#0F172A]">
        {parts.map((part, idx) => {
          const match = /^\[\[claim:([a-zA-Z0-9_-]+)\]\]$/.exec(part);
          if (!match) {
            return <span key={idx}>{part}</span>;
          }
          const claimId = match[1];
          const claim = claimMap.get(claimId);
          return (
            <button
              key={idx}
              type="button"
              onClick={() => claim && openClaim(claim)}
              title={
                claim
                  ? `${claim.metric} = ${claim.formatted} (${claim.sourceLabel})`
                  : claimId
              }
              className="mx-1 inline-flex items-center gap-1 rounded border border-indigo-200 bg-[#EEF2FF] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#3730A3] transition-colors hover:bg-indigo-100"
            >
              <Hash className="h-2.5 w-2.5" />
              {claim ? claim.metric : claimId}
            </button>
          );
        })}
      </div>

      {selectedClaim && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/25 backdrop-blur-[1px]">
          <div className="flex h-full w-full max-w-xl flex-col border-l border-[#E2E8F0] bg-[#FFFFFF] shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    Verified Claim Evidence
                  </h3>
                </div>
                <p className="mt-0.5 font-mono text-xs text-[#64748B]">
                  {selectedClaim.claimId} • {selectedClaim.metric}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedClaim(null)}
                className="rounded-md border border-[#E2E8F0] p-1.5 text-[#475569] hover:bg-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                <div>
                  <div className="text-[11px] text-[#64748B]">
                    Formatted Value
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                    {selectedClaim.formatted}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#64748B]">Source Label</div>
                  <div className="mt-1">
                    <span
                      className={`inline-flex rounded px-2 py-0.5 font-mono text-[11px] font-medium ${
                        selectedClaim.sourceLabel === "ADVERSARIAL_INJECTED"
                          ? "border border-amber-200 bg-amber-50 text-amber-800"
                          : "border border-emerald-200 bg-emerald-50 text-emerald-800"
                      }`}
                    >
                      {selectedClaim.sourceLabel}
                    </span>
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-[#64748B]">JSONPath</div>
                  <code className="mt-0.5 block break-all rounded bg-[#FFFFFF] px-2 py-1 font-mono text-[11px] text-[#3730A3]">
                    {selectedClaim.jsonPath}
                  </code>
                </div>
              </div>

              {loadingEv ? (
                <div className="rounded-lg border border-[#E2E8F0] p-4 text-center text-[#64748B]">
                  Loading SHA-256 evidence payload…
                </div>
              ) : evidence ? (
                <div className="space-y-3">
                  <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#0F172A]">
                        Ledger Provenance
                      </span>
                      <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-mono text-[10px] font-medium text-[#3730A3]">
                        {evidence.sourceType}
                      </span>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B]">Endpoint</div>
                      <code className="mt-0.5 flex items-center gap-1 break-all font-mono text-[11px] text-[#0F172A]">
                        <ExternalLink className="h-3 w-3 shrink-0 text-[#64748B]" />
                        {evidence.endpoint}
                      </code>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B]">
                        UTC Timestamp
                      </div>
                      <div className="font-mono text-[11px] text-[#0F172A]">
                        {evidence.fetchedAtUtc}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#64748B]">
                        SHA-256 Payload Hash
                      </div>
                      <code className="mt-0.5 block break-all rounded bg-[#F8FAFC] px-2 py-1 font-mono text-[11px] text-[#0F172A]">
                        {evidence.sha256Hash}
                      </code>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-[#475569]">
                      Canonical Raw JSON Snapshot
                    </div>
                    <pre className="max-h-80 overflow-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-[11px] text-[#0F172A]">
                      {JSON.stringify(evidence.parsed, null, 2)}
                    </pre>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">
                  Evidence record {selectedClaim.evidenceId} was not fetched
                  from the active SQLite store.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
