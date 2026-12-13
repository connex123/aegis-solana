import { AlertOctagon, CheckCircle2 } from "lucide-react";
import type { HallucinationDraft, VerifiedClaim } from "@/lib/api";
import { CitedProse } from "./CitationPopover";

function renderRedlinedText(
  prose: string,
  tokens: Array<{ start: number; end: number; raw: string; reason: string }>,
) {
  if (!tokens || tokens.length === 0) {
    return <span>{prose}</span>;
  }
  const sorted = [...tokens].sort((a, b) => a.start - b.start);
  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  sorted.forEach((tok, idx) => {
    if (tok.start > cursor) {
      nodes.push(<span key={`t-${idx}`}>{prose.slice(cursor, tok.start)}</span>);
    }
    nodes.push(
      <mark
        key={`m-${idx}`}
        title={tok.reason}
        className="mx-0.5 rounded bg-red-100 px-1 py-0.5 font-mono font-semibold text-[#DC2626] line-through"
      >
        {prose.slice(tok.start, tok.end) || tok.raw}
      </mark>,
    );
    cursor = Math.max(cursor, tok.end);
  });

  if (cursor < prose.length) {
    nodes.push(<span key="tail">{prose.slice(cursor)}</span>);
  }
  return <>{nodes}</>;
}

export function HallucinationDiff({
  blockedDrafts,
  verifiedProse,
  claims,
}: {
  blockedDrafts: HallucinationDraft[];
  verifiedProse: string;
  claims: VerifiedClaim[];
}) {
  if (!blockedDrafts || blockedDrafts.length === 0) return null;
  const firstBlocked = blockedDrafts[0];
  const tokens =
    firstBlocked.redlinedTokens && firstBlocked.redlinedTokens.length > 0
      ? firstBlocked.redlinedTokens
      : firstBlocked.violations;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-lg border border-red-200 bg-red-50/40 p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#DC2626]">
            <AlertOctagon className="h-4 w-4" />
            <span>
              Blocked Draft (Attempt #{firstBlocked.attemptNumber} —
              HALLUCINATION_BLOCKED)
            </span>
          </div>
          <span className="rounded bg-red-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#DC2626]">
            REJECTED
          </span>
        </div>
        <div className="whitespace-pre-wrap rounded border border-red-200 bg-[#FFFFFF] p-3 text-xs leading-relaxed text-[#0F172A]">
          {renderRedlinedText(firstBlocked.rejectedProse, tokens)}
        </div>
        <ul className="mt-2.5 space-y-1 text-[11px] text-[#B91C1C]">
          {firstBlocked.violations.map((v, i) => (
            <li key={i} className="font-mono">
              • [{v.reason}] {v.detail}
            </li>
          ))}
        </ul>
      </div>

      <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#047857]">
            <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
            <span>Regenerated &amp; Verified Brief</span>
          </div>
          <span className="rounded bg-emerald-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#047857]">
            0 UNCITED NUMBERS
          </span>
        </div>
        <div className="rounded border border-emerald-200 bg-[#FFFFFF] p-3">
          <CitedProse prose={verifiedProse} claims={claims} />
        </div>
      </div>
    </div>
  );
}
