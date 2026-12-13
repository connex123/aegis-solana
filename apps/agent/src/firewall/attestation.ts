import { canonicalJson } from "../ledger/evidenceCapture.js";
import {
  verifyEd25519SignatureHex,
  type AegisSigner,
} from "../ledger/merkleProof.js";

export type SwapVerdict = "ALLOW" | "WARN" | "BLOCK";

export interface SwapAttestationPayload {
  attestationVersion: "aegis-swap-v1";
  inputMint: string;
  outputMint: string;
  amountAtomic: string;
  verdict: SwapVerdict;
  reasons: string[];
  quoteVsOracleBps: number | null;
  maxDeviationBps: number;
  evidenceRootSha256: string;
  issuedAtUtc: string;
}

export interface SignedSwapAttestation {
  payload: SwapAttestationPayload;
  signerPubkey: string;
  ed25519Signature: string;
}

export function signSwapAttestation(
  signer: AegisSigner,
  payload: SwapAttestationPayload,
): SignedSwapAttestation {
  const canonical = canonicalJson(payload);
  const ed25519Signature = signer.signHex(canonical);
  return {
    payload,
    signerPubkey: signer.pubkeyBase58,
    ed25519Signature,
  };
}

export function verifySwapAttestation(
  attestation: SignedSwapAttestation,
): boolean {
  const canonical = canonicalJson(attestation.payload);
  return verifyEd25519SignatureHex(
    canonical,
    attestation.ed25519Signature,
    attestation.signerPubkey,
  );
}
