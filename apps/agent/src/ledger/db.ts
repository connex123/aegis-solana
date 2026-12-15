import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface EvidenceRow {
  evidence_id: string;
  source_type: string;
  endpoint: string;
  params_json: string;
  fetched_at_utc: string;
  sha256_hash: string;
  raw_json: string;
}

export interface VerifiedClaimRow {
  claim_id: string;
  subject_id: string;
  metric: string;
  value_num: number | null;
  value_text: string | null;
  unit: string;
  formatted: string;
  evidence_id: string;
  json_path: string;
  source_label: string;
  created_at_utc: string;
}

export interface IncidentBriefRow {
  brief_id: string;
  title: string;
  severity: string;
  subject_address: string;
  prose: string;
  claims_json: string;
  provenance_json: string;
  hallucination_attempts: number;
  used_fallback: number;
  proof_bundle_id: string | null;
  created_at_utc: string;
}

export interface HallucinationEventRow {
  event_id: string;
  subject_id: string;
  attempt_number: number;
  rejected_prose: string;
  violations_json: string;
  created_at_utc: string;
}

export interface ProofBundleRow {
  bundle_id: string;
  subject_type: string;
  subject_id: string;
  merkle_root: string;
  signer_pubkey: string;
  signature: string;
  bundle_json: string;
  memo_tx_signature: string | null;
  created_at_utc: string;
}

export interface SquadsProposalRow {
  proposal_id: string;
  vault_address: string;
  multisig_pda: string;
  transaction_index: string;
  input_mint: string;
  output_mint: string;
  amount_usd: number;
  tranche_index: number;
  tranche_total: number;
  status: string;
  simulation_json: string;
  explorer_url: string | null;
  proof_bundle_id: string | null;
  created_at_utc: string;
}

export interface AuditRunRow {
  run_id: string;
  started_at_utc: string;
  completed_at_utc: string;
  passed_count: number;
  total_count: number;
  uncited_number_count: number;
  results_json: string;
  proof_bundle_id: string | null;
}

