import { randomBytes } from "node:crypto";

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
  verifyOnChainTx?: (receipt: X402PaymentReceipt) => Promise<boolean>;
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

  if (input.verifyOnChainTx) {
    const validOnChain = await input.verifyOnChainTx(receipt);
    if (!validOnChain) {
      return {
        authorized: false,
        statusCode: 402,
        error: `On-chain USDC payment verification failed for tx ${receipt.txSignature}.`,
        challenge,
      };
    }
  }

  return {
    authorized: true,
    paymentMode: "ONCHAIN_USDC",
    receiptId: `x402_${randomBytes(6).toString("hex")}`,
    txSignature: receipt.txSignature,
    payer: receipt.payer,
  };
}
