import { randomBytes } from "node:crypto";
import type {
  Connection,
  ParsedTransactionWithMeta,
  TokenBalance,
} from "@solana/web3.js";

export const X402_PRICE_USDC_ATOMIC = "5000"; // $0.005 USDC (6 decimals)
export const X402_PRICE_USD = 0.005;
export const SOLANA_DEVNET_USDC_MINT =
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const SOLANA_MAINNET_USDC_MINT =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface X402PaymentChallenge {
  x402Version: 1;
  scheme: "exact";
  network: "solana-devnet" | "solana-mainnet";
  maxAmountRequired: string;
  amountUsd: number;
  asset: string;
  payTo: string;
  resource: string;
  description: string;
  nonce: string;
  expiresAtUtc: string;
}

export interface X402PaymentReceipt {
  txSignature: string;
  payer: string;
  amountAtomic: string;
  network?: string;
  nonce?: string;
}

export type X402GateResult =
  | {
      authorized: true;
      paymentMode: "SANDBOX" | "ONCHAIN_USDC";
      receiptId: string;
      txSignature?: string;
      payer?: string;
    }
  | {
      authorized: false;
      statusCode: 402;
      error: string;
      challenge: X402PaymentChallenge;
    };

export function buildX402Challenge(input: {
  payToPubkey: string;
  network?: "solana-devnet" | "solana-mainnet";
  resource: string;
}): X402PaymentChallenge {
  const network = input.network ?? "solana-devnet";
  const asset =
    network === "solana-mainnet"
      ? SOLANA_MAINNET_USDC_MINT
      : SOLANA_DEVNET_USDC_MINT;

  return {
    x402Version: 1,
    scheme: "exact",
    network,
    maxAmountRequired: X402_PRICE_USDC_ATOMIC,
    amountUsd: X402_PRICE_USD,
    asset,
    payTo: input.payToPubkey,
    resource: input.resource,
    description:
      "Aegis v2 Solana Swap Firewall Verification ($0.005 USDC)",
    nonce: randomBytes(12).toString("hex"),
    expiresAtUtc: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  };
}

export function parseX402PaymentHeader(
  headerValue: string,
): X402PaymentReceipt | null {
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const candidates = [trimmed];
  if (!trimmed.startsWith("{")) {
    try {
      candidates.push(Buffer.from(trimmed, "base64").toString("utf8"));
    } catch {
      // ignore
    }
  }

  for (const raw of candidates) {
    try {
      const obj = JSON.parse(raw) as Partial<X402PaymentReceipt>;
      if (
        typeof obj.txSignature === "string" &&
        obj.txSignature.length >= 16 &&
        typeof obj.payer === "string" &&
        obj.payer.length >= 32 &&
        (typeof obj.amountAtomic === "string" ||
          typeof obj.amountAtomic === "number")
      ) {
        return {
          txSignature: obj.txSignature,
          payer: obj.payer,
          amountAtomic: String(obj.amountAtomic),
          network: typeof obj.network === "string" ? obj.network : undefined,
          nonce: typeof obj.nonce === "string" ? obj.nonce : undefined,
        };
      }
    } catch {
      // try next
    }
  }

  return null;
}

