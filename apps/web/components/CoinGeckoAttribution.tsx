import { Database } from "lucide-react";

export function CoinGeckoAttribution() {
  return (
    <footer className="mt-10 border-t border-[#E2E8F0] bg-[#FFFFFF] py-4">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 text-xs text-[#475569]">
        <div className="flex items-center gap-2">
          <Database className="h-3.5 w-3.5 text-[#10B981]" />
          <span className="font-medium text-[#0F172A]">
            Onchain intelligence &amp; market data powered by CoinGecko
          </span>
          <span className="text-[#94A3B8]">•</span>
          <span>Zero-Hallucination AST Citation Gate + Squads v4 + x402</span>
        </div>
        <div className="font-mono text-[11px] text-[#64748B]">
          Keyless client bundle • All CoinGecko API &amp; MCP calls isolated in{" "}
          <code>apps/agent</code>
        </div>
      </div>
    </footer>
  );
}
