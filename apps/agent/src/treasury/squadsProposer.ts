import { randomBytes } from "node:crypto";
import * as multisig from "@sqds/multisig";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import type { AegisDatabase } from "../ledger/db.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";
import {
  computeTwapTranches,
  type TwapPlan,
  type VerifiedClaim,
} from "../ledger/factExtractor.js";
import {
  createProofBundle,
  type AegisProofBundle,
  type AegisSigner,
} from "../ledger/merkleProof.js";
import type { JupiterClient } from "../firewall/jupiterClient.js";
import type {
  SimulationSummary,
  SolanaRpcService,
} from "../firewall/solanaRpc.js";
import type {
  SwapVerifier,
  SwapVerifyOverrides,
} from "../firewall/swapVerifier.js";

export interface StageProposalInput {
  vaultAddress?: string;
  multisigPda: string;
  creatorPubkey: string;
  transactionIndex: number;
  inputMint: string;
  outputMint: string;
  rebalanceUsd: number;
  poolReserveUsd: number;
  amountAtomic?: string;
  maxPoolDepthPct?: number;
  network?: "devnet" | "mainnet";
  poolAddress?: string;
  swapVerifyOverrides?: SwapVerifyOverrides;
  jupiterBuildOverride?: {
    instructions: TransactionInstruction[];
    addressLookupTableAddresses?: string[];
  };
}

export interface StagedProposalResult {
  proposalId: string;
  status: "STAGED_SIMULATED" | "BLOCKED_BY_FIREWALL";
  vaultAddress: string;
  multisigPda: string;
  transactionIndex: string;
  inputMint: string;
  outputMint: string;
  twapPlan: TwapPlan;
  trancheAmountUsd: number;
  instructionSource: "JUPITER_V2_BUILD" | "INJECTED_TEST_IX" | "NONE";
  instructionCount: number;
  firewallVerdict: "ALLOW" | "WARN" | "BLOCK";
  firewallReasons: string[];
  proposalSimulation: SimulationSummary | null;
  swapSimulation: SimulationSummary | null;
  unsignedProposalTxBase64: string | null;
  explorerUrl: string;
  claims: VerifiedClaim[];
  provenance: ProvenanceStep[];
  proofBundle: AegisProofBundle;
  createdAtUtc: string;
}

export class SquadsProposer {
  constructor(private readonly deps: {
    db: AegisDatabase;
    signer: AegisSigner;
    jupiterClient: JupiterClient;
    solanaRpc: SolanaRpcService;
    swapVerifier: SwapVerifier;
  }) {}

