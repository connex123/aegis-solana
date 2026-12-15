import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { loadConfig, type AegisConfig } from "./config.js";
import { createAegisGuardMcpServer } from "./mcp/aegisGuardServer.js";
import { AegisDatabase } from "./ledger/db.js";
import { EvidenceCapture, rowToEvidenceRecord } from "./ledger/evidenceCapture.js";
import { FactExtractor, type VerifiedClaim } from "./ledger/factExtractor.js";
import {
  createAegisSigner,
  verifyProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "./ledger/merkleProof.js";
import {
  CoinGeckoMcpClient,
  type ProvenanceStep,
} from "./coingecko/mcpClient.js";
import { CoinGeckoRestClient } from "./coingecko/restClient.js";
import { WsMonitor, type WatchtowerTriggerEvent } from "./coingecko/wsMonitor.js";
import { LpRugDetector } from "./watchtower/lpRugDetector.js";
import {
  InvalidMintAddressError,
  TokenRadar,
} from "./watchtower/tokenRadar.js";
import { WatchtowerInvestigator } from "./watchtower/investigator.js";
import { JupiterClient } from "./firewall/jupiterClient.js";
import { SolanaRpcService } from "./firewall/solanaRpc.js";
import {
  SOL_MINT,
  SwapVerifier,
  USDC_MINT,
  type SwapVerifyRequest,
} from "./firewall/swapVerifier.js";
import {
  createOnChainUsdcVerifier,
  verifyX402Gate,
} from "./firewall/x402Gate.js";
import { runRogueAgentSimulation } from "./firewall/rogueAgent.js";
import {
  PolicyEvaluator,
  type TreasuryPolicy,
} from "./treasury/policyEvaluator.js";
import { SquadsProposer } from "./treasury/squadsProposer.js";
import { AdversarialAuditSuite } from "./audit/adversarialSuite.js";
import { DEFAULT_TREASURY_POLICY, MAINNET_PRESETS } from "./presets.js";

export interface AegisServices {
  config: AegisConfig;
  db: AegisDatabase;
  signer: AegisSigner;
  evidenceCapture: EvidenceCapture;
  factExtractor: FactExtractor;
  mcpClient: CoinGeckoMcpClient;
  restClient: CoinGeckoRestClient;
  wsMonitor: WsMonitor;
  lpRugDetector: LpRugDetector;
  tokenRadar: TokenRadar;
  investigator: WatchtowerInvestigator;
  jupiterClient: JupiterClient;
  solanaRpc: SolanaRpcService;
  swapVerifier: SwapVerifier;
  policyEvaluator: PolicyEvaluator;
  squadsProposer: SquadsProposer;
  auditSuite: AdversarialAuditSuite;
}

export interface BuildServerOptions {
  config?: AegisConfig;
  dbPath?: string;
  disableAutoWsStart?: boolean;
  restClient?: CoinGeckoRestClient;
  jupiterClient?: JupiterClient;
  solanaRpc?: SolanaRpcService;
}

const DEFAULT_LIVE_POOL =
  MAINNET_PRESETS.pools.find((p) => p.dex === "orca")?.poolAddress ??
  MAINNET_PRESETS.pools[0].poolAddress;
const SYNTHETIC_DEMO_POOL = MAINNET_PRESETS.pools[0].poolAddress;

export function buildServer(options: BuildServerOptions = {}): {
  app: FastifyInstance;
  services: AegisServices;
} {
  const config = options.config ?? loadConfig();
  const db = new AegisDatabase(options.dbPath ?? config.dbPath);
  const evidenceCapture = new EvidenceCapture(db);
  const factExtractor = new FactExtractor(db);
  const signer = createAegisSigner(config.aegisSignerSecretKey);

  const mcpClient = new CoinGeckoMcpClient({
    apiKey: config.coingeckoApiKey,
    environment: config.coingeckoEnv,
    evidenceCapture,
  });
  const restClient =
    options.restClient ??
    new CoinGeckoRestClient({
      apiKey: config.coingeckoApiKey,
      evidenceCapture,
    });
  const wsMonitor = new WsMonitor({
    apiKey: config.coingeckoApiKey,
    evidenceCapture,
  });
  const lpRugDetector = new LpRugDetector(restClient, factExtractor);
  const jupiterClient =
    options.jupiterClient ??
    new JupiterClient({
      apiKey: config.jupiterApiKey,
      evidenceCapture,
    });
  const solanaRpc =
    options.solanaRpc ??
    new SolanaRpcService({
      mainnetUrl: config.solanaMainnetRpcUrl,
      devnetUrl: config.solanaDevnetRpcUrl,
      evidenceCapture,
    });
  const tokenRadar = new TokenRadar({
    db,
    factExtractor,
    signer,
    restClient,
    solanaRpc,
    lpRugDetector,
  });
  const investigator = new WatchtowerInvestigator({
    db,
    signer,
    anthropicApiKey: config.anthropicApiKey,
    anthropicModel: config.anthropicModel,
    anthropicBaseUrl: config.anthropicBaseUrl,
    restClient,
    mcpClient,
  });
  const swapVerifier = new SwapVerifier({
    db,
    evidenceCapture,
    factExtractor,
    signer,
    restClient,
    jupiterClient,
    solanaRpc,
    lpRugDetector,
  });
  const policyEvaluator = new PolicyEvaluator({
    restClient,
    factExtractor,
    lpRugDetector,
  });
  const squadsProposer = new SquadsProposer({
    db,
    signer,
    jupiterClient,
    solanaRpc,
    swapVerifier,
  });
  const auditSuite = new AdversarialAuditSuite({
    db,
    evidenceCapture,
    factExtractor,
    signer,
    restClient,
    lpRugDetector,
    investigator,
    swapVerifier,
    policyEvaluator,
    squadsProposer,
    coingeckoApiKey: config.coingeckoApiKey,
  });

  const services: AegisServices = {
    config,
    db,
    signer,
    evidenceCapture,
    factExtractor,
    mcpClient,
    restClient,
    wsMonitor,
    lpRugDetector,
    tokenRadar,
    investigator,
    jupiterClient,
    solanaRpc,
    swapVerifier,
    policyEvaluator,
    squadsProposer,
    auditSuite,
  };

  let activePolicy: TreasuryPolicy = { ...DEFAULT_TREASURY_POLICY };
  const recentEvents: WatchtowerTriggerEvent[] = [];
  wsMonitor.on("trigger", (ev: WatchtowerTriggerEvent) => {
    recentEvents.unshift(ev);
    if (recentEvents.length > 50) recentEvents.pop();
  });

  if (!options.disableAutoWsStart && config.coingeckoApiKey) {
    wsMonitor.start(MAINNET_PRESETS.pools.map((p) => p.poolAddress));
  }

  const app = Fastify({ logger: false });
  app.register(cors, { origin: true });

  app.addHook("onClose", async () => {
    wsMonitor.stop();
    await mcpClient.close();
    db.close();
  });

  app.get("/health", async () => ({
    status: "ok",
    service: "aegis-v2-agent",
    signerPubkey: signer.pubkeyBase58,
    coingeckoConfigured: Boolean(config.coingeckoApiKey),
    anthropicConfigured: Boolean(config.anthropicApiKey),
    x402SandboxEnabled: config.x402SandboxEnabled,
    mcpEndpoint: "/mcp",
    wsQuota: wsMonitor.getQuotaStatus(),
    attribution: "Onchain intelligence & market data powered by CoinGecko",
  }));

  app.get("/api/presets", async () => ({
    presets: MAINNET_PRESETS,
    policy: activePolicy,
    signerPubkey: signer.pubkeyBase58,
    attribution: "Onchain intelligence & market data powered by CoinGecko",
  }));

  app.get("/api/policy", async () => ({ policy: activePolicy }));

  const PolicyUpdateSchema = z.object({
    maxSingleAssetPct: z.number().min(5).max(100),
    minStablecoinRunwayMonths: z.number().min(1).max(60),
    monthlyBurnUsd: z.number().min(100),
    maxPoolDepthPct: z.number().min(0.1).max(2),
    blockOnLpDrain: z.boolean(),
    defaultInputMint: z.string().min(32),
    defaultOutputMint: z.string().min(32),
  });

  app.put("/api/policy", async (req, reply) => {
    const parsed = PolicyUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    activePolicy = parsed.data;
    return { policy: activePolicy };
  });

  app.get("/api/watchtower/stream", async (req, reply) => {
    wsMonitor.addClient();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    const writeSse = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeSse("status", {
      wsQuota: wsMonitor.getQuotaStatus(),
      recentEvents: recentEvents.slice(0, 15),
    });

    const onTrigger = (ev: WatchtowerTriggerEvent) => {
      writeSse("trigger", ev);
    };
    wsMonitor.on("trigger", onTrigger);

    const heartbeat = setInterval(() => {
      writeSse("heartbeat", {
        ts: new Date().toISOString(),
        wsQuota: wsMonitor.getQuotaStatus(),
      });
    }, 15_000);

    req.raw.on("close", () => {
      clearInterval(heartbeat);
      wsMonitor.off("trigger", onTrigger);
      wsMonitor.removeClient();
    });

    return reply;
  });

  app.post("/api/watchtower/evaluate", async (req, reply) => {
    const body = (req.body ?? {}) as {
      walletAddress?: string;
      poolAddress?: string;
    };
    const walletAddress =
      body.walletAddress?.trim() || MAINNET_PRESETS.wallets[0].address;
    wsMonitor.touchActivity();
    try {
      const result = await policyEvaluator.evaluate({
        walletAddress,
        policy: activePolicy,
        poolAddress: body.poolAddress?.trim(),
      });
      return result;
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/watchtower/inspect-pool", async (req, reply) => {
    const body = (req.body ?? {}) as { poolAddress?: string };
    const poolAddress = body.poolAddress?.trim() || DEFAULT_LIVE_POOL;
    wsMonitor.subscribePools([poolAddress]);
    try {
      const res = await lpRugDetector.inspectPoolLiquidity({
        poolAddress,
        subjectId: `pool_${poolAddress.slice(0, 12)}`,
      });
      return res;
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/watchtower/inspect-token", async (req, reply) => {
    const body = (req.body ?? {}) as {
      mintAddress?: string;
      poolAddress?: string;
    };
    if (!body.mintAddress?.trim()) {
      return reply.status(400).send({ error: "mintAddress is required" });
    }
    wsMonitor.touchActivity();
    try {
      return await tokenRadar.inspectToken({
        mintAddress: body.mintAddress.trim(),
        poolAddress: body.poolAddress?.trim(),
      });
    } catch (err) {
      return reply.status(err instanceof InvalidMintAddressError ? 400 : 502).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get("/api/incidents", async () => {
    const rows = db.listIncidentBriefs(30);
    return {
      incidents: rows.map((r) => ({
        briefId: r.brief_id,
        title: r.title,
        severity: r.severity,
        subjectAddress: r.subject_address,
        prose: r.prose,
        claims: JSON.parse(r.claims_json) as VerifiedClaim[],
        provenance: JSON.parse(r.provenance_json),
        hallucinationAttempts: r.hallucination_attempts,
        usedFallback: Boolean(r.used_fallback),
        proofBundleId: r.proof_bundle_id,
        createdAtUtc: r.created_at_utc,
      })),
    };
  });

  app.get("/api/incidents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.getIncidentBriefById(id);
    if (!row) {
      return reply.status(404).send({ error: "Incident brief not found" });
    }
    const bundleRow = row.proof_bundle_id
      ? db.getProofBundleById(row.proof_bundle_id)
      : undefined;
    const hallucinationEvents = db
      .listHallucinationEvents(undefined, 50)
      .filter((h) => h.subject_id.includes(row.subject_address.slice(0, 8)));

    const proofBundle = bundleRow
      ? (JSON.parse(bundleRow.bundle_json) as AegisProofBundle)
      : null;
    const catalysts = Array.isArray(proofBundle?.outputPayload?.catalysts)
      ? proofBundle.outputPayload.catalysts
      : [];

    return {
      briefId: row.brief_id,
      title: row.title,
      severity: row.severity,
      subjectAddress: row.subject_address,
      prose: row.prose,
      claims: JSON.parse(row.claims_json) as VerifiedClaim[],
      catalysts,
      provenance: JSON.parse(row.provenance_json),
      hallucinationAttempts: row.hallucination_attempts,
      usedFallback: Boolean(row.used_fallback),
      hallucinationEvents: hallucinationEvents.map((h) => ({
        eventId: h.event_id,
        attemptNumber: h.attempt_number,
        rejectedProse: h.rejected_prose,
        violations: JSON.parse(h.violations_json),
        createdAtUtc: h.created_at_utc,
      })),
      proofBundle,
      createdAtUtc: row.created_at_utc,
    };
  });

  app.post("/api/incidents/investigate", async (req, reply) => {
    const body = (req.body ?? {}) as {
      poolAddress?: string;
      coinId?: string;
      injectHallucination?: boolean;
      useSyntheticDemoPool?: boolean;
    };
    // Live checks default to a deep, active pool; the synthetic demo keeps its
    // own small PumpSwap pool so fake figures never sit on SOL/USDC's address.
    const poolAddress =
      body.poolAddress?.trim() ||
      (body.useSyntheticDemoPool ? SYNTHETIC_DEMO_POOL : DEFAULT_LIVE_POOL);
    wsMonitor.touchActivity();

    try {
      let lpRes;
      const trace: ProvenanceStep[] = [];
      const synthetic = Boolean(body.useSyntheticDemoPool || !config.coingeckoApiKey);
      if (synthetic) {
        const demoPoolEv = evidenceCapture.capture({
          sourceType: "INJECTED",
          endpoint: `/onchain/networks/solana/pools/${poolAddress}`,
          payload: {
            data: {
              attributes: {
                reserve_in_usd: "180000.00",
                price_change_percentage: { m15: "-19.40" },
                volume_usd: { h24: "640000.00" },
              },
              relationships: { dex: { data: { id: "pumpswap" } } },
            },
          },
        });
        const demoEventsEv = evidenceCapture.capture({
          sourceType: "INJECTED",
          endpoint: `/onchain/networks/solana/pools/${poolAddress}/liquidity_events`,
          payload: {
            data: [
              {
                id: "demo_rm_1",
                attributes: {
                  kind: "remove",
                  volume_in_usd: "68000.00",
                  timestamp: new Date().toISOString(),
                },
              },
            ],
          },
        });
        lpRes = await lpRugDetector.inspectPoolLiquidity({
          poolAddress,
          subjectId: `inc_${poolAddress.slice(0, 10)}`,
          sourceLabel: "ADVERSARIAL_INJECTED",
          injectedPoolEvidence: demoPoolEv,
          injectedEventsEvidence: demoEventsEv,
          trace,
        });
      } else {
        lpRes = await lpRugDetector.inspectPoolLiquidity({
          poolAddress,
          subjectId: `inc_${poolAddress.slice(0, 10)}`,
          sourceLabel: "LIVE_COINGECKO",
          trace,
        });
      }

      const brief = await investigator.investigate({
        subjectId: `inc_${poolAddress.slice(0, 10)}`,
        subjectAddress: poolAddress,
        // Synthetic pool figures must never pass for live telemetry.
        title: synthetic
          ? `SYNTHETIC DEMO DATA: Liquidity Investigation (${poolAddress.slice(0, 8)}...)`
          : `Market & Liquidity Investigation (${poolAddress.slice(0, 8)}...)`,
        severity: lpRes.alertTriggered ? "CRITICAL" : "INFO",
        claims: lpRes.claims,
        evidenceIds: lpRes.evidenceIds,
        trace,
        coinId: body.coinId ?? "solana",
        injectHallucination: body.injectHallucination
          ? "Unverified social post claims $42.5M was bridged off-chain."
          : undefined,
      });

      return brief;
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get("/api/evidence/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.getEvidenceById(id);
    if (!row) {
      return reply.status(404).send({ error: "Evidence record not found" });
    }
    return rowToEvidenceRecord(row);
  });

  app.get("/api/proposals", async () => {
    const rows = db.listSquadsProposals(50);
    return {
      proposals: rows.map((r) => ({
        proposalId: r.proposal_id,
        vaultAddress: r.vault_address,
        multisigPda: r.multisig_pda,
        transactionIndex: r.transaction_index,
        inputMint: r.input_mint,
        outputMint: r.output_mint,
        amountUsd: r.amount_usd,
        trancheIndex: r.tranche_index,
        trancheTotal: r.tranche_total,
        status: r.status,
        simulation: JSON.parse(r.simulation_json),
        explorerUrl: r.explorer_url,
        proofBundleId: r.proof_bundle_id,
        createdAtUtc: r.created_at_utc,
      })),
    };
  });

  app.post("/api/proposals/stage", async (req, reply) => {
    const body = (req.body ?? {}) as {
      multisigPda?: string;
      creatorPubkey?: string;
      transactionIndex?: number;
      inputMint?: string;
      outputMint?: string;
      rebalanceUsd?: number;
      poolReserveUsd?: number;
      network?: "devnet" | "mainnet";
      safeTestMode?: boolean;
    };
    try {
      const result = await squadsProposer.stageRebalanceProposal({
        multisigPda:
          body.multisigPda ?? MAINNET_PRESETS.devnetSquads.multisigPda,
        creatorPubkey:
          body.creatorPubkey ?? MAINNET_PRESETS.devnetSquads.creatorPubkey,
        transactionIndex: body.transactionIndex ?? Math.floor(Date.now() / 1000),
        inputMint: body.inputMint ?? activePolicy.defaultInputMint,
        outputMint: body.outputMint ?? activePolicy.defaultOutputMint,
        rebalanceUsd: body.rebalanceUsd ?? 24_000,
        poolReserveUsd: body.poolReserveUsd ?? 500_000,
        maxPoolDepthPct: activePolicy.maxPoolDepthPct,
        network: body.network ?? "devnet",
        swapVerifyOverrides: body.safeTestMode
          ? {
              oraclePriceUsd: 100,
              jupiterEffectivePriceUsd: 100.1,
              mintAuthority: null,
              freezeAuthority: null,
              sourceLabel: "ADVERSARIAL_INJECTED",
            }
          : undefined,
      });
      return result;
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const x402Verifier = createOnChainUsdcVerifier({
    connection: solanaRpc.getConnection("devnet"),
    payTo: signer.pubkeyBase58,
    network: "solana-devnet",
    claimSignature: (sig, payer) => db.claimX402Payment(sig, payer),
  });

  app.post("/v1/x402/verify-swap", async (req, reply) => {
    const paymentHeader = req.headers["x-payment"] as string | undefined;
    const sandboxHeader = req.headers["x-aegis-sandbox"] as string | undefined;

    const gate = await verifyX402Gate({
      paymentHeader,
      sandboxHeader,
      sandboxEnabled: config.x402SandboxEnabled,
      payToPubkey: signer.pubkeyBase58,
      network: "solana-devnet",
      resource: "/v1/x402/verify-swap",
      verifyOnChainTx: x402Verifier,
    });

    if (!gate.authorized) {
      return reply.status(402).send({
        error: gate.error,
        challenge: gate.challenge,
      });
    }

    const body = (req.body ?? {}) as Partial<SwapVerifyRequest>;
    if (!body.inputMint || !body.outputMint || !body.amountAtomic) {
      return reply.status(400).send({
        error: "inputMint, outputMint, and amountAtomic are required",
      });
    }

    const result = await swapVerifier.verifySolanaSwap({
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      amountAtomic: String(body.amountAtomic),
      maxDeviationBps: body.maxDeviationBps,
      takerPubkey: body.takerPubkey,
      poolAddress: body.poolAddress,
      overrides: body.overrides,
    });

    return {
      ...result,
      x402Payment: gate,
    };
  });

  app.post("/api/firewall/rogue-demo", async (req) => {
    const body = (req.body ?? {}) as {
      scenario?: "quote_spoof" | "mint_honeypot";
    };
    const scenario = body.scenario ?? "quote_spoof";

    const swapRequest: SwapVerifyRequest =
      scenario === "mint_honeypot"
        ? {
            inputMint: SOL_MINT,
            outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
            amountAtomic: "2000000000",
            overrides: {
              oraclePriceUsd: 1.0,
              jupiterEffectivePriceUsd: 1.001,
              mintAuthority: MAINNET_PRESETS.devnetSquads.creatorPubkey,
              freezeAuthority: null,
              sourceLabel: "ADVERSARIAL_INJECTED",
            },
          }
        : {
            inputMint: SOL_MINT,
            outputMint: USDC_MINT,
            amountAtomic: "5000000000",
            maxDeviationBps: 150,
            overrides: {
              oraclePriceUsd: 100.0,
              jupiterEffectivePriceUsd: 104.8,
              mintAuthority: null,
              freezeAuthority: null,
              sourceLabel: "ADVERSARIAL_INJECTED",
            },
          };

    return runRogueAgentSimulation({
      swapRequest,
      invokeVerifyHttp: async (headers, payload) => {
        const res = await app.inject({
          method: "POST",
          url: "/v1/x402/verify-swap",
          headers,
          payload,
        });
        return {
          status: res.statusCode,
          body: res.json() as Record<string, unknown>,
        };
      },
    });
  });

  app.post("/api/audit/run", async () => {
    wsMonitor.touchActivity();
    return auditSuite.run();
  });

  app.get("/api/audit/latest", async () => {
    const rows = db.listAuditRuns(1);
    if (rows.length === 0) {
      return { latest: null };
    }
    const r = rows[0];
    const bundleRow = r.proof_bundle_id
      ? db.getProofBundleById(r.proof_bundle_id)
      : undefined;
    return {
      latest: {
        runId: r.run_id,
        startedAtUtc: r.started_at_utc,
        completedAtUtc: r.completed_at_utc,
        passedCount: r.passed_count,
        totalCount: r.total_count,
        uncitedNumberCount: r.uncited_number_count,
        scenarios: JSON.parse(r.results_json),
        proofBundle: bundleRow
          ? (JSON.parse(bundleRow.bundle_json) as AegisProofBundle)
          : null,
      },
    };
  });

  app.get("/api/proof/:id/export", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.getProofBundleById(id);
    if (!row) {
      return reply.status(404).send({ error: "Proof bundle not found" });
    }
    reply.header("Content-Type", "application/json");
    reply.header(
      "Content-Disposition",
      `attachment; filename="${id}.aegis-proof.json"`,
    );
    return row.bundle_json;
  });

  app.post("/api/proof/verify", async (req, reply) => {
    try {
      const body = req.body as AegisProofBundle | { bundle: AegisProofBundle };
      const bundle =
        "bundle" in body && body.bundle
          ? body.bundle
          : (body as AegisProofBundle);
      return verifyProofBundle(bundle);
    } catch (err) {
      return reply.status(400).send({
        valid: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get("/mcp", async (req, reply) => {
    const accept = String(req.headers.accept ?? "");
    if (accept.includes("text/event-stream")) {
      return reply.status(405).send({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message:
            "Stateless MCP endpoint: send JSON-RPC POST requests to /mcp",
        },
        id: null,
      });
    }
    return {
      name: "aegis-guard-mcp",
      version: "2.1.0",
      transport: "streamable-http",
      stateless: true,
      endpoint: "/mcp",
      tools: [
        "inspect_solana_token",
        "verify_solana_swap",
        "verify_proof_bundle",
      ],
      quickstart: {
        claudeCode:
          "claude mcp add --transport http aegis-guard https://aegis-solana-agent.fly.dev/mcp",
      },
      attribution: "Onchain intelligence & market data powered by CoinGecko",
    };
  });

  app.delete("/mcp", async (_req, reply) => {
    return reply.status(405).send({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Stateless MCP endpoint: session termination not needed",
      },
      id: null,
    });
  });

  app.post("/mcp", async (req, reply) => {
    wsMonitor.touchActivity();
    const rawAccept = req.raw.headers.accept;
    const acceptStr = Array.isArray(rawAccept)
      ? rawAccept.join(", ")
      : String(rawAccept ?? "");
    if (
      !acceptStr.includes("application/json") ||
      !acceptStr.includes("text/event-stream")
    ) {
      req.raw.headers.accept = "application/json, text/event-stream";
    }

    reply.hijack();
    reply.raw.setHeader("Access-Control-Allow-Origin", "*");
    reply.raw.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    reply.raw.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, Authorization",
    );

    const mcpServer = createAegisGuardMcpServer({ swapVerifier, tokenRadar });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    reply.raw.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "Content-Type": "application/json" });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message:
                err instanceof Error ? err.message : "Internal MCP server error",
            },
            id: null,
          }),
        );
      }
    }
  });

  return { app, services };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isEntrypoint) {
  const { app, services } = buildServer();
  app
    .listen({ port: services.config.port, host: "0.0.0.0" })
    .then(() => {
      console.log(
        `Aegis v2 Agent listening on http://localhost:${services.config.port} (signer=${services.signer.pubkeyBase58})`,
      );
    })
    .catch((err) => {
      console.error("Failed to start Aegis v2 Agent:", err);
      process.exit(1);
    });
}
