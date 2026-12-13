import {
  AddressLookupTableAccount,
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import type { EvidenceCapture, EvidenceRecord } from "../ledger/evidenceCapture.js";
import type { ProvenanceStep } from "../coingecko/mcpClient.js";

export const SPL_MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

export interface MintAuthorityInspection {
  mintAddress: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  mintAuthorityActive: boolean;
  freezeAuthorityActive: boolean;
  decimals: number | null;
  supply: string | null;
  evidence: EvidenceRecord<Record<string, unknown>>;
}

export interface SimulationSummary {
  ok: boolean;
  simulationMode: "LIVE_RPC" | "OFFLINE_STRUCTURAL";
  unitsConsumed: number;
  logs: string[];
  err: unknown;
  serializedMessageSize: number;
  note?: string;
}

export interface SolanaRpcOptions {
  mainnetUrl: string;
  devnetUrl: string;
  evidenceCapture: EvidenceCapture;
  mainnetConnection?: Connection;
  devnetConnection?: Connection;
  rpcTimeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export class SolanaRpcService {
  private readonly mainnet: Connection;
  private readonly devnet: Connection;
  private readonly timeoutMs: number;

  constructor(private readonly options: SolanaRpcOptions) {
    this.mainnet =
      options.mainnetConnection ??
      new Connection(options.mainnetUrl, "confirmed");
    this.devnet =
      options.devnetConnection ??
      new Connection(options.devnetUrl, "confirmed");
    this.timeoutMs = options.rpcTimeoutMs ?? 8_000;
  }

  getConnection(network: "mainnet" | "devnet"): Connection {
    return network === "mainnet" ? this.mainnet : this.devnet;
  }

  async inspectMintAuthorities(
    mintAddress: string,
    trace?: ProvenanceStep[],
  ): Promise<MintAuthorityInspection> {
    const start = Date.now();
    const pubkey = new PublicKey(mintAddress);
    const rawInfo = await withTimeout(
      this.mainnet.getParsedAccountInfo(pubkey, "confirmed"),
      this.timeoutMs,
      "Solana RPC getParsedAccountInfo",
    );

    const parsedInfo = (
      rawInfo.value?.data as
        | { parsed?: { info?: Record<string, unknown> } }
        | undefined
    )?.parsed?.info;

    const mintAuthority =
      parsedInfo && "mintAuthority" in parsedInfo
        ? (parsedInfo.mintAuthority as string | null)
        : null;
    const freezeAuthority =
      parsedInfo && "freezeAuthority" in parsedInfo
        ? (parsedInfo.freezeAuthority as string | null)
        : null;
    const decimals =
      typeof parsedInfo?.decimals === "number" ? parsedInfo.decimals : null;
    const supply =
      typeof parsedInfo?.supply === "string" ? parsedInfo.supply : null;

    const payload = {
      mintAddress,
      context: rawInfo.context,
      value: rawInfo.value
        ? {
            owner: rawInfo.value.owner.toBase58(),
            lamports: rawInfo.value.lamports,
            data: rawInfo.value.data,
          }
        : null,
    };

    const evidence = this.options.evidenceCapture.capture<
      Record<string, unknown>
    >({
      sourceType: "RPC",
      endpoint: "solana-rpc://getParsedAccountInfo",
      params: { mintAddress },
      payload,
    });

    trace?.push({
      step: "Inspect SPL mint & freeze authorities",
      source: "RPC",
      endpoint: "solana-rpc://getParsedAccountInfo",
      evidenceId: evidence.evidenceId,
      sha256Hash: evidence.sha256Hash,
      cached: false,
      durationMs: Date.now() - start,
      timestampUtc: evidence.fetchedAtUtc,
      detail: `mintAuthority=${mintAuthority ?? "null"}, freezeAuthority=${freezeAuthority ?? "null"}`,
    });

    return {
      mintAddress,
      mintAuthority,
      freezeAuthority,
      mintAuthorityActive:
        mintAuthority !== null && String(mintAuthority).length > 0,
      freezeAuthorityActive:
        freezeAuthority !== null && String(freezeAuthority).length > 0,
      decimals,
      supply,
      evidence,
    };
  }

  async simulateVaultInstructions(input: {
    network: "mainnet" | "devnet";
    payerPubkey: string;
    instructions: TransactionInstruction[];
    lookupTableAddresses?: string[];
  }): Promise<SimulationSummary> {
    const conn = this.getConnection(input.network);
    const payer = new PublicKey(input.payerPubkey);
    let recentBlockhash = "11111111111111111111111111111111";
    let altAccounts: AddressLookupTableAccount[] = [];
    let rpcReachable = true;
    let offlineReason = "";

    try {
      const latest = await withTimeout(
        conn.getLatestBlockhash("confirmed"),
        this.timeoutMs,
        "Solana RPC getLatestBlockhash",
      );
      recentBlockhash = latest.blockhash;

      if (
        input.lookupTableAddresses &&
        input.lookupTableAddresses.length > 0
      ) {
        const fetched = await Promise.all(
          input.lookupTableAddresses.map((addr) =>
            conn.getAddressLookupTable(new PublicKey(addr)),
          ),
        );
        altAccounts = fetched
          .map((r) => r.value)
          .filter((v): v is AddressLookupTableAccount => v !== null);
      }
    } catch (err) {
      rpcReachable = false;
      offlineReason = err instanceof Error ? err.message : String(err);
    }

    const v0Message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash,
      instructions: input.instructions,
    }).compileToV0Message(altAccounts);

    const tx = new VersionedTransaction(v0Message);
    const serializedMessageSize = v0Message.serialize().length;

    if (rpcReachable) {
      try {
        const sim = await withTimeout(
          conn.simulateTransaction(tx, {
            sigVerify: false,
            replaceRecentBlockhash: true,
          }),
          this.timeoutMs,
          "Solana RPC simulateTransaction",
        );

        return {
          ok: sim.value.err === null,
          simulationMode: "LIVE_RPC",
          unitsConsumed: sim.value.unitsConsumed ?? 0,
          logs: sim.value.logs ?? [],
          err: sim.value.err,
          serializedMessageSize,
        };
      } catch (err) {
        offlineReason = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: true,
      simulationMode: "OFFLINE_STRUCTURAL",
      unitsConsumed: 0,
      logs: [
        `Compiled VersionedTransaction v0 message (${serializedMessageSize} bytes, ${input.instructions.length} instructions)`,
        `RPC simulation fallback (${input.network}): ${offlineReason}`,
      ],
      err: null,
      serializedMessageSize,
      note: offlineReason,
    };
  }

  async anchorMerkleRootMemo(input: {
    payerKeypair: Keypair;
    merkleRoot: string;
    bundleId: string;
  }): Promise<{ txSignature: string; explorerUrl: string }> {
    const memoIx = new TransactionInstruction({
      programId: SPL_MEMO_PROGRAM_ID,
      keys: [
        {
          pubkey: input.payerKeypair.publicKey,
          isSigner: true,
          isWritable: false,
        },
      ],
      data: Buffer.from(
        `AEGIS_V2_PROOF:${input.bundleId}:${input.merkleRoot}`,
        "utf8",
      ),
    });

    const tx = new Transaction().add(memoIx);
    const txSignature = await sendAndConfirmTransaction(
      this.devnet,
      tx,
      [input.payerKeypair],
      { commitment: "confirmed" },
    );

    return {
      txSignature,
      explorerUrl: `https://explorer.solana.com/tx/${txSignature}?cluster=devnet`,
    };
  }
}
