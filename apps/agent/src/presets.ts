import * as multisig from "@sqds/multisig";
import type { TreasuryPolicy } from "./treasury/policyEvaluator.js";

export const DEFAULT_TREASURY_POLICY: TreasuryPolicy = {
  maxSingleAssetPct: 35,
  minStablecoinRunwayMonths: 6,
  monthlyBurnUsd: 25_000,
  maxPoolDepthPct: 2,
  blockOnLpDrain: true,
  defaultInputMint: "So11111111111111111111111111111111111111112",
  defaultOutputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};

export const MAINNET_PRESETS = {
  tokens: [
    {
      label: "SOL (Wrapped SOL)",
      symbol: "SOL",
      mint: "So11111111111111111111111111111111111111112",
      poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
      notes: "Native SOL reference asset & deep Orca SOL/USDC WSS pool",
    },
    {
      label: "JUP (Jupiter)",
      symbol: "JUP",
      mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
      notes: "Major Solana DeFi governance token",
    },
    {
      label: "BONK",
      symbol: "BONK",
      mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      poolAddress: "AWTq552WpXCJL6N8JyRozKZ2P9o3uNef4XeJooUPf684",
      notes: "High-velocity long-tail Solana token preset",
    },
    {
      label: "USDC (Mainnet)",
      symbol: "USDC",
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
      notes: "Primary treasury reserve stablecoin",
    },
  ],
  pools: [
    {
      label: "PumpSwap MOONCAT / SOL (synthetic demo target)",
      dex: "pumpswap",
      poolAddress: "AWTq552WpXCJL6N8JyRozKZ2P9o3uNef4XeJooUPf684",
    },
    {
      label: "Orca SOL / USDC (High-Freq WSS)",
      dex: "orca",
      poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    },
    {
      label: "Meteora ANT / USDC (Active)",
      dex: "meteora",
      poolAddress: "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt",
    },
    {
      label: "Historical Rugged PumpSwap Pool",
      dex: "pumpswap",
      poolAddress: "G9YxfMcZQiW7EmsU1Asxuomcm5iQrBDKpbozuTM2iwne",
    },
  ],
  wallets: [
    {
      label: "Solana Active Treasury Reference",
      address: "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9",
      network: "mainnet",
    },
    {
      label: "Jupiter Program Authority Reference",
      address: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      network: "mainnet",
    },
  ],
  devnetSquads: {
    multisigPda: "8mVPYm3RQRrdqGHETrKwvZ9JNpU1UgF2PBocUAEER5cp",
    vaultPda: "C62RZLY4Njzx8iJQjid9qYUDtjQAQawAxR2KEUrq97zV",
    creatorPubkey: "FkFNAT59kfVuXychWWbZfqMdX54qLQacvZmrfFQVS5Gh",
    programId: multisig.PROGRAM_ID.toBase58(),
  },
};
