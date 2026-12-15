# Aegis: a safety check for AI agents that trade on Solana

> Built for the **CoinGecko x Superteam "Long Tail: AI Agents with CoinGecko Data"** hackathon.  
> **Onchain intelligence & market data powered by CoinGecko.**

- **Demo Video (2m 25s):** [`https://youtu.be/qv6HVbQxaG4`](https://youtu.be/qv6HVbQxaG4)
- **Live Ops Console (Vercel):** [`https://aegis-solana-inky.vercel.app`](https://aegis-solana-inky.vercel.app)
- **Live Hosted MCP Endpoint:** [`https://aegis-solana-agent.fly.dev/mcp`](https://aegis-solana-agent.fly.dev/mcp)
- **Live Agent API (Fly.io):** [`https://aegis-solana-agent.fly.dev`](https://aegis-solana-agent.fly.dev) ([`/health`](https://aegis-solana-agent.fly.dev/health))
- **GitHub Repository:** [`https://github.com/connex123/aegis-solana`](https://github.com/connex123/aegis-solana)

## The problem

An AI trading bot or treasury agent is about to sign a Solana swap. It doesn't know whether the quote is far off market, whether the token's mint authority can still print supply, whether a few wallets hold most of it, or whether liquidity is being pulled. When it writes a report, it can invent numbers that look real.

## What Aegis does

Aegis is a check any agent can call before it acts, through one hosted MCP endpoint or an HTTP API:

- **Before a swap:** it compares the Jupiter quote with CoinGecko's price and checks the token's mint/freeze authority, holder concentration and pool liquidity. It returns a signed `ALLOW`, `WARN` or `BLOCK`.
- **Before a report goes out:** every number in an AI-written brief must cite the CoinGecko or Solana response it came from. Uncited or altered numbers are struck out and the brief is regenerated.
- **For a Squads treasury:** when exposure or runway breaks policy, it drafts a Squads v4 proposal that sells in tranches of at most 2% of pool depth. Members still approve and sign.

Each answer comes with an `.aegis-proof.json` bundle that anyone can verify offline.

### Try it in 30 seconds (no keys, no clone)

Add Aegis to Claude Code:
```bash
claude mcp add --transport http aegis-guard https://aegis-solana-agent.fly.dev/mcp
```
Then ask your agent, for example, "check whether swapping 1 SOL to USDC is safe".

Or call the API directly. The `X-AEGIS-SANDBOX` header skips the $0.005 USDC x402 fee for judges:
```bash
curl -s -X POST https://aegis-solana-agent.fly.dev/v1/x402/verify-swap -H 'content-type: application/json' -H 'X-AEGIS-SANDBOX: true' -d '{"inputMint":"So11111111111111111111111111111111111111112","outputMint":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","amountAtomic":"1000000000"}'
```

### Pipeline

```text
[1. DETECT]                  [2. PROVE]                     [3. VERIFY]                      [4. DEFEND]
CoinGecko WSS (G5 + G2)  ──▶ SHA-256 Evidence Ledger    ──▶ Agent-to-Agent Trade Firewall ──▶ Squads v4 Treasury Defense
+ /liquidity_events          + Pure-TS Fact Extractor       (aegis-guard-mcp + x402 HTTP)     + Exit-Liquidity TWAP Sizing
+ Wallet /balances & /pnl    + Unit-Aware Citation Gate     + Jupiter v2 /order vs CG Oracle  + Jupiter v2 /build + RPC Sim
+ /insights & /news          + Merkle .aegis-proof.json     + SPL RPC Mint/Freeze + Holders   + Devnet On-Chain Proposal
```

## Screenshots

| Overview & 1-command MCP setup | Trade Guard: rogue bot blocked |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Trade Guard](docs/screenshots/trade-guard.png) |

| Lie Detector: live brief, every number cited | 12-test adversarial proof |
|---|---|
| ![Lie Detector](docs/screenshots/lie-detector-live.png) | ![12-test adversarial proof](docs/screenshots/audit-12-of-12.png) |

> Built from scratch during the hackathon (December 2026).

---

## How It Works

1. **Proof Engine: every number is cited (`apps/agent/src/ledger/`)**:
   - Every CoinGecko REST, MCP, and WebSocket payload plus Solana RPC & Jupiter response is canonicalized, hashed (`SHA-256`), and persisted in SQLite (`evidence_ledger`).
   - All numeric math (`exposure_pct`, `runway_months`, `quote_vs_oracle_bps`, `lp_removed_usd_1h`, `top10_holder_pct`, `max_safe_tranche_usd`) executes in pure TypeScript (`factExtractor.ts`).
   - A post-LLM unit-aware **Citation Gate** (`citationGate.ts`) rejects any prose containing uncited, unit-mismatched, or altered numeric literals, logs a `HALLUCINATION_BLOCKED` diff, retries (max 2), and falls back to a deterministic cited template if needed.
   - Outputs bundle into an offline-verifiable **`.aegis-proof.json`** (`merkleProof.ts`) signed with Ed25519.
2. **Autonomous 24/7 Watchtower & Squads v4 Defense (`watchtower/` & `treasury/`)**:
   - Monitors Solana pools over **at most 2 CoinGecko WebSocket sockets** (`G5` `OnchainPoolStats` + `G2` `OnchainTrade`) with **15-minute idle auto-sleep**, plus `/liquidity_events` for PumpSwap & Meteora DAMM v2 LP rug detection.
   - Stages `<= 2%` pool-depth TWAP rebalance proposals via `@sqds/multisig` (`vaultTransactionCreate` + `proposalCreate`) + Jupiter `/swap/v2/build` + Solana RPC `simulateTransaction`.
3. **Agent-to-Agent `x402` + MCP Trade Firewall (`firewall/` & `mcp/`)**:
   - Exposes `POST /v1/x402/verify-swap` (`$0.005 USDC` challenge / HTTP `402`, plus `X-AEGIS-SANDBOX: true` judge toggle) and standalone stdio MCP server `aegis-guard-mcp`.
   - Includes a **1-Click Rogue Agent Simulator** demonstrating `402` challenge -> payment -> `<1.5s` signed `BLOCK` -> client-side Ed25519 + Merkle abort.
4. **1-Click 12-Scenario Adversarial Verification Suite (`audit/`)**:
   - Verifies quote spoofing, active mint/freeze honeypots, whale concentration, thin pools, PumpSwap/Meteora LP drains, Squads v4 drift & runway staging, `<= 2%` order splitting, `$42.5M` hallucination rejection, HTTP `402` enforcement, and `0/12` uncited numbers.

---

## Quickstart

### 1. Install Dependencies
Requires Node.js 24+ and Corepack, which pins pnpm to the version in `package.json` (`pnpm@10.25.0`). Newer pnpm releases reject a dependency of `@coingecko/coingecko-mcp` that is fetched from a URL.
```bash
git clone https://github.com/connex123/aegis-solana.git
cd aegis-solana
corepack enable
pnpm install --frozen-lockfile
```

### 2. Configure Environment (Local Only — Never Commit Secrets)
```bash
cp apps/agent/.env.example apps/agent/.env
cp apps/web/.env.example apps/web/.env.local
```
Edit `apps/agent/.env` and insert:
- `COINGECKO_PRO_API_KEY` (Analyst / Pro tier)
- `ANTHROPIC_API_KEY` (optional `ANTHROPIC_MODEL`, defaults to `claude-sonnet-5-5`)
- Optional `JUPITER_API_KEY` and `AEGIS_SIGNER_SECRET_KEY`

### 3. Run Agent Runtime + Ops Console
```bash
# Terminal 1 — Agent API, WSS Watchtower & Evidence Ledger (:8788)
pnpm dev:agent

# Terminal 2 — Clean Light-Mode Ops Console UI (:3000)
pnpm dev:web
```
Open `http://localhost:3000` in your browser.

### 4. Run Automated Tests & Typechecks
```bash
pnpm --filter agent typecheck
pnpm --filter agent test
pnpm --filter web typecheck
pnpm --filter web build
```

### 5. Offline Merkle Proof Bundle CLI Verification
Verify the included 12/12 audit proof bundle (or export any `.aegis-proof.json` from the **Incidents**, **Trade Firewall**, or **Audit Suite** views) and run:
```bash
pnpm verify:proof examples/latest-audit.aegis-proof.json
```

### 6. Deployment (Fly.io + Vercel)
- **Agent Backend (`apps/agent` on Fly.io):** Containerized via `Dockerfile.agent` + `fly.agent.toml` with persistent `/data/aegis.sqlite` volume and `COINGECKO_PRO_API_KEY`, `JUPITER_API_KEY`, `ANTHROPIC_API_KEY`, and `AEGIS_SIGNER_SECRET_KEY` configured as Fly secrets (`flyctl secrets import --stage`).
  ```bash
  flyctl deploy --config fly.agent.toml --app aegis-solana-agent --yes
  ```
- **Ops Console (`apps/web` on Vercel):** Import [`connex123/aegis-solana`](https://github.com/connex123/aegis-solana) on Vercel with:
  - **Root Directory:** `apps/web`
  - **Environment Variable:** `NEXT_PUBLIC_AGENT_API_URL=https://aegis-solana-agent.fly.dev` (zero API keys in the frontend).

### 7. Optional: Bootstrap Real Solana Devnet Squads v4 Multisig + Memo Anchor
```bash
pnpm --filter agent exec tsx ../../scripts/setup-devnet.ts
```

---

## Connect External AI Agents via `aegis-guard-mcp`

### Option A — 1-Command Hosted Streamable HTTP MCP (No Clone or API Keys Needed)
```bash
claude mcp add --transport http aegis-guard https://aegis-solana-agent.fly.dev/mcp
```
Or add the hosted MCP URL to Cursor / Claude / ChatGPT / agent config:
```json
{
  "mcpServers": {
    "aegis-guard": {
      "url": "https://aegis-solana-agent.fly.dev/mcp"
    }
  }
}
```

### Option B — Local Stdio MCP
Add to Claude Desktop (`claude_desktop_config.json`) or Cursor MCP config:

```json
{
  "mcpServers": {
    "aegis-guard": {
      "command": "pnpm",
      "args": ["--filter", "agent", "mcp:guard"],
      "cwd": "/ABSOLUTE/PATH/TO/aegis-solana"
    }
  }
}
```

Exposed MCP tools:
- `verify_solana_swap`: Oracle + Jupiter v2 + SPL authority + concentration + LP drain check returning Ed25519-signed verdict and Merkle proof ID.
- `inspect_solana_token`: Instant long-tail token risk radar (`0–100` risk score, flags, claims, proof). Fails closed: rejects invalid mint addresses and returns `UNVERIFIED` (never `LOW`) when the SPL authority check or CoinGecko data is unavailable.
- `verify_proof_bundle`: Offline 5-check verification (evidence hashes, JSONPath citations, Merkle root, Ed25519 signature, no uncited numbers) of `.aegis-proof.json`.

---

## How CoinGecko API is Used

All CoinGecko access is strictly isolated inside `apps/agent` (zero keys or `pro-api.coingecko.com` calls in `apps/web`):

- **CoinGecko MCP (`@coingecko/coingecko-mcp`)**: `apps/agent/src/coingecko/mcpClient.ts` spawns the local headless Pro MCP server (`COINGECKO_ENVIRONMENT=pro`) for grounded token/context discovery, logging each invocation as `sourceType: "MCP"` in the Glass-Box Provenance Timeline.
- **WebSocket Streams (`wss://stream.coingecko.com/v1`)**: `wsMonitor.ts` maintains **at most 2 multiplexed sockets** (`OnchainPoolStats` `G5` + `OnchainTrade` `G2`), enforces 10s heartbeat pings + exponential backoff, and automatically sleeps both sockets after **15 minutes of zero active dashboard/audit clients** to conserve shared quota.
- **Onchain Treasury & Risk Endpoints (`restClient.ts`)**:
  - `GET /onchain/wallets/{address}/balances?networks=solana`, `/pnl`, `/trades` — live treasury allocation, stablecoin runway, and trade history (`30s` TTL).
  - `GET /onchain/networks/solana/pools/{pool_address}/liquidity_events?kind=remove` — PumpSwap & Meteora DAMM v2 LP rug detection (`30s` TTL, with DEX guard + `POOL_STATS_DELTA` fallback on unsupported DEXes).
  - `GET /onchain/pools/megafilter?networks=solana` — pool depth & volume screening (`60s` TTL).
  - `GET /onchain/simple/networks/solana/token_price/{addresses}` & `GET /simple/price` — live oracle pricing for the Trade Firewall (`15s` TTL).
  - `GET /onchain/networks/solana/tokens/{address}/top_holders`, `/holders_chart`, `/info` — whale concentration, holder decay, and GT score (`60s`–`5m` TTL).
  - `GET /insights`, `GET /news`, `GET /coins/top_gainers_losers`, `GET /coins/categories` — qualitative root-cause catalysts for Incident Briefs (`5m` TTL).
  - `GET /companies/public_treasury/{coin_id}` — public-company crypto reserve benchmarking (`15m` TTL).
- **Source labels**: every claim records where its number came from: `LIVE_COINGECKO` (CoinGecko REST), `LIVE_JUPITER` (Jupiter quote and derived bps deviation), `LIVE_SOLANA_RPC` (SPL mint/freeze authorities), or `ADVERSARIAL_INJECTED` (synthetic data used by the audit suite and the `$42.5M` demo, whose briefs are titled `SYNTHETIC DEMO DATA`).
- **Attribution**: Visible `"Onchain intelligence & market data powered by CoinGecko"` rendered in the Ops Console footer, proof payloads, and reports.

---

## How Solana is Used

- **Squads Protocol v4 (`@sqds/multisig`)**: `squadsProposer.ts` derives the vault PDA (`getVaultPda`), builds real `vaultTransactionCreate` and `proposalCreate` instructions at the target `transactionIndex`, and supports Devnet multisig bootstrap (`scripts/setup-devnet.ts`).
- **Jupiter Swap API V2 (`api.jup.ag/swap/v2`)**: `jupiterClient.ts` queries `/order` to compute effective execution price vs. CoinGecko oracles (`quote_vs_oracle_bps`) and fetches raw instructions from `/build` (with rate pacing for 0.5 RPS keyless limits).
- **Solana RPC (`@solana/web3.js`)**: `solanaRpc.ts` runs live Mainnet `getParsedAccountInfo` checks for SPL `mintAuthority` and `freezeAuthority`, executes `simulateTransaction` on VersionedTransaction v0 messages for proposal compute/log diffs, and supports Devnet **SPL Memo Program** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) anchoring of `.aegis-proof.json` Merkle roots.
- **`x402` Solana Micropayments & Ed25519 Attestations**: `x402Gate.ts` challenges unpaid firewall requests with HTTP `402` (`$0.005` USDC / `5000` atomic units on Devnet). A paid request carries an `X-PAYMENT` receipt; the server fetches that transaction from Solana Devnet RPC and only accepts it if it succeeded within the last 15 minutes, moved at least `5000` atomic Devnet USDC from the claimed payer to the Aegis pay-to address, and has not been used before (signatures are recorded in SQLite to block replays). `attestation.ts` & `merkleProof.ts` sign verdicts and proof bundles using Ed25519 keys.
  - **Judge sandbox:** with `X402_SANDBOX_ENABLED=true`, sending `X-AEGIS-SANDBOX: true` skips payment. Those responses are marked `paymentMode: "SANDBOX"`; the Rogue Bot demo in the console uses this mode.

---

## Live Verifiable Solana Devnet Receipts

Every on-chain step below was executed live on Solana Devnet and is independently verifiable on Solana Explorer:

- **Squads v4 Multisig PDA:** [`8mVPYm3RQRrdqGHETrKwvZ9JNpU1UgF2PBocUAEER5cp`](https://explorer.solana.com/address/8mVPYm3RQRrdqGHETrKwvZ9JNpU1UgF2PBocUAEER5cp?cluster=devnet)
- **Squads v4 Vault PDA (Index 0):** [`C62RZLY4Njzx8iJQjid9qYUDtjQAQawAxR2KEUrq97zV`](https://explorer.solana.com/address/C62RZLY4Njzx8iJQjid9qYUDtjQAQawAxR2KEUrq97zV?cluster=devnet)
- **Multisig Creation + Genesis Memo Tx:** [`2mrA2uPZ...n5i7SFtK`](https://explorer.solana.com/tx/2mrA2uPZjJerTmz1CkxgtKBoLYUm77RY7nNRifAvxutatLkdiobvUtwAznUpseh5LoGJKw7F2jouaaHDn5i7SFtK?cluster=devnet)
- **Vault Funding (0.15 SOL) Tx:** [`3sK7KQCS...8SvxGiCQ`](https://explorer.solana.com/tx/3sK7KQCSS6CHnJc1hy5QoveSBEFrKWpqasyp74NaV44Cb4y1crbykiZrhjnE4vdCM6k64hYpNLzgshvk8SvxGiCQ?cluster=devnet)
- **Squads v4 Vault Transaction & Proposal #1 Tx:** [`5V8k7azX...9Jci8ATW`](https://explorer.solana.com/tx/5V8k7azXJzkLMbDpqtqpFoaMxTQKzqNZjT5f4yxZdoMmRmknNAn5w12qsQuvFJdvfJT2Bk6vMtJsfKBP9Jci8ATW?cluster=devnet)
- **12/12 Audit Merkle Root (`114ec7ce...964b7f7`) SPL Memo Anchor Tx (`AEGIS_V2_PROOF:prf_4a60be0d9e8b:...`):** [`2RJ9uRwJ...zKUfgzD3K`](https://explorer.solana.com/tx/2RJ9uRwJMQxvmwoEFj3AvzihE1vvy8dwoRbGLRrAnp5g8gfTRYiXFyCQX3tF8wB5VFt8bHWetf6MzzdzKUfgzD3K?cluster=devnet)

---

## Demo Video & Interactive Judge Walkthrough

- **Demo Video (2m 25s):** [`https://youtu.be/qv6HVbQxaG4`](https://youtu.be/qv6HVbQxaG4)
- **Live Interactive Views:**
  - **Overview & 1-Command MCP Quickstart:** [`https://aegis-solana-inky.vercel.app/`](https://aegis-solana-inky.vercel.app/)
  - **AI Lie Detector (`$42.5M` Red-Line Citation Gate):** [`https://aegis-solana-inky.vercel.app/incidents`](https://aegis-solana-inky.vercel.app/incidents)
  - **Trade Guard (`x402` + MCP Rogue Bot Simulator):** [`https://aegis-solana-inky.vercel.app/firewall`](https://aegis-solana-inky.vercel.app/firewall)
  - **Safe Exits (Squads v4 `<=2%` TWAP Proposals):** [`https://aegis-solana-inky.vercel.app/proposals`](https://aegis-solana-inky.vercel.app/proposals)
  - **12-Test Live Adversarial Proof (`12/12`, `0/12` Uncited):** [`https://aegis-solana-inky.vercel.app/audit`](https://aegis-solana-inky.vercel.app/audit)

### Video Chapters (`0:00–2:25`)
1. `0:00` — **Why Solana AI Agents Need a Safety Layer**: AI hallucinations and blind-signed mint/LP traps.
2. `0:15` — **Plug Aegis MCP Into Any AI Agent in 10 Seconds**: Live hosted Streamable HTTP MCP (`https://aegis-solana-agent.fly.dev/mcp`) with zero API keys needed.
3. `0:41` — **Live CoinGecko Token Safety Check (JUP) & WebSocket Stream**: Real-time price, mint authority, Top-10 concentration, GT Score, and `G5`/`G2` ticks.
4. `1:01` — **AI Lie Detector**: Catches and red-lines a fake `$42.5M` claim and binds every verified figure to a `SHA-256` CoinGecko JSONPath.
5. `1:23` — **x402 Trade Guard**: Rogue bot hits `HTTP 402` (`$0.005 USDC`), gets an Ed25519-signed `BLOCK` on `+480 bps` quote spoofing, and aborts (`SOL -> USDC` passes `ALLOW`).
6. `1:51` — **Safe Exits & 12/12 Live Proof**: Non-custodial Squads v4 `<=2%` TWAP chunks, `12/12` attack verification (`0` uncited numbers), and `5/5` Merkle proof check.
7. `2:16` — **Try Aegis Live & Connect via MCP**: Live URLs and open-source links.
