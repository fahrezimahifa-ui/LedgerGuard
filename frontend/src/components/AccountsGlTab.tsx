"use client";

import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Unlock,
  Upload,
} from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { type AccountItem, type ActorRole, apiFetch } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents, formatShortTime } from "@/lib/format";

interface StatementLine {
  id: number;
  journal_entry_id: string;
  direction: "DEBIT" | "CREDIT";
  amount_cents: number;
  balance_after_cents: number;
  created_at: string;
}

interface ReconResult {
  total_rows: number;
  matched_count: number;
  mismatched_count: number;
  missing_in_ledger_count: number;
  matched: Array<{ reference: string; amount_cents: number }>;
  mismatched: Array<{ reference: string; bank_cents: number; ledger_cents: number; diff_cents: number }>;
  missing_in_ledger: Array<{ reference: string; bank_cents: number }>;
}

interface AccountsGlTabProps {
  currency: DisplayCurrency;
  fxRate: number;
  role: ActorRole;
  onRefreshAll: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", message: string) => void;
}

export default function AccountsGlTab({
  currency,
  fxRate,
  role,
  onRefreshAll,
  onNotify,
}: AccountsGlTabProps) {
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statement, setStatement] = useState<StatementLine[]>([]);
  const [stmtLoading, setStmtLoading] = useState(false);

  // Create account state
  const [showCreate, setShowCreate] = useState(false);
  const [newId, setNewId] = useState("ACC-WALLET-NEW");
  const [newName, setNewName] = useState("Garuda Express Treasury");
  const [newCat, setNewCat] = useState<"WALLET" | "MERCHANT">("WALLET");
  const [newCountry, setNewCountry] = useState<"ID" | "US" | "SG">("ID");
  const [newInitUsd, setNewInitUsd] = useState("25000");
  const [creating, setCreating] = useState(false);

  // CSV Reconciliation state
  const [csvText, setCsvText] = useState("reference,amount_usd\nTXN-SAMPLE01,1250.00");
  const [recon, setRecon] = useState<ReconResult | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiFetch<{ accounts: AccountItem[] }>("/api/accounts");
      setAccounts(res.accounts);
      setSelectedId((prev) => prev ?? (res.accounts[0]?.id ?? null));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const loadStatement = useCallback(async (accId: string) => {
    setStmtLoading(true);
    try {
      const res = await apiFetch<{ lines: StatementLine[] }>(`/api/accounts/${encodeURIComponent(accId)}/statement?limit=25`);
      setStatement(res.lines);
    } finally {
      setStmtLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadStatement(selectedId);
  }, [selectedId, loadStatement]);

  const handleToggleFreeze = async (acc: AccountItem) => {
    try {
      if (acc.is_frozen) {
        await apiFetch(`/api/accounts/${acc.id}/unfreeze`, { method: "POST" });
        onNotify("success", `Unfroze ${acc.id}.`);
      } else {
        await apiFetch(`/api/accounts/${acc.id}/freeze`, {
          method: "POST",
          body: JSON.stringify({ reason: `Manual freeze by ${role}` }),
        });
        onNotify("info", `Froze ${acc.id}. Outgoing & incoming transfers blocked (HTTP 423).`);
      }
      await Promise.all([loadAccounts(), onRefreshAll()]);
      if (selectedId === acc.id) void loadStatement(acc.id);
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "Switch role to Risk Analyst or Approver to freeze/unfreeze.");
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await apiFetch("/api/accounts", {
        method: "POST",
        body: JSON.stringify({
          id: newId.trim().toUpperCase(),
          name: newName.trim(),
          category: newCat,
          country: newCountry,
          initial_balance_cents: Math.round(Math.max(0, Number(newInitUsd) || 0) * 100),
        }),
      });
      onNotify("success", `Created ${newId.trim().toUpperCase()} with balanced treasury funding.`);
      setShowCreate(false);
      setSelectedId(newId.trim().toUpperCase());
      await Promise.all([loadAccounts(), onRefreshAll()]);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "Could not create account.");
    } finally {
      setCreating(false);
    }
  };

  const loadSampleClearingCsv = async () => {
    const res = await apiFetch<{ entries: Array<{ reference: string; total_amount_cents: number }> }>(
      "/api/ledger/entries?limit=5"
    );
    const lines = ["reference,amount_cents"];
    res.entries.slice(0, 3).forEach((e) => lines.push(`${e.reference},${e.total_amount_cents}`));
    if (res.entries[3]) lines.push(`${res.entries[3].reference},${res.entries[3].total_amount_cents + 500}`);
    lines.push("TXN-BANK-ONLY99,42000");
    setCsvText(lines.join("\n"));
  };

  const handleReconcile = async () => {
    setReconciling(true);
    try {
      const res = await apiFetch<ReconResult>("/api/reconciliation/csv", {
        method: "POST",
        body: JSON.stringify({ csv_text: csvText }),
      });
      setRecon(res);
      onNotify("info", `Reconciled ${res.total_rows} rows: ${res.matched_count} matched, ${res.mismatched_count} variance.`);
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "CSV reconciliation failed.");
    } finally {
      setReconciling(false);
    }
  };

  const selectedAcc = accounts.find((a) => a.id === selectedId) ?? null;

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="skeleton h-[340px]" />
        <div className="skeleton h-[260px]" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        {/* Accounts & GL Directory */}
        <section className="card-surface overflow-hidden xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-6 py-4">
            <div>
              <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                Chart of accounts &amp; wallets ({accounts.length})
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Click any account to inspect running statement lines or enforce compliance freezes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12px] font-medium"
            >
              <Plus className="h-3.5 w-3.5" />
              New account
            </button>
          </div>

          <div className="collapse-grid" data-open={showCreate ? "true" : "false"}>
            <div className="collapse-inner">
              <form onSubmit={handleCreate} className="grid grid-cols-2 gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-well)] p-4 sm:grid-cols-3">
                <input value={newId} onChange={(e) => setNewId(e.target.value)} placeholder="ACC-WALLET-09" className="h-9 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2.5 font-mono text-[12px]" required />
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Account name" className="h-9 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2.5 text-[12px]" required />
                <input type="number" min={0} step="100" value={newInitUsd} onChange={(e) => setNewInitUsd(e.target.value)} placeholder="Initial USD" className="h-9 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2.5 text-[12px] tabular-nums" />
                <select value={newCat} onChange={(e) => setNewCat(e.target.value as "WALLET" | "MERCHANT")} className="h-9 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2.5 text-[12px]">
                  <option value="WALLET">Wallet</option>
                  <option value="MERCHANT">Merchant</option>
                </select>
                <select value={newCountry} onChange={(e) => setNewCountry(e.target.value as "ID" | "US" | "SG")} className="h-9 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2.5 text-[12px]">
                  <option value="ID">Indonesia (ID)</option>
                  <option value="US">United States (US)</option>
                  <option value="SG">Singapore (SG)</option>
                </select>
                <button type="submit" disabled={creating} className="btn-primary inline-flex h-9 items-center justify-center gap-1.5 text-[12px] font-medium">
                  {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Create &amp; fund
                </button>
              </form>
            </div>
          </div>

          <div className="table-scroll max-h-[420px] overflow-auto">
            <table className="w-full min-w-[580px] border-collapse text-left text-[12.5px]">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-muted)]">
                  <th className="px-6 py-2.5">Account</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Risk</th>
                  <th className="px-3 py-2.5 text-right">Balance</th>
                  <th className="px-6 py-2.5 text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {accounts.map((acc) => {
                  const selected = acc.id === selectedId;
                  return (
                    <tr
                      key={acc.id}
                      onClick={() => setSelectedId(acc.id)}
                      className={`cursor-pointer transition-colors ${selected ? "bg-[var(--accent-cobalt-soft)]/50" : "hover:bg-[var(--bg-well)]/60"}`}
                    >
                      <td className="px-6 py-2.5">
                        <div className="flex items-center gap-2 font-mono text-[12px] font-medium text-[var(--text-primary)]">
                          {acc.id}
                          {acc.is_frozen && (
                            <span className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)]">Frozen</span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">{acc.name}</div>
                      </td>
                      <td className="px-3 py-2.5 text-[11.5px] text-[var(--text-secondary)]">
                        {acc.category} ({acc.country})
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`status-tag ${acc.risk_tier === "HIGH" ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]" : "bg-[var(--bg-well)] text-[var(--text-secondary)]"}`}>
                          {acc.risk_tier}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium text-[var(--text-primary)]">
                        {formatMoneyFromCents(acc.balance_cents, currency, fxRate)}
                      </td>
                      <td className="px-6 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {acc.category !== "SYSTEM" ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleFreeze(acc)}
                            className="btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium"
                          >
                            {acc.is_frozen ? <Unlock className="h-3 w-3 text-[var(--status-ok)]" /> : <Lock className="h-3 w-3 text-[var(--status-danger)]" />}
                            {acc.is_frozen ? "Unfreeze" : "Freeze"}
                          </button>
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">System GL</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Selected Account Running Statement */}
        <section className="card-surface overflow-hidden xl:col-span-5">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
            <div>
              <h2 className="text-[14.5px] font-medium text-[var(--text-primary)]">
                Account statement
              </h2>
              <p className="mt-0.5 font-mono text-[11.5px] text-[var(--text-muted)]">
                {selectedAcc ? `${selectedAcc.id} — ${selectedAcc.device_fingerprint}` : "Select an account"}
              </p>
            </div>
            {selectedAcc && (
              <span className="text-[13.5px] font-medium text-[var(--text-primary)] tabular-nums">
                {formatMoneyFromCents(selectedAcc.balance_cents, currency, fxRate)}
              </span>
            )}
          </div>
          <div className="table-scroll max-h-[420px] overflow-auto">
            {stmtLoading ? (
              <div className="p-5 space-y-2">
                <div className="skeleton h-8" />
                <div className="skeleton h-8" />
                <div className="skeleton h-8" />
              </div>
            ) : statement.length === 0 ? (
              <div className="p-8 text-center text-[12.5px] text-[var(--text-muted)]">No ledger lines yet for this account.</div>
            ) : (
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="sticky top-0 bg-white">
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="px-5 py-2.5">Leg</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-5 py-2.5 text-right">Running Bal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                  {statement.map((l) => (
                    <tr key={l.id}>
                      <td className="px-5 py-2">
                        <div className="flex items-center gap-1.5">
                          <span className={`status-tag ${l.direction === "CREDIT" ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]" : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"}`}>
                            {l.direction}
                          </span>
                          <span className="font-mono text-[10.5px] text-[var(--text-muted)]">{formatShortTime(l.created_at)}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right font-medium text-[var(--text-primary)]">
                        {l.direction === "CREDIT" ? "+" : "-"}
                        {formatMoneyFromCents(l.amount_cents, currency, fxRate)}
                      </td>
                      <td className="px-5 py-2 text-right text-[var(--text-secondary)]">
                        {formatMoneyFromCents(l.balance_after_cents, currency, fxRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      {/* CSV Clearing Reconciliation */}
      <section className="card-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-[15px] font-medium text-[var(--text-primary)]">
              <FileSpreadsheet className="h-4 w-4 text-[var(--accent-cobalt)]" strokeWidth={1.75} />
              External bank &amp; clearing CSV reconciliation
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Paste or upload a settlement file (<code className="font-mono text-[11px] text-[var(--text-primary)]">reference,amount_usd</code> or <code className="font-mono text-[11px] text-[var(--text-primary)]">amount_cents</code>) to detect variances and unposted bank rows.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.txt"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const r = new FileReader();
                r.onload = () => setCsvText(String(r.result || ""));
                r.readAsText(f);
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => void loadSampleClearingCsv()} className="btn-secondary h-8 px-3 text-[12px] font-medium">
              Load live sample
            </button>
            <button type="button" onClick={() => fileRef.current?.click()} className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px] font-medium">
              <Upload className="h-3.5 w-3.5" />
              Upload CSV
            </button>
            <button type="button" disabled={reconciling} onClick={() => void handleReconcile()} className="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12px] font-medium">
              {reconciling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Reconcile
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className="w-full rounded-[10px] bg-[var(--bg-code)] p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100 focus:outline-none"
          />
          {recon ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <div className="inner-well p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">Matched</div>
                  <div className="mt-0.5 text-[20px] font-medium text-[var(--status-ok)] tabular-nums">{recon.matched_count}</div>
                </div>
                <div className="inner-well p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">Variance</div>
                  <div className="mt-0.5 text-[20px] font-medium text-[var(--status-warn)] tabular-nums">{recon.mismatched_count}</div>
                </div>
                <div className="inner-well p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">Missing</div>
                  <div className="mt-0.5 text-[20px] font-medium text-[var(--status-danger)] tabular-nums">{recon.missing_in_ledger_count}</div>
                </div>
              </div>
              <div className="max-h-[120px] space-y-1.5 overflow-auto text-[12px]">
                {recon.mismatched.map((m) => (
                  <div key={m.reference} className="flex items-center justify-between rounded-[7px] bg-[var(--status-warn-bg)] px-3 py-1.5 text-[var(--status-warn)] tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-mono"><AlertTriangle className="h-3.5 w-3.5" /> {m.reference}</span>
                    <span>Diff {formatMoneyFromCents(m.diff_cents, currency, fxRate)}</span>
                  </div>
                ))}
                {recon.missing_in_ledger.map((m) => (
                  <div key={m.reference} className="flex items-center justify-between rounded-[7px] bg-[var(--status-danger-bg)] px-3 py-1.5 text-[var(--status-danger)] tabular-nums">
                    <span className="font-mono">{m.reference}</span>
                    <span>Unposted ({formatMoneyFromCents(m.bank_cents, currency, fxRate)})</span>
                  </div>
                ))}
                {recon.matched.map((m) => (
                  <div key={m.reference} className="flex items-center justify-between rounded-[7px] bg-[var(--status-ok-bg)] px-3 py-1.5 text-[var(--status-ok)] tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-mono"><CheckCircle2 className="h-3.5 w-3.5" /> {m.reference}</span>
                    <span>{formatMoneyFromCents(m.amount_cents, currency, fxRate)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="inner-well flex items-center justify-center p-6 text-[12.5px] text-[var(--text-muted)]">
              Click Load live sample and Reconcile to verify bank settlement matching against the ledger.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
