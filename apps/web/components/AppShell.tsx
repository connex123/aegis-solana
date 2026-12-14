"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Activity,
  FileCheck2,
  FileWarning,
  Lock,
  Shield,
  ShieldCheck,
} from "lucide-react";
import { getHealth, type HealthResponse } from "@/lib/api";
import { CoinGeckoAttribution } from "./CoinGeckoAttribution";

const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: Activity },
  { href: "/incidents", label: "Lie Detector", icon: FileWarning },
  { href: "/firewall", label: "Trade Guard", icon: Shield },
  { href: "/proposals", label: "Safe Exits", icon: Lock },
  { href: "/audit", label: "12-Test Proof", icon: ShieldCheck },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const h = await getHealth();
        if (active) {
          setHealth(h);
          setOffline(false);
        }
      } catch {
        if (active) setOffline(true);
      }
    };
    poll();
    const timer = setInterval(poll, 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-[#F8FAFC] text-[#0F172A]">
      <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-[#FFFFFF]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-3">
          <div className="flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[#E2E8F0] bg-[#EEF2FF] text-[#3730A3]">
                <FileCheck2 className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[#0F172A]">
                  <span>Aegis v2.1</span>
                  <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#475569]">
                    SOLANA
                  </span>
                </div>
                <p className="text-[11px] text-[#64748B]">
                  AI Safety Layer for Solana
                </p>
              </div>
            </Link>

            <nav className="flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[#EEF2FF] text-[#3730A3]"
                        : "text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 text-xs">
            {offline ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 font-medium text-[#DC2626]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]" />
                Agent Offline
              </span>
            ) : health ? (
              <span
                title={`CoinGecko WSS ${health.wsQuota.activeSockets}/${health.wsQuota.maxSockets} (${health.wsQuota.state}) • Ed25519 Signer: ${health.signerPubkey}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 font-medium text-[#047857]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                Live • CoinGecko
              </span>
            ) : (
              <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[#64748B]">
                Connecting…
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-6">
        {children}
      </main>

      <CoinGeckoAttribution />
    </div>
  );
}
