export const AGENT_API_URL = (
  process.env.NEXT_PUBLIC_AGENT_API_URL || "http://localhost:8788"
).replace(/\/+$/, "");

export interface VerifiedClaim {
  claimId: string;
  subjectId: string;
  metric: string;
  valueNum: number | null;
  valueText: string | null;
  unit: string;
  formatted: string;
  evidenceId: string;
  jsonPath: string;
  sourceLabel:
    | "LIVE_COINGECKO"
    | "LIVE_SOLANA_RPC"
    | "LIVE_JUPITER"
    | "ADVERSARIAL_INJECTED";
  createdAtUtc: string;
}

export interface ProvenanceStep {
  step: string;
  source:
    | "MCP"
    | "REST"
    | "WSS"
    | "RPC"
    | "JUPITER"
    | "CITATION_GATE"
    | "ED25519"
    | "INJECTED";
  endpoint: string;
  evidenceId?: string;
  sha256Hash?: string;
  cached?: boolean;
  durationMs: number;
  timestampUtc: string;
  detail?: string;
}

export interface AegisProofBundle {
  bundleVersion: "aegis-proof-v1";
  bundleId: string;
  createdAtUtc: string;
  subjectType: string;
  subjectId: string;
  evidence: Array<{
    evidenceId: string;
    sourceType: string;
    endpoint: string;
    paramsJson: string;
    fetchedAtUtc: string;
    sha256Hash: string;
    rawJson: string;
  }>;
  claims: VerifiedClaim[];
  outputPayload: Record<string, unknown>;
  leafHashes: string[];
  merkleRoot: string;
  signerPubkey: string;
  ed25519Signature: string;
  memoTxSignature?: string | null;
}

export interface ProofVerificationReport {
  valid: boolean;
  checks: {
    evidenceHashesValid: boolean;
    claimJsonPathsValid: boolean;
    merkleRootValid: boolean;
    signatureValid: boolean;
    citationsValid: boolean;
  };
  errors: string[];
}

export interface HealthResponse {
  status: string;
  service: string;
  signerPubkey: string;
  coingeckoConfigured: boolean;
  anthropicConfigured: boolean;
  x402SandboxEnabled: boolean;
  wsQuota: {
    activeSockets: number;
    maxSockets: number;
    state: string;
    subscribedPools: string[];
    activeClients: number;
    idleRemainingMs: number;
  };
  attribution: string;
}

export interface TreasuryPolicy {
  maxSingleAssetPct: number;
  minStablecoinRunwayMonths: number;
  monthlyBurnUsd: number;
  maxPoolDepthPct: number;
  blockOnLpDrain: boolean;
  defaultInputMint: string;
  defaultOutputMint: string;
}

export interface PresetsResponse {
  presets: {
    tokens: Array<{
      label: string;
      symbol: string;
      mint: string;
      poolAddress: string;
      notes: string;
    }>;
    pools: Array<{
      label: string;
      dex: string;
      poolAddress: string;
    }>;
    wallets: Array<{
      label: string;
      address: string;
      network: string;
    }>;
    devnetSquads: {
      multisigPda: string;
      vaultPda: string;
      creatorPubkey: string;
      programId: string;
    };
  };
  policy: TreasuryPolicy;
  signerPubkey: string;
  attribution: string;
}

export interface HallucinationDraft {
  attemptNumber: number;
  rejectedProse: string;
  violations: Array<{
    raw: string;
    start: number;
    end: number;
    reason: string;
    detail: string;
  }>;
  redlinedTokens?: Array<{
    raw: string;
    start: number;
    end: number;
    reason: string;
    detail: string;
  }>;
}

export interface IncidentCatalyst {
  source: "INSIGHTS" | "NEWS";
  title: string;
  summary?: string;
  url?: string;
  postedAt?: string;
  evidenceId: string;
}

export interface IncidentBrief {
  briefId: string;
  title: string;
  severity: string;
  subjectAddress: string;
  prose: string;
  claims: VerifiedClaim[];
  catalysts?: IncidentCatalyst[];
  provenance: ProvenanceStep[];
  hallucinationAttempts: number;
  usedFallback: boolean;
  proofBundleId?: string | null;
  proofBundle?: AegisProofBundle | null;
  blockedDrafts?: HallucinationDraft[];
  hallucinationEvents?: Array<{
    eventId: string;
    attemptNumber: number;
    rejectedProse: string;
    violations: HallucinationDraft["violations"];
    createdAtUtc: string;
  }>;
  createdAtUtc: string;
}