export class AegisDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") {
      const resolved = path.resolve(dbPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      this.db = new DatabaseSync(resolved);
    } else {
      this.db = new DatabaseSync(":memory:");
    }

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS evidence_ledger (
        evidence_id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        params_json TEXT NOT NULL,
        fetched_at_utc TEXT NOT NULL,
        sha256_hash TEXT NOT NULL,
        raw_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS verified_claims (
        claim_id TEXT PRIMARY KEY,
        subject_id TEXT NOT NULL,
        metric TEXT NOT NULL,
        value_num REAL,
        value_text TEXT,
        unit TEXT NOT NULL,
        formatted TEXT NOT NULL,
        evidence_id TEXT NOT NULL,
        json_path TEXT NOT NULL,
        source_label TEXT NOT NULL,
        created_at_utc TEXT NOT NULL,
        FOREIGN KEY(evidence_id) REFERENCES evidence_ledger(evidence_id)
      );

      CREATE TABLE IF NOT EXISTS incident_briefs (
        brief_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        severity TEXT NOT NULL,
        subject_address TEXT NOT NULL,
        prose TEXT NOT NULL,
        claims_json TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        hallucination_attempts INTEGER NOT NULL DEFAULT 0,
        used_fallback INTEGER NOT NULL DEFAULT 0,
        proof_bundle_id TEXT,
        created_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hallucination_events (
        event_id TEXT PRIMARY KEY,
        subject_id TEXT NOT NULL,
        attempt_number INTEGER NOT NULL,
        rejected_prose TEXT NOT NULL,
        violations_json TEXT NOT NULL,
        created_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS proof_bundles (
        bundle_id TEXT PRIMARY KEY,
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        merkle_root TEXT NOT NULL,
        signer_pubkey TEXT NOT NULL,
        signature TEXT NOT NULL,
        bundle_json TEXT NOT NULL,
        memo_tx_signature TEXT,
        created_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS squads_proposals (
        proposal_id TEXT PRIMARY KEY,
        vault_address TEXT NOT NULL,
        multisig_pda TEXT NOT NULL,
        transaction_index TEXT NOT NULL,
        input_mint TEXT NOT NULL,
        output_mint TEXT NOT NULL,
        amount_usd REAL NOT NULL,
        tranche_index INTEGER NOT NULL,
        tranche_total INTEGER NOT NULL,
        status TEXT NOT NULL,
        simulation_json TEXT NOT NULL,
        explorer_url TEXT,
        proof_bundle_id TEXT,
        created_at_utc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_runs (
        run_id TEXT PRIMARY KEY,
        started_at_utc TEXT NOT NULL,
        completed_at_utc TEXT NOT NULL,
        passed_count INTEGER NOT NULL,
        total_count INTEGER NOT NULL,
        uncited_number_count INTEGER NOT NULL,
        results_json TEXT NOT NULL,
        proof_bundle_id TEXT
      );

      CREATE TABLE IF NOT EXISTS x402_payments (
        tx_signature TEXT PRIMARY KEY,
        payer TEXT NOT NULL,
        used_at_utc TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_claims_subject ON verified_claims(subject_id);
      CREATE INDEX IF NOT EXISTS idx_hallucination_subject ON hallucination_events(subject_id);
      CREATE INDEX IF NOT EXISTS idx_briefs_created ON incident_briefs(created_at_utc DESC);
    `);
  }

  insertEvidence(row: EvidenceRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO evidence_ledger (
        evidence_id, source_type, endpoint, params_json, fetched_at_utc, sha256_hash, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.evidence_id,
      row.source_type,
      row.endpoint,
      row.params_json,
      row.fetched_at_utc,
      row.sha256_hash,
      row.raw_json,
    );
  }

  getEvidenceById(evidenceId: string): EvidenceRow | undefined {
    const stmt = this.db.prepare(
      `SELECT * FROM evidence_ledger WHERE evidence_id = ?`,
    );
    return stmt.get(evidenceId) as unknown as EvidenceRow | undefined;
  }

  listEvidence(limit = 50): EvidenceRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM evidence_ledger ORDER BY fetched_at_utc DESC LIMIT ?`,
    );
    return stmt.all(limit) as unknown as EvidenceRow[];
  }

  insertVerifiedClaim(row: VerifiedClaimRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO verified_claims (
        claim_id, subject_id, metric, value_num, value_text, unit, formatted,
        evidence_id, json_path, source_label, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.claim_id,
      row.subject_id,
      row.metric,
      row.value_num,
      row.value_text,
      row.unit,
      row.formatted,
      row.evidence_id,
      row.json_path,
      row.source_label,
      row.created_at_utc,
    );
  }

  listClaimsBySubject(subjectId: string): VerifiedClaimRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM verified_claims WHERE subject_id = ? ORDER BY created_at_utc ASC`,
    );
    return stmt.all(subjectId) as unknown as VerifiedClaimRow[];
  }

  insertIncidentBrief(row: IncidentBriefRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO incident_briefs (
        brief_id, title, severity, subject_address, prose, claims_json,
        provenance_json, hallucination_attempts, used_fallback, proof_bundle_id, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.brief_id,
      row.title,
      row.severity,
      row.subject_address,
      row.prose,
      row.claims_json,
      row.provenance_json,
      row.hallucination_attempts,
      row.used_fallback,
      row.proof_bundle_id,
      row.created_at_utc,
    );
  }

  listIncidentBriefs(limit = 30): IncidentBriefRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM incident_briefs ORDER BY created_at_utc DESC LIMIT ?`,
    );
    return stmt.all(limit) as unknown as IncidentBriefRow[];
  }

  getIncidentBriefById(briefId: string): IncidentBriefRow | undefined {
    const stmt = this.db.prepare(
      `SELECT * FROM incident_briefs WHERE brief_id = ?`,
    );
    return stmt.get(briefId) as unknown as IncidentBriefRow | undefined;
  }

  insertHallucinationEvent(row: HallucinationEventRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO hallucination_events (
        event_id, subject_id, attempt_number, rejected_prose, violations_json, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.event_id,
      row.subject_id,
      row.attempt_number,
      row.rejected_prose,
      row.violations_json,
      row.created_at_utc,
    );
  }

  listHallucinationEvents(subjectId?: string, limit = 50): HallucinationEventRow[] {
    if (subjectId) {
      const stmt = this.db.prepare(
        `SELECT * FROM hallucination_events WHERE subject_id = ? ORDER BY created_at_utc DESC LIMIT ?`,
      );
      return stmt.all(subjectId, limit) as unknown as HallucinationEventRow[];
    }
    const stmt = this.db.prepare(
      `SELECT * FROM hallucination_events ORDER BY created_at_utc DESC LIMIT ?`,
    );
    return stmt.all(limit) as unknown as HallucinationEventRow[];
  }

  insertProofBundle(row: ProofBundleRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO proof_bundles (
        bundle_id, subject_type, subject_id, merkle_root, signer_pubkey,
        signature, bundle_json, memo_tx_signature, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.bundle_id,
      row.subject_type,
      row.subject_id,
      row.merkle_root,
      row.signer_pubkey,
      row.signature,
      row.bundle_json,
      row.memo_tx_signature,
      row.created_at_utc,
    );
  }

  getProofBundleById(bundleId: string): ProofBundleRow | undefined {
    const stmt = this.db.prepare(
      `SELECT * FROM proof_bundles WHERE bundle_id = ?`,
    );
    return stmt.get(bundleId) as unknown as ProofBundleRow | undefined;
  }

  insertSquadsProposal(row: SquadsProposalRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO squads_proposals (
        proposal_id, vault_address, multisig_pda, transaction_index,
        input_mint, output_mint, amount_usd, tranche_index, tranche_total,
        status, simulation_json, explorer_url, proof_bundle_id, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.proposal_id,
      row.vault_address,
      row.multisig_pda,
      row.transaction_index,
      row.input_mint,
      row.output_mint,
      row.amount_usd,
      row.tranche_index,
      row.tranche_total,
      row.status,
      row.simulation_json,
      row.explorer_url,
      row.proof_bundle_id,
      row.created_at_utc,
    );
  }

  listSquadsProposals(limit = 50): SquadsProposalRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM squads_proposals ORDER BY created_at_utc DESC LIMIT ?`,
    );
    return stmt.all(limit) as unknown as SquadsProposalRow[];
  }

  insertAuditRun(row: AuditRunRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO audit_runs (
        run_id, started_at_utc, completed_at_utc, passed_count,
        total_count, uncited_number_count, results_json, proof_bundle_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      row.run_id,
      row.started_at_utc,
      row.completed_at_utc,
      row.passed_count,
      row.total_count,
      row.uncited_number_count,
      row.results_json,
      row.proof_bundle_id,
    );
  }

  listAuditRuns(limit = 20): AuditRunRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM audit_runs ORDER BY completed_at_utc DESC LIMIT ?`,
    );
    return stmt.all(limit) as unknown as AuditRunRow[];
  }

  /** Records an x402 payment tx; returns false if it was already used. */
  claimX402Payment(txSignature: string, payer: string): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO x402_payments (tx_signature, payer, used_at_utc) VALUES (?, ?, ?)`,
      )
      .run(txSignature, payer, new Date().toISOString());
    return Number(res.changes) === 1;
  }

  close(): void {
    this.db.close();
  }
}