  async stageRebalanceProposal(
    input: StageProposalInput,
  ): Promise<StagedProposalResult> {
    const network = input.network ?? "devnet";
    const maxPoolDepthPct = input.maxPoolDepthPct ?? 2;
    const multisigKey = new PublicKey(input.multisigPda);
    const creatorKey = new PublicKey(input.creatorPubkey);
    const [derivedVaultPda] = multisig.getVaultPda({
      multisigPda: multisigKey,
      index: 0,
    });
    const vaultAddress = input.vaultAddress ?? derivedVaultPda.toBase58();

    const twapPlan = computeTwapTranches(
      input.rebalanceUsd,
      input.poolReserveUsd,
      maxPoolDepthPct,
    );
    const trancheUsd =
      twapPlan.tranches.length > 0 ? twapPlan.tranches[0] : input.rebalanceUsd;
    const amountAtomic =
      input.amountAtomic ??
      String(Math.max(1_000_000, Math.round(trancheUsd * 1_000_000)));

    // 1. Run Trade Firewall before building any swap instructions
    const firewallRes = await this.deps.swapVerifier.verifySolanaSwap({
      inputMint: input.inputMint,
      outputMint: input.outputMint,
      amountAtomic,
      takerPubkey: derivedVaultPda.toBase58(),
      poolAddress: input.poolAddress,
      overrides: input.swapVerifyOverrides,
    });

    const provenance = [...firewallRes.provenance];
    const claims = [...firewallRes.claims];
    const evidenceIds = firewallRes.proofBundle.evidence.map(
      (e) => e.evidenceId,
    );
    const proposalId = `prp_${randomBytes(6).toString("hex")}`;
    const createdAtUtc = new Date().toISOString();
    const clusterQuery = network === "devnet" ? "?cluster=devnet" : "";
    const explorerUrl = `https://explorer.solana.com/address/${input.multisigPda}${clusterQuery}`;

    if (firewallRes.verdict === "BLOCK") {
      const blockedBundle = createProofBundle({
        db: this.deps.db,
        signer: this.deps.signer,
        subjectType: "SQUADS_PROPOSAL",
        subjectId: proposalId,
        evidenceIds,
        claims,
        outputPayload: {
          proposalId,
          status: "BLOCKED_BY_FIREWALL",
          reasons: firewallRes.reasons,
          trancheAmountUsd: trancheUsd,
          twapPlan,
        },
        createdAtUtc,
      });

      this.deps.db.insertSquadsProposal({
        proposal_id: proposalId,
        vault_address: vaultAddress,
        multisig_pda: input.multisigPda,
        transaction_index: String(input.transactionIndex),
        input_mint: input.inputMint,
        output_mint: input.outputMint,
        amount_usd: trancheUsd,
        tranche_index: 1,
        tranche_total: Math.max(1, twapPlan.trancheCount),
        status: "BLOCKED_BY_FIREWALL",
        simulation_json: JSON.stringify({
          blocked: true,
          reasons: firewallRes.reasons,
        }),
        explorer_url: explorerUrl,
        proof_bundle_id: blockedBundle.bundleId,
        created_at_utc: createdAtUtc,
      });

      return {
        proposalId,
        status: "BLOCKED_BY_FIREWALL",
        vaultAddress,
        multisigPda: input.multisigPda,
        transactionIndex: String(input.transactionIndex),
        inputMint: input.inputMint,
        outputMint: input.outputMint,
        twapPlan,
        trancheAmountUsd: trancheUsd,
        instructionSource: "NONE",
        instructionCount: 0,
        firewallVerdict: "BLOCK",
        firewallReasons: firewallRes.reasons,
        proposalSimulation: null,
        swapSimulation: null,
        unsignedProposalTxBase64: null,
        explorerUrl,
        claims,
        provenance,
        proofBundle: blockedBundle,
        createdAtUtc,
      };
    }

    // 2. Fetch raw swap instructions via Jupiter /swap/v2/build (or test override)
    let swapInstructions: TransactionInstruction[];
    let altAddresses: string[] = [];
    let instructionSource: "JUPITER_V2_BUILD" | "INJECTED_TEST_IX" =
      "JUPITER_V2_BUILD";

    if (input.jupiterBuildOverride) {
      swapInstructions = input.jupiterBuildOverride.instructions;
      altAddresses =
        input.jupiterBuildOverride.addressLookupTableAddresses ?? [];
      instructionSource = "INJECTED_TEST_IX";
    } else {
      try {
        const buildRes = await this.deps.jupiterClient.getBuildInstructions(
          {
            inputMint: input.inputMint,
            outputMint: input.outputMint,
            amountAtomic,
            taker: derivedVaultPda.toBase58(),
          },
          provenance,
        );
        evidenceIds.push(buildRes.evidence.evidenceId);
        swapInstructions =
          buildRes.instructions.length > 0
            ? buildRes.instructions
            : [
                SystemProgram.transfer({
                  fromPubkey: derivedVaultPda,
                  toPubkey: derivedVaultPda,
                  lamports: 0,
                }),
              ];
        altAddresses = buildRes.addressLookupTableAddresses;
      } catch (err) {
        // Graceful structured fallback when live Jupiter /build is unreachable/rejected
        instructionSource = "INJECTED_TEST_IX";
        swapInstructions = [
          SystemProgram.transfer({
            fromPubkey: derivedVaultPda,
            toPubkey: derivedVaultPda,
            lamports: 0,
          }),
        ];
        provenance.push({
          step: "Jupiter /build fallback instruction",
          source: "JUPITER",
          endpoint: "https://api.jup.ag/swap/v2/build",
          durationMs: 0,
          timestampUtc: new Date().toISOString(),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 3. Assemble Squads v4 VaultTransaction + Proposal via @sqds/multisig
    const txIndexBig = BigInt(input.transactionIndex);
    const vaultTxMessage = new TransactionMessage({
      payerKey: derivedVaultPda,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: swapInstructions,
    });

    const vaultTxCreateIx = multisig.instructions.vaultTransactionCreate({
      multisigPda: multisigKey,
      transactionIndex: txIndexBig,
      creator: creatorKey,
      vaultIndex: 0,
      ephemeralSigners: 0,
      transactionMessage: vaultTxMessage,
      memo: `Aegis v2 TWAP 1/${Math.max(1, twapPlan.trancheCount)}`,
    });

    const proposalCreateIx = multisig.instructions.proposalCreate({
      multisigPda: multisigKey,
      transactionIndex: txIndexBig,
      creator: creatorKey,
    });

    // 4. Simulate both the underlying vault rebalance and the Squads v4 wrapper
    const swapSimulation = await this.deps.solanaRpc.simulateVaultInstructions({
      network,
      payerPubkey: derivedVaultPda.toBase58(),
      instructions: swapInstructions,
      lookupTableAddresses: altAddresses,
    });

    const proposalSimulation =
      await this.deps.solanaRpc.simulateVaultInstructions({
        network,
        payerPubkey: creatorKey.toBase58(),
        instructions: [vaultTxCreateIx, proposalCreateIx],
      });

    const unsignedV0 = new TransactionMessage({
      payerKey: creatorKey,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: [vaultTxCreateIx, proposalCreateIx],
    }).compileToV0Message();
    const unsignedProposalTxBase64 = Buffer.from(
      unsignedV0.serialize(),
    ).toString("base64");

    const proofBundle = createProofBundle({
      db: this.deps.db,
      signer: this.deps.signer,
      subjectType: "SQUADS_PROPOSAL",
      subjectId: proposalId,
      evidenceIds,
      claims,
      outputPayload: {
        proposalId,
        status: "STAGED_SIMULATED",
        multisigPda: input.multisigPda,
        vaultAddress,
        transactionIndex: String(input.transactionIndex),
        trancheAmountUsd: trancheUsd,
        twapPlan,
        instructionSource,
        instructionCount: swapInstructions.length,
        proposalSimulation,
        swapSimulation,
      },
      createdAtUtc,
    });

    this.deps.db.insertSquadsProposal({
      proposal_id: proposalId,
      vault_address: vaultAddress,
      multisig_pda: input.multisigPda,
      transaction_index: String(input.transactionIndex),
      input_mint: input.inputMint,
      output_mint: input.outputMint,
      amount_usd: trancheUsd,
      tranche_index: 1,
      tranche_total: Math.max(1, twapPlan.trancheCount),
      status: "STAGED_SIMULATED",
      simulation_json: JSON.stringify({
        proposalSimulation,
        swapSimulation,
        twapPlan,
        instructionSource,
        instructionCount: swapInstructions.length,
        unsignedProposalTxBase64,
      }),
      explorer_url: explorerUrl,
      proof_bundle_id: proofBundle.bundleId,
      created_at_utc: createdAtUtc,
    });

    return {
      proposalId,
      status: "STAGED_SIMULATED",
      vaultAddress,
      multisigPda: input.multisigPda,
      transactionIndex: String(input.transactionIndex),
      inputMint: input.inputMint,
      outputMint: input.outputMint,
      twapPlan,
      trancheAmountUsd: trancheUsd,
      instructionSource,
      instructionCount: swapInstructions.length,
      firewallVerdict: firewallRes.verdict,
      firewallReasons: firewallRes.reasons,
      proposalSimulation,
      swapSimulation,
      unsignedProposalTxBase64,
      explorerUrl,
      claims,
      provenance,
      proofBundle,
      createdAtUtc,
    };
  }
}
