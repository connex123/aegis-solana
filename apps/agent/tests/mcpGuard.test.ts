import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { AegisDatabase } from "../src/ledger/db.js";
import { EvidenceCapture } from "../src/ledger/evidenceCapture.js";
import { FactExtractor } from "../src/ledger/factExtractor.js";
import { buildDeterministicBrief } from "../src/ledger/citationGate.js";
import { createAegisSigner, createProofBundle } from "../src/ledger/merkleProof.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ROOT = path.resolve(__dirname, "..");

describe("Standalone aegis-guard-mcp Stdio Server", () => {
  it("lists 3 firewall/proof tools and verifies a proof bundle over stdio", async () => {
    const tsxCli = path.join(AGENT_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
    const serverEntry = path.join(AGENT_ROOT, "src", "mcp", "aegisGuardServer.ts");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [tsxCli, serverEntry],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            (pair): pair is [string, string] => typeof pair[1] === "string",
          ),
        ),
        AEGIS_DB_PATH: ":memory:",
      },
      stderr: "pipe",
    });

    const client = new Client(
      { name: "aegis-mcp-test-client", version: "1.0.0" },
      { capabilities: {} },
    );

    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    expect(names).toContain("verify_solana_swap");
    expect(names).toContain("inspect_solana_token");
    expect(names).toContain("verify_proof_bundle");

    // Create a valid proof bundle and verify it via MCP callTool
    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const extractor = new FactExtractor(db);
    const signer = createAegisSigner();
    const ev = capture.capture({
      sourceType: "REST",
      endpoint: "/onchain/networks/solana/pools/mcp_test_pool",
      payload: { data: { attributes: { reserve_in_usd: "120000.00" } } },
    });
    const claims = extractor.extractPoolFacts(ev, "mcp_test_pool", "LIVE_COINGECKO");
    const prose = buildDeterministicBrief("MCP Verification Brief", claims);
    const bundle = createProofBundle({
      db,
      signer,
      subjectType: "INCIDENT_BRIEF",
      subjectId: "brf_mcp",
      evidenceIds: [ev.evidenceId],
      claims,
      outputPayload: { prose },
    });

    const callRes = await client.callTool({
      name: "verify_proof_bundle",
      arguments: { bundleJson: JSON.stringify(bundle) },
    });

    const textItem = (callRes.content as Array<{ type: string; text?: string }>).find(
      (c) => c.type === "text",
    );
    expect(textItem?.text).toBeTruthy();
    const report = JSON.parse(textItem!.text!);
    expect(report.valid).toBe(true);
    expect(report.checks.signatureValid).toBe(true);
    expect(report.checks.citationsValid).toBe(true);

    db.close();
    await client.close();
    await transport.close();
  }, 20_000);

  it("exposes hosted Streamable HTTP /mcp endpoint, lists 3 tools, and verifies a proof bundle", async () => {
    const { app } = buildServer({
      dbPath: ":memory:",
      disableAutoWsStart: true,
    });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const mcpUrl = new URL("/mcp", address);

    const discoveryRes = await fetch(mcpUrl);
    expect(discoveryRes.status).toBe(200);
    const discovery = (await discoveryRes.json()) as {
      name: string;
      transport: string;
      tools: string[];
    };
    expect(discovery.name).toBe("aegis-guard-mcp");
    expect(discovery.transport).toBe("streamable-http");
    expect(discovery.tools).toEqual([
      "inspect_solana_token",
      "verify_solana_swap",
      "verify_proof_bundle",
    ]);

    const transport = new StreamableHTTPClientTransport(mcpUrl);
    const client = new Client(
      { name: "aegis-http-mcp-test-client", version: "1.0.0" },
      { capabilities: {} },
    );

    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    expect(names).toContain("verify_solana_swap");
    expect(names).toContain("inspect_solana_token");
    expect(names).toContain("verify_proof_bundle");

    const db = new AegisDatabase(":memory:");
    const capture = new EvidenceCapture(db);
    const extractor = new FactExtractor(db);
    const signer = createAegisSigner();
    const ev = capture.capture({
      sourceType: "REST",
      endpoint: "/onchain/networks/solana/pools/http_mcp_test_pool",
      payload: { data: { attributes: { reserve_in_usd: "150000.00" } } },
    });
    const claims = extractor.extractPoolFacts(
      ev,
      "http_mcp_test_pool",
      "LIVE_COINGECKO",
    );
    const prose = buildDeterministicBrief("HTTP MCP Verification Brief", claims);
    const bundle = createProofBundle({
      db,
      signer,
      subjectType: "INCIDENT_BRIEF",
      subjectId: "brf_http_mcp",
      evidenceIds: [ev.evidenceId],
      claims,
      outputPayload: { prose },
    });

    const callRes = await client.callTool({
      name: "verify_proof_bundle",
      arguments: { bundleJson: JSON.stringify(bundle) },
    });
    const textItem = (
      callRes.content as Array<{ type: string; text?: string }>
    ).find((c) => c.type === "text");
    expect(textItem?.text).toBeTruthy();
    const report = JSON.parse(textItem!.text!);
    expect(report.valid).toBe(true);
    expect(report.checks.signatureValid).toBe(true);
    expect(report.checks.citationsValid).toBe(true);

    db.close();
    await client.close();
    await transport.close();
    await app.close();
  }, 20_000);
});
