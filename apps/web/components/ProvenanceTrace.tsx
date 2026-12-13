import type { ProvenanceStep } from "@/lib/api";

const SOURCE_BADGE: Record<string, string> = {
  MCP: "border-indigo-200 bg-[#EEF2FF] text-[#3730A3]",
  WSS: "border-emerald-200 bg-emerald-50 text-emerald-800",
  REST: "border-sky-200 bg-sky-50 text-sky-800",
  RPC: "border-slate-200 bg-slate-100 text-slate-800",
  JUPITER: "border-cyan-200 bg-cyan-50 text-cyan-800",
  CITATION_GATE: "border-emerald-200 bg-emerald-50 text-emerald-800",
  ED25519: "border-indigo-200 bg-[#EEF2FF] text-[#3730A3]",
  INJECTED: "border-amber-200 bg-amber-50 text-amber-800",
};

export function ProvenanceTrace({ steps }: { steps: ProvenanceStep[] }) {
  if (!steps || steps.length === 0) {
    return (
      <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#64748B]">
        No provenance steps recorded for this item.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {steps.map((s, i) => (
        <div
          key={`${s.step}-${i}`}
          className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  SOURCE_BADGE[s.source] ??
                  "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]"
                }`}
              >
                {s.source}
              </span>
              <span className="font-medium text-[#0F172A]">{s.step}</span>
              {s.cached && (
                <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[10px] text-[#64748B]">
                  CACHED
                </span>
              )}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-[#64748B]">
              {s.endpoint}
            </div>
            {s.detail && (
              <div className="mt-0.5 text-[11px] text-[#475569]">
                {s.detail}
              </div>
            )}
          </div>
          <div className="shrink-0 text-right font-mono text-[11px] text-[#64748B] tabular-nums">
            <div>{s.durationMs} ms</div>
            {s.sha256Hash && (
              <div className="text-[10px] text-[#94A3B8]">
                sha256:{s.sha256Hash.slice(0, 10)}…
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
