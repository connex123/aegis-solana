"use client";

import { useState } from "react";
import { CheckCircle2, Download, ShieldCheck, X, XCircle } from "lucide-react";
import {
  getProofExportUrl,
  verifyProofBundleApi,
  type AegisProofBundle,
  type ProofVerificationReport,
} from "@/lib/api";

export function ProofVerifierModal({
  bundle,
  onClose,
}: {
  bundle: AegisProofBundle | null;
  onClose: () => void;
}) {
  const [jsonText, setJsonText] = useState(() =>
    bundle ? JSON.stringify(bundle, null, 2) : "",
  );
  const [report, setReport] = useState<ProofVerificationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const runVerify = async () => {
    setError(null);
    setVerifying(true);
    try {
      const parsed = JSON.parse(jsonText) as AegisProofBundle;
      const res = await verifyProofBundleApi(parsed);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid JSON bundle");
      setReport(null);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] shadow-xl">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#3730A3]" />
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Cryptographic Merkle &amp; Ed25519 Proof Verifier
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#E2E8F0] p-1 text-[#475569] hover:bg-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {bundle && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="space-y-0.5 font-mono text-[11px]">
                <div>
                  <span className="text-[#64748B]">Bundle:</span>{" "}
                  <span className="font-semibold text-[#0F172A]">
                    {bundle.bundleId}
                  </span>
                </div>
                <div className="break-all">
                  <span className="text-[#64748B]">Merkle Root:</span>{" "}
                  {bundle.merkleRoot}
                </div>
              </div>
              <a
                href={getProofExportUrl(bundle.bundleId)}
                download={`${bundle.bundleId}.aegis-proof.json`}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
              >
                <Download className="h-3.5 w-3.5" />
                Download .aegis-proof.json
              </a>
            </div>
          )}

          <div>
            <label className="mb-1.5 block font-medium text-[#475569]">
              Proof Bundle JSON (edit any byte to test tamper detection)
            </label>
            <textarea
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              rows={10}
              placeholder="Paste any .aegis-proof.json payload here..."
              className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-[11px] text-[#0F172A] focus:border-[#3730A3] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-[#DC2626]">
              {error}
            </div>
          )}

          {report && (
            <div
              className={`rounded-md border p-3.5 ${
                report.valid
                  ? "border-emerald-200 bg-emerald-50"
                  : "border-red-200 bg-red-50"
              }`}
            >
              <div className="mb-2 flex items-center gap-2 font-semibold">
                {report.valid ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
                    <span className="text-[#047857]">
                      VERIFIED — 5/5 Cryptographic &amp; Citation Invariants
                      Passed
                    </span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-[#DC2626]" />
                    <span className="text-[#DC2626]">
                      TAMPER / VERIFICATION FAILURE DETECTED
                    </span>
                  </>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                {Object.entries(report.checks).map(([k, ok]) => (
                  <div
                    key={k}
                    className={`flex items-center justify-between rounded px-2 py-1 ${
                      ok
                        ? "bg-[#FFFFFF] text-[#047857]"
                        : "bg-red-100 text-[#DC2626]"
                    }`}
                  >
                    <span>{k}</span>
                    <span>{ok ? "PASS" : "FAIL"}</span>
                  </div>
                ))}
              </div>
              {report.errors.length > 0 && (
                <ul className="mt-2 space-y-1 font-mono text-[11px] text-[#DC2626]">
                  {report.errors.map((e, i) => (
                    <li key={i}>• {e}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#E2E8F0] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC]"
          >
            Close
          </button>
          <button
            type="button"
            onClick={runVerify}
            disabled={verifying || !jsonText.trim()}
            className="rounded-md bg-[#0F172A] px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {verifying ? "Verifying…" : "Verify Proof Bundle"}
          </button>
        </div>
      </div>
    </div>
  );
}