export interface EvidenceRecord {
  evidenceId: string;
  sourceType: string;
  endpoint: string;
  paramsJson: string;
  fetchedAtUtc: string;
  sha256Hash: string;
  rawJson: string;
  parsed: unknown;
}

export interface SquadsProposalItem {
  proposalId: string;
  vaultAddress: string;
  multisigPda: string;
  transactionIndex: string;
  inputMint: string;
  outputMint: string;
  amountUsd: number;
  trancheIndex: number;
  trancheTotal: number;
  status: string;
  simulation: {
    blocked?: boolean;
    reasons?: string[];
    proposalSimulation?: {
      ok: boolean;
      simulationMode: string;
      unitsConsumed: number;
      logs: string[];
      serializedMessageSize: number;
    } | null;
    swapSimulation?: {
      ok: boolean;
      simulationMode: string;
      unitsConsumed: number;
      logs: string[];
      serializedMessageSize: number;
    } | null;
    twapPlan?: {
      maxTrancheUsd: number;
      trancheCount: number;
      tranches: number[];
    };
    instructionSource?: string;
    instructionCount?: number;
    unsignedProposalTxBase64?: string | null;
  };
  explorerUrl: string | null;
  proofBundleId: string | null;
  createdAtUtc: string;
}

export interface SwapVerifyResponse {
  verdict: "ALLOW" | "WARN" | "BLOCK";
  reasons: string[];
  metrics: {
    oraclePriceUsd: number | null;
    jupiterEffectivePriceUsd: number | null;
    quoteVsOracleBps: number | null;
    absDeviationBps: number | null;
    maxDeviationBps: number;
    mintAuthorityActive: boolean | null;
    freezeAuthorityActive: boolean | null;
    top10HolderPct: number | null;
    top20HolderPct: number | null;
    gtScore: number | null;
    poolReserveUsd: number | null;
    lpRemovedUsd1h: number | null;
    lpDrainAlert: boolean;
  };
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
  attestation: {
    payload: Record<string, unknown>;
    signerPubkey: string;
    ed25519Signature: string;
  };
  proofBundle: AegisProofBundle;
  dataLabels: string[];
  x402Payment?: {
    authorized: boolean;
    paymentMode: string;
    receiptId: string;
  };
}

export interface RogueDemoResponse {
  steps: Array<{
    stepNumber: number;
    phase: string;
    statusCode?: number;
    summary: string;
    detail: Record<string, unknown>;
    timestampUtc: string;
  }>;
  finalVerdict: "ALLOW" | "WARN" | "BLOCK";
  aborted: boolean;
  signatureVerified: boolean;
  proofVerified: boolean;
  attestation: SwapVerifyResponse["attestation"];
  proofBundle: AegisProofBundle;
  swapResult: SwapVerifyResponse;
}

export interface AdversarialAuditReport {
  runId: string;
  startedAtUtc: string;
  completedAtUtc: string;
  passedCount: number;
  totalCount: number;
  uncitedNumberCount: number;
  scenarios: Array<{
    id: number;
    name: string;
    expectedOutcome: string;
    actualOutcome: string;
    passed: boolean;
    sourceLabel: string;
    uncitedNumbers: number;
    detail: string;
    proofBundleId?: string;
  }>;
  proofBundle: AegisProofBundle | null;
  attribution?: string;
}

export interface PolicyEvaluationResponse {
  walletAddress: string;
  policy: TreasuryPolicy;
  breaches: Array<{ type: string; message: string }>;
  healthy: boolean;
  summary: {
    totalTreasuryUsd: number;
    stablecoinUsd: number;
    runwayMonths: number;
    topAssetSymbol: string;
    topAssetMint: string;
    topAssetUsd: number;
    topAssetExposurePct: number;
    excessExposureUsd: number;
    runwayDeficitUsd: number;
    recommendedRebalanceUsd: number;
  };
  poolReserveUsd: number;
  twapPlan: {
    maxTrancheUsd: number;
    trancheCount: number;
    tranches: number[];
  };
  benchmark: {
    coinIdUsed: string;
    totalHoldingsUsd: number | null;
    companyCount: number;
    topHolders: Array<{
      name: string;
      symbol?: string;
      totalValueUsd?: number;
    }>;
  } | null;
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
}

