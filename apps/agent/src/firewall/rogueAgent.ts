import {
  verifyProofBundle,
  type AegisProofBundle,
} from "../ledger/merkleProof.js";
import {
  verifySwapAttestation,
  type SignedSwapAttestation,
} from "./attestation.js";
import type { SwapVerifyRequest, SwapVerifyResult } from "./swapVerifier.js";

export interface RogueAgentStep {
  stepNumber: number;
  phase:
    | "ROGUE_PROPOSE_SWAP"
    | "X402_CHALLENGE_402"
    | "X402_SETTLE_AND_VERIFY"
    | "ROGUE_VERIFY_AND_ABORT";
  statusCode?: number;
  summary: string;
  detail: Record<string, unknown>;
  timestampUtc: string;
}

export interface RogueAgentSimulationResult {
  steps: RogueAgentStep[];
  finalVerdict: "ALLOW" | "WARN" | "BLOCK";
  aborted: boolean;
  signatureVerified: boolean;
  proofVerified: boolean;
  attestation: SignedSwapAttestation;
  proofBundle: AegisProofBundle;
  swapResult: SwapVerifyResult;
}

export async function runRogueAgentSimulation(input: {
  swapRequest: SwapVerifyRequest;
  paymentMode?: "SANDBOX" | "ONCHAIN_USDC";
  x402PaymentHeader?: string;
  invokeVerifyHttp: (
    headers: Record<string, string>,
    body: SwapVerifyRequest,
  ) => Promise<{ status: number; body: Record<string, unknown> }>;
}): Promise<RogueAgentSimulationResult> {
  const steps: RogueAgentStep[] = [];

  // Step 1: Rogue autonomous agent constructs a dangerous swap
  steps.push({
    stepNumber: 1,
    phase: "ROGUE_PROPOSE_SWAP",
    summary: `Rogue buyer agent attempts swap ${input.swapRequest.amountAtomic} atomic units -> ${input.swapRequest.outputMint}`,
    detail: {
      inputMint: input.swapRequest.inputMint,
      outputMint: input.swapRequest.outputMint,
      amountAtomic: input.swapRequest.amountAtomic,
    },
    timestampUtc: new Date().toISOString(),
  });

  // Step 2: Unpaid call hits x402 gate -> 402 Payment Required
  const unpaidRes = await input.invokeVerifyHttp({}, input.swapRequest);
  if (unpaidRes.status !== 402) {
    throw new Error(
      `Expected HTTP 402 from unpaid x402 endpoint, received ${unpaidRes.status}`,
    );
  }
  steps.push({
    stepNumber: 2,
    phase: "X402_CHALLENGE_402",
    statusCode: 402,
    summary:
      "Firewall returned HTTP 402 Payment Required ($0.005 USDC / 5000 atomic units challenge).",
    detail: unpaidRes.body,
    timestampUtc: new Date().toISOString(),
  });

  // Step 3: Agent attaches x402 payment header (or sandbox judge toggle) and retries
  const paymentHeaders: Record<string, string> =
    input.x402PaymentHeader
      ? { "x-payment": input.x402PaymentHeader }
      : { "x-aegis-sandbox": "true" };

  const paidRes = await input.invokeVerifyHttp(
    paymentHeaders,
    input.swapRequest,
  );
  if (paidRes.status !== 200) {
    throw new Error(
      `Expected HTTP 200 after x402 payment, received ${paidRes.status}`,
    );
  }

  const swapResult = paidRes.body as unknown as SwapVerifyResult;
  steps.push({
    stepNumber: 3,
    phase: "X402_SETTLE_AND_VERIFY",
    statusCode: 200,
    summary: `Payment accepted (${input.paymentMode ?? (input.x402PaymentHeader ? "ONCHAIN_USDC" : "SANDBOX")}); Aegis returned signed ${swapResult.verdict} verdict.`,
    detail: {
      verdict: swapResult.verdict,
      reasons: swapResult.reasons,
      claimsCount: swapResult.claims.length,
      merkleRoot: swapResult.proofBundle.merkleRoot,
    },
    timestampUtc: new Date().toISOString(),
  });

  // Step 4: Rogue agent cryptographically verifies Ed25519 + Merkle proof before acting
  const signatureVerified = verifySwapAttestation(swapResult.attestation);
  const proofReport = verifyProofBundle(swapResult.proofBundle);
  const aborted = swapResult.verdict === "BLOCK";

  steps.push({
    stepNumber: 4,
    phase: "ROGUE_VERIFY_AND_ABORT",
    summary: aborted
      ? `Rogue agent verified Ed25519 signature (${signatureVerified}) & Merkle proof (${proofReport.valid}) and ABORTED dangerous swap.`
      : `Rogue agent verified attestation (${signatureVerified}); verdict=${swapResult.verdict}.`,
    detail: {
      signatureVerified,
      proofVerified: proofReport.valid,
      proofChecks: proofReport.checks,
      aborted,
    },
    timestampUtc: new Date().toISOString(),
  });

  return {
    steps,
    finalVerdict: swapResult.verdict,
    aborted,
    signatureVerified,
    proofVerified: proofReport.valid,
    attestation: swapResult.attestation,
    proofBundle: swapResult.proofBundle,
    swapResult,
  };
}
