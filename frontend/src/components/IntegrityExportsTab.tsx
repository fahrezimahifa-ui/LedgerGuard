"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { API_BASE, apiFetch, type OverviewResponse, type TrialBalance } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents } from "@/lib/format";
import { HatchedProgressBar } from "@/components/MicroCharts";

interface IntegrityExportsTabProps {
  overview: OverviewResponse | null;
  currency: DisplayCurrency;
}

const GOLD_MARTS = [
  {
    id: "ledger_transactions",
    title: "Gold ledger transactions",
    filename: "gold_ledger_transactions.csv",
    desc: "Posted double-entry payments, settlements, fees, fraud scores, and timestamps for Power BI volume and revenue trends.",
    measures: "Net Volume, Fee Take Rate (bps), Flagged Transfer %",
  },
  {
    id: "credit_portfolio_risk",
    title: "Gold credit portfolio risk",
    filename: "gold_credit_portfolio_risk.csv",
    desc: "5,000 scored borrowers with calibrated PD, segment LGD, EAD, Expected Loss, risk grade (A–F), and default flag.",
    measures: "Total Expected Loss, Weighted Avg PD, EL Rate (bps)",
  },
  {
    id: "fraud_alerts",
    title: "Gold fraud alerts",
    filename: "gold_fraud_alerts.csv",
    desc: "Circular laundering rings, smurfing bursts, and shared-device mule hubs with PageRank exposure and evidence notes.",
    measures: "Flagged Exposure, Open Critical Rings, Avg Risk Score",
  },
];

const CLI_SNIPPET = `# 1. Start full PostgreSQL 16 + Redis 7 + FastAPI + Next.js stack
docker compose up --build -d

# 2. Run k6 distributed concurrency & idempotency load test
docker compose --profile loadtest run --rm k6

# 3. Verify zero trial-balance drift after stress run
curl -s http://localhost:8001/api/ledger/trial-balance`;