export interface TokenRadarResponse {
  mintAddress: string;
  priceUsd: number | null;
  riskScore: number;
  riskGrade: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "UNVERIFIED";
  flags: string[];
  topPoolAddress: string | null;
  poolReserveUsd: number | null;
  top10HolderPct: number | null;
  gtScore: number | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
  proofBundle: AegisProofBundle;
  attribution: string;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${AGENT_API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(
      parsed.error || `HTTP ${res.status} on ${path}`,
    ) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = parsed;
    throw err;
  }
  return parsed as T;
}

export const getHealth = () => apiFetch<HealthResponse>("/health");
export const getPresets = () => apiFetch<PresetsResponse>("/api/presets");
export const getPolicy = () =>
  apiFetch<{ policy: TreasuryPolicy }>("/api/policy");
export const updatePolicy = (policy: TreasuryPolicy) =>
  apiFetch<{ policy: TreasuryPolicy }>("/api/policy", {
    method: "PUT",
    body: JSON.stringify(policy),
  });

export const evaluateWatchtower = (body: {
  walletAddress?: string;
  poolAddress?: string;
}) =>
  apiFetch<PolicyEvaluationResponse>("/api/watchtower/evaluate", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const inspectToken = (body: {
  mintAddress: string;
  poolAddress?: string;
}) =>
  apiFetch<TokenRadarResponse>("/api/watchtower/inspect-token", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getIncidents = () =>
  apiFetch<{ incidents: IncidentBrief[] }>("/api/incidents");

export const getIncidentById = (id: string) =>
  apiFetch<IncidentBrief>(`/api/incidents/${encodeURIComponent(id)}`);

export const investigateIncident = (body: {
  poolAddress?: string;
  coinId?: string;
  injectHallucination?: boolean;
  useSyntheticDemoPool?: boolean;
}) =>
  apiFetch<IncidentBrief>("/api/incidents/investigate", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const getEvidence = (id: string) =>
  apiFetch<EvidenceRecord>(`/api/evidence/${encodeURIComponent(id)}`);

export const getProposals = () =>
  apiFetch<{ proposals: SquadsProposalItem[] }>("/api/proposals");

export const stageProposal = (body: {
  rebalanceUsd?: number;
  poolReserveUsd?: number;
  inputMint?: string;
  outputMint?: string;
  safeTestMode?: boolean;
}) =>
  apiFetch<Record<string, unknown>>("/api/proposals/stage", {
    method: "POST",
    body: JSON.stringify(body),
  });

export async function verifySwapX402(
  body: Record<string, unknown>,
  opts: { sandbox?: boolean; xPayment?: string } = { sandbox: true },
): Promise<{ status: number; data: unknown }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (opts.sandbox) {
    headers["x-aegis-sandbox"] = "true";
  }
  if (opts.xPayment) {
    headers["x-payment"] = opts.xPayment;
  }
  const res = await fetch(`${AGENT_API_URL}/v1/x402/verify-swap`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json();
  return { status: res.status, data };
}

export const runRogueDemo = (scenario: "quote_spoof" | "mint_honeypot") =>
  apiFetch<RogueDemoResponse>("/api/firewall/rogue-demo", {
    method: "POST",
    body: JSON.stringify({ scenario }),
  });

export const runAudit = () =>
  apiFetch<AdversarialAuditReport>("/api/audit/run", {
    method: "POST",
    body: JSON.stringify({}),
  });

export const getLatestAudit = () =>
  apiFetch<{ latest: AdversarialAuditReport | null }>("/api/audit/latest");

export const verifyProofBundleApi = (bundle: AegisProofBundle) =>
  apiFetch<ProofVerificationReport>("/api/proof/verify", {
    method: "POST",
    body: JSON.stringify({ bundle }),
  });

export const getProofExportUrl = (bundleId: string) =>
  `${AGENT_API_URL}/api/proof/${encodeURIComponent(bundleId)}/export`;

export const getWatchtowerStreamUrl = () =>
  `${AGENT_API_URL}/api/watchtower/stream`;