export async function verifyX402Gate(input: {
  paymentHeader?: string;
  sandboxHeader?: string;
  sandboxEnabled: boolean;
  payToPubkey: string;
  network?: "solana-devnet" | "solana-mainnet";
  resource: string;
  /**
   * Confirms the receipt against the chain. Without it, real payments are
   * rejected: the gate never trusts a client-supplied receipt on its own.
   */
  verifyOnChainTx?: (receipt: X402PaymentReceipt) => Promise<X402OnChainCheck>;
}): Promise<X402GateResult> {
  if (
    input.sandboxEnabled &&
    input.sandboxHeader?.trim().toLowerCase() === "true"
  ) {
    return {
      authorized: true,
      paymentMode: "SANDBOX",
      receiptId: `sbx_${randomBytes(6).toString("hex")}`,
    };
  }

  const challenge = buildX402Challenge({
    payToPubkey: input.payToPubkey,
    network: input.network,
    resource: input.resource,
  });

  if (!input.paymentHeader || !input.paymentHeader.trim()) {
    return {
      authorized: false,
      statusCode: 402,
      error:
        "Missing X-PAYMENT header for $0.005 USDC x402 verification (or set X-AEGIS-SANDBOX: true).",
      challenge,
    };
  }

  const receipt = parseX402PaymentHeader(input.paymentHeader);
  if (!receipt) {
    return {
      authorized: false,
      statusCode: 402,
      error: "Invalid X-PAYMENT payload format.",
      challenge,
    };
  }

  try {
    if (BigInt(receipt.amountAtomic) < BigInt(X402_PRICE_USDC_ATOMIC)) {
      return {
        authorized: false,
        statusCode: 402,
        error: `Insufficient x402 payment: got ${receipt.amountAtomic} atomic USDC, required >= ${X402_PRICE_USDC_ATOMIC}.`,
        challenge,
      };
    }
  } catch {
    return {
      authorized: false,
      statusCode: 402,
      error: "Malformed amountAtomic in X-PAYMENT header.",
      challenge,
    };
  }

  if (!input.verifyOnChainTx) {
    return {
      authorized: false,
      statusCode: 402,
      error:
        "On-chain payment verification is not configured on this server; X-PAYMENT receipts cannot be accepted.",
      challenge,
    };
  }

  let check: X402OnChainCheck;
  try {
    check = await input.verifyOnChainTx(receipt);
  } catch (err) {
    check = {
      ok: false,
      reason: `RPC lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!check.ok) {
    return {
      authorized: false,
      statusCode: 402,
      error: `On-chain USDC payment verification failed for tx ${receipt.txSignature}: ${check.reason}`,
      challenge,
    };
  }

  return {
    authorized: true,
    paymentMode: "ONCHAIN_USDC",
    receiptId: `x402_${randomBytes(6).toString("hex")}`,
    txSignature: receipt.txSignature,
    payer: receipt.payer,
  };
}

export type X402OnChainCheck = { ok: true } | { ok: false; reason: string };

function ownerMintDelta(
  tx: ParsedTransactionWithMeta,
  owner: string,
  mint: string,
): bigint {
  const sum = (rows: TokenBalance[] | null | undefined): bigint =>
    (rows ?? []).reduce(
      (acc, b) =>
        b.owner === owner && b.mint === mint
          ? acc + BigInt(b.uiTokenAmount.amount)
          : acc,
      0n,
    );
  return sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
}

/**
 * Pure check of a fetched transaction against an x402 receipt: the tx must
 * have succeeded, be recent, move at least minAmountAtomic of the USDC mint
 * into payTo, and take it out of the claimed payer.
 */
export function checkUsdcPaymentTransaction(
  tx: ParsedTransactionWithMeta | null,
  opts: {
    payTo: string;
    payer: string;
    usdcMint: string;
    minAmountAtomic: bigint;
    maxAgeSec: number;
    nowSec?: number;
  },
): X402OnChainCheck {
  if (!tx || !tx.meta) {
    return { ok: false, reason: "transaction not found or not yet confirmed" };
  }
  if (tx.meta.err) {
    return { ok: false, reason: "transaction failed on-chain" };
  }
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof tx.blockTime !== "number") {
    return { ok: false, reason: "transaction has no block time" };
  }
  if (nowSec - tx.blockTime > opts.maxAgeSec) {
    return {
      ok: false,
      reason: `transaction is older than ${opts.maxAgeSec}s`,
    };
  }
  const received = ownerMintDelta(tx, opts.payTo, opts.usdcMint);
  if (received < opts.minAmountAtomic) {
    return {
      ok: false,
      reason: `payTo received ${received} atomic USDC, required >= ${opts.minAmountAtomic}`,
    };
  }
  const sent = -ownerMintDelta(tx, opts.payer, opts.usdcMint);
  if (sent < opts.minAmountAtomic) {
    return {
      ok: false,
      reason: `claimed payer ${opts.payer} did not send the USDC`,
    };
  }
  return { ok: true };
}

/**
 * Builds the verifyOnChainTx callback used by the HTTP gate: fetches the tx
 * over RPC, checks it, then claims its signature once so a receipt cannot be
 * replayed.
 */
export function createOnChainUsdcVerifier(opts: {
  connection: Connection;
  payTo: string;
  network?: "solana-devnet" | "solana-mainnet";
  maxAgeSec?: number;
  claimSignature: (txSignature: string, payer: string) => boolean;
}): (receipt: X402PaymentReceipt) => Promise<X402OnChainCheck> {
  const usdcMint =
    opts.network === "solana-mainnet"
      ? SOLANA_MAINNET_USDC_MINT
      : SOLANA_DEVNET_USDC_MINT;
  return async (receipt) => {
    const tx = await opts.connection.getParsedTransaction(receipt.txSignature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    const check = checkUsdcPaymentTransaction(tx, {
      payTo: opts.payTo,
      payer: receipt.payer,
      usdcMint,
      minAmountAtomic: BigInt(X402_PRICE_USDC_ATOMIC),
      maxAgeSec: opts.maxAgeSec ?? 15 * 60,
    });
    if (!check.ok) return check;
    if (!opts.claimSignature(receipt.txSignature, receipt.payer)) {
      return { ok: false, reason: "payment already used (replay rejected)" };
    }
    return { ok: true };
  };
}
