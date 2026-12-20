"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Download, FileSpreadsheet, Loader2, RefreshCw, ShieldCheck, Terminal } from "lucide-react";
import { API_BASE, apiFetch, type OverviewResponse, type TrialBalance } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents } from "@/lib/format";

interface IntegrityExportsTabProps {
  overview: OverviewResponse | null;
  currency: DisplayCurrency;
}

const GOLD_MARTS = [
  {
    id: "ledger_transactions",
    title: "Gold Ledger Transactions",
    filename: "gold_ledger_transactions.csv",
    desc: "Every posted double-entry payment, settlement, fee, fraud score, and timestamp for Power BI volume and revenue trends.",
    measures: "Net Volume, Fee Take Rate (bps), Flagged Transfer %",
  },
  {
    id: "credit_portfolio_risk",
    title: "Gold Credit Portfolio Risk (5,000 rows)",
    filename: "gold_credit_portfolio_risk.csv",
    desc: "Scored borrower cohort with PD, segment LGD, EAD, Expected Loss, risk grade (A–F), country, and observed default flag.",
    measures: "Total Expected Loss, Weighted Avg PD, EL Rate (bps)",
  },
  {
    id: "fraud_alerts",
    title: "Gold Fraud Alerts",
    filename: "gold_fraud_alerts.csv",
    desc: "NetworkX circular laundering rings, smurfing bursts, and shared-device mule hubs with exposure amounts and evidence notes.",
    measures: "Total Flagged Exposure, Open Critical Rings, Avg Risk Score",
  },
];

export default function IntegrityExportsTab({ overview, currency }: IntegrityExportsTabProps) {
  const [tb, setTb] = useState<TrialBalance | null>(overview?.trial_balance ?? null);
  const [auditing, setAuditing] = useState(false);

  const runAudit = useCallback(async () => {
    setAuditing(true);
    try {
      const res = await apiFetch<TrialBalance>("/api/ledger/trial-balance");
      setTb(res);
    } finally {
      setAuditing(false);
    }
  }, []);

  useEffect(() => {
    runAudit();
  }, [runAudit]);

  const fx = overview?.fx_usd_idr ?? 15850;

  return (
    <div className="space-y-5">
      {/* Live Accounting Invariant Auditor */}
      <section className="card-surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              Trial Balance &amp; Accounting Invariant Auditor
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Re-aggregates every immutable ledger line and verifies every materialized account balance equals its derived posting sum.
            </p>
          </div>
          <button
            type="button"
            disabled={auditing}
            onClick={runAudit}
            className="btn-primary inline-flex min-h-[38px] items-center gap-2 px-4 py-1.5 text-[13px] font-semibold"
          >
            {auditing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Re-run audit
          </button>
        </div>

        {tb && (
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg bg-[var(--bg-canvas)] p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">Total Debits</div>
              <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                {formatMoneyFromCents(tb.total_debits_cents, currency, fx)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--bg-canvas)] p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">Total Credits</div>
              <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                {formatMoneyFromCents(tb.total_credits_cents, currency, fx)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--status-ok-bg)] p-3.5">
              <div className="text-[11px] text-[var(--status-ok)]">Imbalance Delta (ΣDr − ΣCr)</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-[18px] font-semibold tabular-nums text-[var(--status-ok)]">
                <CheckCircle2 className="h-4 w-4" />
                {formatMoneyFromCents(tb.delta_cents, currency, fx)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--bg-canvas)] p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">Accounts Reconciled</div>
              <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                {tb.accounts_verified - tb.accounts_mismatched}/{tb.accounts_verified}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">{tb.line_count} lines checked</div>
            </div>
          </div>
        )}
      </section>

      {/* Gold BI Exports for Power BI */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-[var(--accent-solid)]" />
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Power BI Gold Mart Exports
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {GOLD_MARTS.map((mart) => (
            <div key={mart.id} className="card-surface flex flex-col justify-between p-5">
              <div>
                <div className="font-mono text-[11px] font-medium text-[var(--accent-solid)]">
                  {mart.filename}
                </div>
                <h3 className="font-display mt-1 text-[15px] font-semibold text-[var(--text-primary)]">
                  {mart.title}
                </h3>
                <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {mart.desc}
                </p>
                <div className="mt-3 rounded-md bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
                  <span className="font-semibold text-[var(--text-secondary)]">DAX KPIs:</span> {mart.measures}
                </div>
              </div>
              <a
                href={`${API_BASE}/api/exports/${mart.id}.csv`}
                download={mart.filename}
                className="btn-secondary mt-4 inline-flex min-h-[38px] items-center justify-center gap-2 px-3.5 py-2 text-[12px] font-semibold"
              >
                <Download className="h-3.5 w-3.5" />
                Download CSV
              </a>
            </div>
          ))}
        </div>
      </section>

      {/* k6 & Reproducible Verification Commands */}
      <section className="card-surface p-5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[var(--text-secondary)]" />
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Reproducible Load Testing &amp; Stack Verification
          </h2>
        </div>
        <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
          Run the Docker Compose stack (PostgreSQL 16 + Redis 7) with the k6 concurrency harness to validate p95 latency and zero balance drift under load.
        </p>

        <pre className="table-scroll mt-3.5 overflow-x-auto rounded-lg bg-[#0F172A] p-4 font-mono text-[12px] leading-relaxed text-slate-100">
{`# 1. Start full PostgreSQL 16 + Redis 7 + FastAPI + Next.js stack
docker compose up --build -d

# 2. Run k6 distributed concurrency & idempotency load test
docker compose --profile loadtest run --rm k6

# 3. Verify zero trial-balance drift after stress run
curl -s http://localhost:8001/api/ledger/trial-balance`}
        </pre>

        <div className="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[var(--status-ok)]" />
            Integer-cent storage (zero IEEE-754 drift)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[var(--status-ok)]" />
            Deadlock-free lexicographical account lock order
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[var(--status-ok)]" />
            Full RLS &amp; DAX guide in docs/POWERBI_DAX_RLS_GUIDE.md
          </span>
        </div>
      </section>
    </div>
  );
}
