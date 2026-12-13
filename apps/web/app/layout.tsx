import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "Aegis v2.1 — Solana Treasury Watchtower & Trade Firewall",
  description:
    "Autonomous zero-hallucination Solana treasury watchtower, Squads v4 proposer, and x402 + MCP trade firewall powered by CoinGecko.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
