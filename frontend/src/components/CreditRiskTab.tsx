"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  ShieldX,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiFetch, type CreditScoreResponse, type CreditSummaryResponse } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromUsd, humanizeLabel } from "@/lib/format";
import { HatchedProgressBar } from "@/components/MicroCharts";

interface CreditRiskTabProps {
  currency: DisplayCurrency;
  fxRate: number;
}

const DRIVER_SHORT_LABELS: Record<string, string> = {
  annual_income_k: "Annual income",
  loan_amount_k: "Facility size",
  dti_ratio: "DTI ratio",
  credit_utilization: "Utilization",
  credit_history_months: "Credit history",
  delinquencies_24m: "Delinquencies",
  chargeback_rate_bps: "Chargebacks",
  seg_bnpl: "BNPL segment",
  seg_corp: "Corp card",
};

export default function CreditRiskTab({ currency, fxRate }: CreditRiskTabProps) {
  const [summary, setSummary] = useState<CreditSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);

  // Interactive Underwriting Scorer state
  const [segment, setSegment] = useState<"SME_MERCHANT" | "BNPL_CONSUMER" | "CORPORATE_CARD">("SME_MERCHANT");
  const [income, setIncome] = useState<number>(92000);
  const [loanAmt, setLoanAmt] = useState<number>(24000);
  const [dti, setDti] = useState<number>(0.36);
  const [util, setUtil] = useState<number>(0.52);
  const [historyMo, setHistoryMo] = useState<number>(54);
  const [delinq, setDelinq] = useState<number>(1);
  const [cbBps, setCbBps] = useState<number>(45);
  const [scoring, setScoring] = useState(false);
  const [scoreResult, setScoreResult] = useState<CreditScoreResponse | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const runScore = useCallback(async () => {
    setScoring(true);
    try {
      const res = await apiFetch<CreditScoreResponse>("/api/credit/score", {
        method: "POST",
        body: JSON.stringify({
          segment,
          annual_income_usd: income,
          loan_amount_usd: loanAmt,
          dti_ratio: dti,
          credit_utilization: util,
          credit_history_months: historyMo,
          delinquencies_24m: delinq,
          chargeback_rate_bps: cbBps,
        }),
      });
      setScoreResult(res);
    } catch {
      // keep prior result
    } finally {
      setScoring(false);
    }
  }, [segment, income, loanAmt, dti, util, historyMo, delinq, cbBps]);

  const loadSummary = useCallback(async () => {
    setError(null);
    try {
      const data = await apiFetch<CreditSummaryResponse>("/api/credit/summary");
      setSummary(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load Basel credit risk summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
    runScore();
  }, [loadSummary]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="skeleton h-[156px] lg:col-span-5" />
          <div className="skeleton h-[156px] lg:col-span-7" />
        </div>
        <div className="skeleton h-[380px]" />
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <div className="skeleton h-[300px]" />
          <div className="skeleton h-[300px]" />
        </div>
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
          <h2 className="text-[15px] font-medium">Credit engine unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button
          type="button"
          onClick={loadSummary}
          className="btn-secondary inline-flex h-10 items-center gap-2 px-4 text-[13px] font-medium"
        >
          <RefreshCw className="h-4 w-4" strokeWidth={1.7} />
          Retry
        </button>
      </div>
    );
  }

  const sc = summary.models.scorecard_calibrated;
  const hgb = summary.models.challenger_hgb;
  const psi = summary.psi;

  return (
    <div className="space-y-4">
      {/* Asymmetric Model Governance Bento (replaces 5 equal-sized mono boxes) */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-12" aria-label="Credit model governance">
        {/* Left Focal Model Card: ROC-AUC & KS Separation */}
        <div className="card-surface flex flex-col justify-between p-6 lg:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[12px] font-medium text-[var(--text-muted)]">
                Calibrated scorecard ROC-AUC
              </span>
              <div className="mt-1.5 flex items-baseline gap-3">
                <span className="text-[36px] font-light leading-none tracking-[-0.035em] text-[var(--text-primary)] tabular-nums">
                  {sc.roc_auc.toFixed(4)}
                </span>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                  vs HGB {hgb.roc_auc.toFixed(4)}
                </span>
              </div>
            </div>
            <span className="status-tag bg-[var(--accent-cobalt-soft)] text-[var(--accent-cobalt-deep)] tabular-nums">
              KS {(sc.ks_stat * 100).toFixed(1)}%
            </span>
          </div>

          <div className="mt-4 space-y-2">
            <HatchedProgressBar
              segments={[
                { ratio: sc.roc_auc, tone: "cobalt", label: "Model discrimination" },
                { ratio: Math.max(0.05, 1 - sc.roc_auc), tone: "muted", label: "Residual variance" },
              ]}
              height={6}
            />
            <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)] tabular-nums">
              <span>Max TPR–FPR separation</span>
              <span>Platt-calibrated probabilities</span>
            </div>
          </div>
        </div>

        {/* Right Unified Hairline Governance & Portfolio Strip */}
        <div className="card-surface flex flex-col justify-between lg:col-span-7">
          <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="p-5">
              <div className="text-[12px] font-medium text-[var(--text-muted)]">PR-AUC (imbalanced)</div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                {sc.pr_auc.toFixed(4)}
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                Challenger {hgb.pr_auc.toFixed(4)}
              </div>
            </div>

            <div className="p-5">
              <div className="text-[12px] font-medium text-[var(--text-muted)]">Brier calibration</div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                {sc.brier_score.toFixed(4)}
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                Lower indicates tighter fit
              </div>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-muted)]">PSI drift</span>
                <span
                  className={`status-tag ${
                    psi.status === "STABLE"
                      ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                      : psi.status === "MONITOR"
                      ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                  }`}
                >
                  {psi.status === "STABLE" ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                  ) : (
                    <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                  )}
                  {humanizeLabel(psi.status)}
                </span>
              </div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                {psi.value.toFixed(4)}
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                PD {psi.baseline_mean_pd_pct}% → {psi.recent_mean_pd_pct}%
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-well)]/50 px-5 py-3 text-[12px] text-[var(--text-secondary)] tabular-nums">
            <span>{summary.portfolio.total_borrowers.toLocaleString()} scored loans</span>
            <span>Observed default {summary.portfolio.observed_default_rate_pct.toFixed(2)}%</span>
            <span>Weighted LGD {summary.portfolio.weighted_avg_lgd_pct.toFixed(1)}%</span>
            <span className="font-medium text-[var(--text-primary)]">
              EL {formatMoneyFromUsd(summary.portfolio.total_expected_loss_usd, currency, fxRate, true)}
            </span>
          </div>
        </div>
      </section>

      {/* Interactive Live Borrower Underwriting Workbench */}
      <section className="card-surface p-6">
        <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Interactive Basel underwriting scorer
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
              Adjust borrower attributes to compute calibrated PD, segment LGD, EAD, Expected Loss, and log-odds attribution.
            </p>
          </div>
          <button
            type="button"
            disabled={scoring}
            onClick={runScore}
            className="btn-primary inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 px-4 py-2 text-[13px] font-medium"
          >
            {scoring ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-3.5 w-3.5" strokeWidth={1.8} />}
            {scoring ? "Scoring…" : "Score borrower"}
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Controls */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:col-span-5">
            <div className="sm:col-span-2">
              <label htmlFor="cr-seg" className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                Credit segment (collateral LGD tier)
              </label>
              <select
                id="cr-seg"
                value={segment}
                onChange={(e) => setSegment(e.target.value as typeof segment)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-strong)] bg-white px-3 text-[13px] text-[var(--text-primary)]"
              >
                <option value="SME_MERCHANT">SME Merchant (Secured, 35% LGD)</option>
                <option value="CORPORATE_CARD">Corporate Card (45% LGD)</option>
                <option value="BNPL_CONSUMER">BNPL Consumer (Unsecured, 65% LGD)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cr-inc" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Annual income</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">${(income / 1000).toFixed(0)}K</span>
              </label>
              <input id="cr-inc" type="range" min={12000} max={300000} step={2000} value={income} onChange={(e) => setIncome(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div>
              <label htmlFor="cr-loan" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Facility amount</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">${(loanAmt / 1000).toFixed(0)}K</span>
              </label>
              <input id="cr-loan" type="range" min={2000} max={180000} step={1000} value={loanAmt} onChange={(e) => setLoanAmt(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div>
              <label htmlFor="cr-dti" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Debt-to-income</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">{(dti * 100).toFixed(0)}%</span>
              </label>
              <input id="cr-dti" type="range" min={0.05} max={0.85} step={0.01} value={dti} onChange={(e) => setDti(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div>
              <label htmlFor="cr-util" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Credit utilization</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">{(util * 100).toFixed(0)}%</span>
              </label>
              <input id="cr-util" type="range" min={0.05} max={0.99} step={0.01} value={util} onChange={(e) => setUtil(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div>
              <label htmlFor="cr-hist" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Credit history</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">{historyMo} mo</span>
              </label>
              <input id="cr-hist" type="range" min={6} max={180} step={2} value={historyMo} onChange={(e) => setHistoryMo(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div>
              <label htmlFor="cr-delinq" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Delinquencies (24m)</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">{delinq}</span>
              </label>
              <input id="cr-delinq" type="range" min={0} max={6} step={1} value={delinq} onChange={(e) => setDelinq(Number(e.target.value))} className="ink-slider w-full" />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="cr-cb" className="mb-1.5 flex justify-between text-[12px] text-[var(--text-secondary)]">
                <span>Merchant chargeback rate</span>
                <span className="font-medium tabular-nums text-[var(--text-primary)]">{cbBps} bps</span>
              </label>
              <input id="cr-cb" type="range" min={0} max={260} step={5} value={cbBps} onChange={(e) => setCbBps(Number(e.target.value))} className="ink-slider w-full" />
            </div>
          </div>

          {/* Live Output Strip (Zero Nested Card Soup) + Attribution Chart */}
          <div className="space-y-4 xl:col-span-7">
            {scoreResult && (
              <>
                <div
                  key={`${scoreResult.pd_pct}-${scoreResult.decision}-${scoreResult.expected_loss_usd}`}
                  className="panel-enter inner-well grid grid-cols-2 divide-y divide-[var(--border-subtle)] sm:grid-cols-4 sm:divide-x sm:divide-y-0"
                >
                  <div className="px-4 py-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Calibrated PD</div>
                    <div className="mt-1 text-[22px] font-normal tabular-nums text-[var(--text-primary)]">
                      {scoreResult.pd_pct.toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      HGB {scoreResult.challenger_pd_pct}%
                    </div>
                  </div>

                  <div className="px-4 py-3">
                    <div className="text-[11px] text-[var(--text-muted)]">LGD / EAD</div>
                    <div className="mt-1 text-[20px] font-normal tabular-nums text-[var(--text-primary)]">
                      {scoreResult.lgd_pct.toFixed(0)}%
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {formatMoneyFromUsd(scoreResult.ead_usd, currency, fxRate, true)}
                    </div>
                  </div>

                  <div className="px-4 py-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Expected loss</div>
                    <div className="mt-1 text-[20px] font-normal tabular-nums text-[var(--text-primary)]">
                      {formatMoneyFromUsd(scoreResult.expected_loss_usd, currency, fxRate)}
                    </div>
                  </div>

                  <div className="flex flex-col justify-center px-4 py-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Decision</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-[20px] font-medium text-[var(--text-primary)]">
                        {scoreResult.risk_grade}
                      </span>
                      <span
                        className={`status-tag ${
                          scoreResult.decision === "APPROVE"
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : scoreResult.decision === "DECLINE"
                            ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                      >
                        {scoreResult.decision === "APPROVE" ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        ) : scoreResult.decision === "DECLINE" ? (
                          <ShieldX className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        ) : (
                          <Clock className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        )}
                        {humanizeLabel(scoreResult.decision)}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-[12px] font-medium text-[var(--text-muted)]">
                    Additive log-odds risk drivers
                  </div>
                  <div className="h-[220px] min-h-[220px] w-full">
                    {mounted && (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={scoreResult.drivers.map((d) => ({
                            ...d,
                            shortLabel: DRIVER_SHORT_LABELS[d.feature] ?? d.label,
                          }))}
                          layout="vertical"
                          margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                        >
                          <CartesianGrid stroke="#EEF0F4" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                          <YAxis
                            dataKey="shortLabel"
                            type="category"
                            width={118}
                            interval={0}
                            tick={{ fontSize: 11.5, fill: "#334155" }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            formatter={(val: number) => [`${val.toFixed(3)} log-odds`, "Contribution"]}
                            contentStyle={{
                              borderRadius: 10,
                              border: "1px solid rgba(15,23,42,0.08)",
                              boxShadow: "0 4px 16px rgba(15,23,42,0.06)",
                              fontSize: 12,
                            }}
                          />
                          <ReferenceLine x={0} stroke="#CBD5E1" />
                          <Bar dataKey="contribution_log_odds" radius={[4, 4, 4, 4]} barSize={16} animationDuration={260} animationEasing="ease-out">
                            {scoreResult.drivers.map((entry, idx) => (
                              <Cell
                                key={idx}
                                fill={entry.direction === "RISK_UP" ? "#BE123C" : "#047857"}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Calibration Curve & PSI Drift Charts (Tufte Minimal) */}
      <section className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <div className="card-surface p-6">
          <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            PD calibration curve
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            Predicted default probability versus observed test-set default rate across deciles.
          </p>
          <div className="mt-4 h-[256px] min-h-[256px] w-full">
            {mounted && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={summary.calibration_curve} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                  <CartesianGrid stroke="#EEF0F4" vertical={false} />
                  <XAxis dataKey="predicted_pct" unit="%" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={{ stroke: "#E2E8F0" }} tickLine={false} />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    formatter={(val: number, name: string) => [`${val.toFixed(2)}%`, name]}
                    contentStyle={{
                      borderRadius: 10,
                      border: "1px solid rgba(15,23,42,0.08)",
                      boxShadow: "0 4px 16px rgba(15,23,42,0.06)",
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
                  <Line type="monotone" dataKey="predicted_pct" name="Ideal calibrated" stroke="#CBD5E1" strokeDasharray="4 4" dot={false} strokeWidth={1.6} animationDuration={280} animationEasing="ease-out" />
                  <Line type="monotone" dataKey="observed_pct" name="Observed default %" stroke="#0F172A" strokeWidth={2.2} dot={{ r: 3.2, fill: "#0F172A" }} animationDuration={280} animationEasing="ease-out" />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="card-surface p-6">
          <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            Population stability index (PSI) drift
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            Score distribution shift between Baseline (n={summary.portfolio.baseline_count}) and Recent cohort (n={summary.portfolio.recent_count}).
          </p>
          <div className="mt-4 h-[256px] min-h-[256px] w-full">
            {mounted && (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={psi.buckets} margin={{ top: 8, right: 12, left: -12, bottom: 4 }} barGap={4}>
                  <CartesianGrid stroke="#EEF0F4" vertical={false} />
                  <XAxis dataKey="bucket" tick={{ fontSize: 10.5, fill: "#64748B" }} axisLine={{ stroke: "#E2E8F0" }} tickLine={false} />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    formatter={(val: number, name: string) => [`${val.toFixed(2)}%`, name]}
                    contentStyle={{
                      borderRadius: 10,
                      border: "1px solid rgba(15,23,42,0.08)",
                      boxShadow: "0 4px 16px rgba(15,23,42,0.06)",
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
                  <Bar dataKey="baseline_pct" name="Baseline share %" fill="#CBD5E1" radius={[4, 4, 0, 0]} animationDuration={280} animationEasing="ease-out" />
                  <Bar dataKey="recent_pct" name="Recent share %" fill="#2563EB" radius={[4, 4, 0, 0]} animationDuration={280} animationEasing="ease-out" />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Risk Grade Expected Loss Table */}
      <section className="card-surface overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-6 py-4">
          <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            Basel risk-grade exposure breakdown
          </h2>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[660px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-well)]/60 text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="px-6 py-3">Grade</th>
                <th className="px-3 py-3 text-right">Borrowers</th>
                <th className="px-3 py-3 text-right">Share</th>
                <th className="px-3 py-3 text-right">Avg PD</th>
                <th className="px-3 py-3 text-right">Observed default</th>
                <th className="px-3 py-3 text-right">Total EAD</th>
                <th className="px-6 py-3 text-right">Expected loss</th>
              </tr>
            </thead>
            <tbody key={currency} className="value-swap divide-y divide-[var(--border-subtle)] tabular-nums">
              {summary.grades.map((g) => (
                <tr key={g.grade} className="interactive-row hover:bg-[var(--bg-well)]/50">
                  <td className="px-6 py-3 font-medium text-[var(--text-primary)]">Grade {g.grade}</td>
                  <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{g.count.toLocaleString()}</td>
                  <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{g.share_pct.toFixed(1)}%</td>
                  <td className="px-3 py-3 text-right text-[var(--text-primary)]">{g.avg_pd_pct.toFixed(2)}%</td>
                  <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{g.observed_default_pct.toFixed(2)}%</td>
                  <td className="px-3 py-3 text-right text-[var(--text-primary)]">
                    {formatMoneyFromUsd(g.total_ead_usd, currency, fxRate, true)}
                  </td>
                  <td className="px-6 py-3 text-right font-medium text-[var(--text-primary)]">
                    {formatMoneyFromUsd(g.total_el_usd, currency, fxRate, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