export default function IntegrityExportsTab({ overview, currency }: IntegrityExportsTabProps) {
  const [tb, setTb] = useState<TrialBalance | null>(overview?.trial_balance ?? null);
  const [auditing, setAuditing] = useState(false);
  const [copied, setCopied] = useState(false);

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

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(CLI_SNIPPET);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable in headless context
    }
  };

  const fx = overview?.fx_usd_idr ?? 15850;
  const reconciledCount = tb ? tb.accounts_verified - tb.accounts_mismatched : 0;

  return (
    <div className="space-y-4">
      {/* Focal Top Audit Hero (Zero Nested Boxes Inside Card) */}
      <section className="card-surface p-6">
        <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                Trial balance &amp; accounting invariant auditor
              </h2>
              {tb && (
                <span
                  className={`status-tag ${
                    tb.balanced
                      ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                      : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                  }`}
                >
                  {tb.balanced ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                  ) : (
                    <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                  )}
                  {tb.balanced ? "Balanced" : "Drift detected"}
                </span>
              )}
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
              Re-aggregates every immutable ledger line and verifies each materialized account balance matches its derived sum.
            </p>
          </div>
          <button
            type="button"
            disabled={auditing}
            onClick={runAudit}
            className="btn-primary inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 px-4 py-1.5 text-[12.5px] font-medium"
          >
            {auditing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} />}
            Re-run audit
          </button>
        </div>

        {tb && (
          <div key={`${tb.checked_at}-${currency}`} className="panel-enter mt-5 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
            {/* Primary Proof Focal Readout */}
            <div className="lg:col-span-5">
              <span className="text-[12px] font-medium text-[var(--text-muted)]">
                Imbalance delta (ΣDr − ΣCr)
              </span>
              <div
                className={`mt-1 text-[34px] font-light leading-none tracking-[-0.03em] tabular-nums ${
                  tb.balanced ? "text-[var(--status-ok)]" : "text-[var(--status-danger)]"
                }`}
              >
                {formatMoneyFromCents(tb.delta_cents, currency, fx)}
              </div>
              <div className="mt-3">
                <HatchedProgressBar
                  segments={
                    tb.accounts_mismatched > 0
                      ? [
                          { ratio: reconciledCount, tone: "ok", label: "Reconciled" },
                          { ratio: tb.accounts_mismatched, tone: "hatched-danger", label: "Mismatched" },
                        ]
                      : [{ ratio: 1, tone: "ok", label: "100% reconciled" }]
                  }
                  height={6}
                />
              </div>
              <div className="mt-2 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                {reconciledCount} of {tb.accounts_verified} accounts reconciled across {tb.line_count} immutable lines
              </div>
            </div>

            {/* Clean Hairline-Divided Totals */}
            <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] pt-4 sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:col-span-7 lg:border-t-0 lg:border-l lg:pl-6 lg:pt-0">
              <div className="py-2 sm:pr-5 sm:py-0">
                <div className="text-[12px] text-[var(--text-muted)]">Total debits posted</div>
                <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                  {formatMoneyFromCents(tb.total_debits_cents, currency, fx)}
                </div>
                <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">Integer-cent verified sum</div>
              </div>
              <div className="py-2 sm:pl-5 sm:py-0">
                <div className="text-[12px] text-[var(--text-muted)]">Total credits posted</div>
                <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                  {formatMoneyFromCents(tb.total_credits_cents, currency, fx)}
                </div>
                <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">Exact 1:1 double-entry match</div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Power BI Gold Mart Exports (Zero Nested Gray Boxes) */}
      <section className="space-y-3">
        <div className="flex flex-col gap-0.5 px-1 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[14px] font-medium text-[var(--text-primary)]">
            Power BI gold mart exports
          </h2>
          <span className="text-[12px] text-[var(--text-muted)]">CSV datasets ready for DirectQuery / Import</span>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {GOLD_MARTS.map((mart) => (
            <div key={mart.id} className="card-surface flex flex-col justify-between p-5">
              <div>
                <div className="font-mono text-[11px] font-medium text-[var(--accent-cobalt)]">
                  {mart.filename}
                </div>
                <h3 className="mt-1.5 text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                  {mart.title}
                </h3>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  {mart.desc}
                </p>
                <div className="mt-3 border-t border-[var(--border-subtle)] pt-3 text-[11.5px] text-[var(--text-muted)]">
                  <span className="font-medium text-[var(--text-secondary)]">DAX KPIs:</span> {mart.measures}
                </div>
              </div>
              <a
                href={`${API_BASE}/api/exports/${mart.id}.csv`}
                download={mart.filename}
                className="btn-secondary mt-4 inline-flex min-h-[38px] items-center justify-center gap-2 px-3.5 py-2 text-[12.5px] font-medium"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                Download CSV
              </a>
            </div>
          ))}
        </div>
      </section>

      {/* Reproducible Load Testing Console */}
      <section className="card-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Reproducible load testing &amp; stack verification
            </h2>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="btn-secondary inline-flex h-8 items-center gap-1.5 px-2.5 text-[11.5px] font-medium"
          >
            {copied ? <Check key="chk" className="icon-pop h-3.5 w-3.5 text-[var(--status-ok)]" /> : <Copy key="cpy" className="icon-pop h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
          Run the Docker Compose stack (PostgreSQL 16 + Redis 7) with the k6 concurrency harness to validate p95 latency and zero drift under load.
        </p>

        <pre className="table-scroll mt-4 overflow-x-auto rounded-[10px] bg-[var(--bg-code)] p-4 font-mono text-[12px] leading-relaxed text-slate-100">
          {CLI_SNIPPET}
        </pre>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" strokeWidth={1.8} />
            Integer-cent storage (zero float drift)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" strokeWidth={1.8} />
            Deadlock-free lexicographical account locks
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" strokeWidth={1.8} />
            Power BI RLS &amp; DAX guide in docs/POWERBI_DAX_RLS_GUIDE.md
          </span>
        </div>
      </section>
    </div>
  );
}
