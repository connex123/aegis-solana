import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "../config.js";
import { AegisDatabase } from "../ledger/db.js";
import { EvidenceCapture } from "../ledger/evidenceCapture.js";
import { FactExtractor } from "../ledger/factExtractor.js";
import {
  createAegisSigner,
  verifyProofBundle,
  type AegisProofBundle,
} from "../ledger/merkleProof.js";
import { CoinGeckoRestClient } from "../coingecko/restClient.js";
import { LpRugDetector } from "../watchtower/lpRugDetector.js";
import {
  assertValidSolanaAddress,
  TokenRadar,
} from "../watchtower/tokenRadar.js";
import { JupiterClient } from "../firewall/jupiterClient.js";
import { SolanaRpcService } from "../firewall/solanaRpc.js";
import { SwapVerifier } from "../firewall/swapVerifier.js";

export interface AegisGuardDependencies {
  swapVerifier: SwapVerifier;
  tokenRadar: TokenRadar;
}

export function buildDefaultGuardDependencies(): {
  db: AegisDatabase;
  deps: AegisGuardDependencies;
} {
  const config = loadConfig();
  const db = new AegisDatabase(config.dbPath);
  const evidenceCapture = new EvidenceCapture(db);
  const factExtractor = new FactExtractor(db);
  const signer = createAegisSigner(config.aegisSignerSecretKey);
  const restClient = new CoinGeckoRestClient({
    apiKey: config.coingeckoApiKey,
    evidenceCapture,
  });
  const jupiterClient = new JupiterClient({
    apiKey: config.jupiterApiKey,
    evidenceCapture,
  });
  const solanaRpc = new SolanaRpcService({
    mainnetUrl: config.solanaMainnetRpcUrl,
    devnetUrl: config.solanaDevnetRpcUrl,
    evidenceCapture,
  });
  const lpRugDetector = new LpRugDetector(restClient, factExtractor);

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

  const tokenRadar = new TokenRadar({
    db,
    factExtractor,
    signer,
    restClient,
    solanaRpc,
    lpRugDetector,
  });

  return { db, deps: { swapVerifier, tokenRadar } };
}

export function createAegisGuardMcpServer(deps: AegisGuardDependencies): Server {
  const server = new Server(
    { name: "aegis-guard-mcp", version: "2.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "verify_solana_swap",
        description:
          "Verify a Solana token swap against CoinGecko oracle prices, Jupiter /swap/v2/order, SPL mint/freeze authorities, holder concentration, and LP drains. Returns an Ed25519-signed ALLOW | WARN | BLOCK verdict and Merkle proof bundle.",
        inputSchema: {
          type: "object",
          properties: {
            inputMint: { type: "string", description: "SPL input token mint" },
            outputMint: { type: "string", description: "SPL output token mint" },
            amountAtomic: {
              type: "string",
              description: "Swap input amount in atomic units",
            },
            maxDeviationBps: {
              type: "number",
              description: "Max allowed oracle deviation in bps (default 150)",
            },
            takerPubkey: { type: "string" },
            poolAddress: { type: "string" },
          },
          required: ["inputMint", "outputMint", "amountAtomic"],
        },
      },
      {
        name: "inspect_solana_token",
        description:
          "Run a grounded risk radar scan on any Solana token mint using CoinGecko onchain intelligence + Solana RPC mint/freeze checks.",
        inputSchema: {
          type: "object",
          properties: {
            mintAddress: { type: "string" },
            poolAddress: { type: "string" },
          },
          required: ["mintAddress"],
        },
      },
      {
        name: "verify_proof_bundle",
        description:
          "Offline-verify a .aegis-proof.json bundle across SHA-256 evidence hashes, JSONPath bindings, Merkle root, Ed25519 signature, and 0-hallucination citations.",
        inputSchema: {
          type: "object",
          properties: {
            bundleJson: {
              description: "JSON string or object of the .aegis-proof.json bundle",
            },
          },
          required: ["bundleJson"],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    try {
      if (name === "verify_solana_swap") {
        const amount = String(args.amountAtomic ?? "");
        if (typeof args.inputMint !== "string" || typeof args.outputMint !== "string") {
          throw new Error("inputMint and outputMint are required strings.");
        }
        if (!/^[1-9][0-9]*$/.test(amount)) {
          throw new Error("amountAtomic must be a positive integer string of atomic units.");
        }
        assertValidSolanaAddress(args.inputMint);
        assertValidSolanaAddress(args.outputMint);
        const res = await deps.swapVerifier.verifySolanaSwap({
          inputMint: String(args.inputMint ?? ""),
          outputMint: String(args.outputMint ?? ""),
          amountAtomic: String(args.amountAtomic ?? "0"),
          maxDeviationBps:
            typeof args.maxDeviationBps === "number"
              ? args.maxDeviationBps
              : undefined,
          takerPubkey:
            typeof args.takerPubkey === "string" ? args.takerPubkey : undefined,
          poolAddress:
            typeof args.poolAddress === "string" ? args.poolAddress : undefined,
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  verdict: res.verdict,
                  reasons: res.reasons,
                  metrics: res.metrics,
                  claims: res.claims,
                  attestation: res.attestation,
                  proofBundleId: res.proofBundle.bundleId,
                  merkleRoot: res.proofBundle.merkleRoot,
                  attribution:
                    "Onchain intelligence & market data powered by CoinGecko",
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (name === "inspect_solana_token") {
        if (typeof args.mintAddress !== "string" || !args.mintAddress.trim()) {
          throw new Error("mintAddress is required.");
        }
        const res = await deps.tokenRadar.inspectToken({
          mintAddress: args.mintAddress.trim(),
          poolAddress:
            typeof args.poolAddress === "string" ? args.poolAddress : undefined,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  mintAddress: res.mintAddress,
                  priceUsd: res.priceUsd,
                  riskScore: res.riskScore,
                  riskGrade: res.riskGrade,
                  flags: res.flags,
                  claims: res.claims,
                  proofBundleId: res.proofBundle.bundleId,
                  merkleRoot: res.proofBundle.merkleRoot,
                  attribution: res.attribution,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (name === "verify_proof_bundle") {
        const raw = args.bundleJson;
        const bundle = (
          typeof raw === "string" ? JSON.parse(raw) : raw
        ) as AegisProofBundle;
        const report = verifyProofBundle(bundle);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(report, null, 2),
            },
          ],
        };
      }

      return {
        isError: true,
        content: [{ type: "text", text: `Unknown MCP tool: ${name}` }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error executing ${name}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
        ],
      };
    }
  });

  return server;
}

async function main(): Promise<void> {
  const { db, deps } = buildDefaultGuardDependencies();
  const server = createAegisGuardMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("aegis-guard-mcp listening on stdio");

  const shutdown = async () => {
    await server.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isEntrypoint) {
  main().catch((err) => {
    console.error("aegis-guard-mcp fatal error:", err);
    process.exit(1);
  });
}
