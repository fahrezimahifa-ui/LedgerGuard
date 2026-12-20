"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Calculator, Loader2, RefreshCw } from "lucide-react";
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

  // Interactive Underwriting Scorer state (realistic borderline Grade C/D SME profile)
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
      // handled gracefully by keeping prior result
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
      <div className="space-y-5" aria-busy="true">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton h-24" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="skeleton h-80" />
          <div className="skeleton h-80" />
        </div>
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="font-display text-[15px] font-semibold">Credit engine unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button type="button" onClick={loadSummary} className="btn-secondary inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium">
          <RefreshCw className="h-4 w-4" />
          Retry
        </button>
      </div>
    );
  }

  const sc = summary.models.scorecard_calibrated;
  const hgb = summary.models.challenger_hgb;
  const psi = summary.psi;

  return (
    <div className="space-y-5">
      {/* Model Governance Strip */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">ROC-AUC (test)</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--text-primary)]">
            {sc.roc_auc.toFixed(4)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Challenger HGB: {hgb.roc_auc.toFixed(4)}</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">PR-AUC (imbalanced)</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--text-primary)]">
            {sc.pr_auc.toFixed(4)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Challenger HGB: {hgb.pr_auc.toFixed(4)}</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">KS-Statistic</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--accent-solid)]">
            {(sc.ks_stat * 100).toFixed(1)}%
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Max TPR–FPR separation</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Brier calibration</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--text-primary)]">
            {sc.brier_score.toFixed(4)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Platt-calibrated probabilities</div>
        </div>

        <div className="card-surface col-span-2 p-4 lg:col-span-1">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">PSI population drift</div>
          <div
            className={`mt-1.5 font-mono text-[22px] font-semibold tabular-nums ${
              psi.status === "STABLE"
                ? "text-[var(--status-ok)]"
                : psi.status === "MONITOR"
                ? "text-[var(--status-warn)]"
                : "text-[var(--status-danger)]"
            }`}
          >
            {psi.value.toFixed(4)}
          </div>
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            {humanizeLabel(psi.status)} ({psi.baseline_mean_pd_pct}% → {psi.recent_mean_pd_pct}%)
          </div>
        </div>
      </section>

      {/* Interactive Live Borrower Underwriting Workbench */}
      <section className="card-surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              Interactive Basel Underwriting Scorer
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Adjust borrower attributes to compute live calibrated PD, segment LGD, EAD, Expected Loss (EL = PD × LGD × EAD), and exact scorecard drivers.
            </p>
          </div>
          <button
            type="button"
            disabled={scoring}
            onClick={runScore}
            className="btn-primary inline-flex min-h-[38px] items-center gap-2 px-4 py-2 text-[13px] font-semibold"
          >
            {scoring ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}
            {scoring ? "Scoring…" : "Score borrower"}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Controls */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:col-span-5">
            <div className="sm:col-span-2">
              <label htmlFor="cr-seg" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Credit segment (sets LGD collateral rule)
              </label>
              <select
                id="cr-seg"
                value={segment}
                onChange={(e) => setSegment(e.target.value as typeof segment)}
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px]"
              >
                <option value="SME_MERCHANT">SME Merchant (Secured · 35% LGD)</option>
                <option value="CORPORATE_CARD">Corporate Card (45% LGD)</option>
                <option value="BNPL_CONSUMER">BNPL Consumer (Unsecured · 65% LGD)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cr-inc" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Annual income (USD)</span>
                <span className="font-mono tabular-nums">${(income / 1000).toFixed(0)}K</span>
              </label>
              <input
                id="cr-inc"
                type="range"
                min={12000}
                max={300000}
                step={2000}
                value={income}
                onChange={(e) => setIncome(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div>
              <label htmlFor="cr-loan" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Facility amount</span>
                <span className="font-mono tabular-nums">${(loanAmt / 1000).toFixed(0)}K</span>
              </label>
              <input
                id="cr-loan"
                type="range"
                min={2000}
                max={180000}
                step={1000}
                value={loanAmt}
                onChange={(e) => setLoanAmt(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div>
              <label htmlFor="cr-dti" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Debt-to-income</span>
                <span className="font-mono tabular-nums">{(dti * 100).toFixed(0)}%</span>
              </label>
              <input
                id="cr-dti"
                type="range"
                min={0.05}
                max={0.85}
                step={0.01}
                value={dti}
                onChange={(e) => setDti(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div>
              <label htmlFor="cr-util" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Credit utilization</span>
                <span className="font-mono tabular-nums">{(util * 100).toFixed(0)}%</span>
              </label>
              <input
                id="cr-util"
                type="range"
                min={0.05}
                max={0.99}
                step={0.01}
                value={util}
                onChange={(e) => setUtil(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div>
              <label htmlFor="cr-hist" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Credit history</span>
                <span className="font-mono tabular-nums">{historyMo} mo</span>
              </label>
              <input
                id="cr-hist"
                type="range"
                min={6}
                max={180}
                step={2}
                value={historyMo}
                onChange={(e) => setHistoryMo(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div>
              <label htmlFor="cr-delinq" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Delinquencies (24m)</span>
                <span className="font-mono tabular-nums">{delinq}</span>
              </label>
              <input
                id="cr-delinq"
                type="range"
                min={0}
                max={6}
                step={1}
                value={delinq}
                onChange={(e) => setDelinq(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="cr-cb" className="mb-1 flex justify-between text-[12px] font-medium text-[var(--text-secondary)]">
                <span>Merchant chargeback rate</span>
                <span className="font-mono tabular-nums">{cbBps} bps</span>
              </label>
              <input
                id="cr-cb"
                type="range"
                min={0}
                max={260}
                step={5}
                value={cbBps}
                onChange={(e) => setCbBps(Number(e.target.value))}
                className="w-full accent-[var(--accent-solid)]"
              />
            </div>
          </div>

          {/* Live Output & Driver Attribution */}
          <div className="space-y-4 xl:col-span-7">
            {scoreResult && (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Calibrated PD</div>
                    <div className="mt-1 font-mono text-[20px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {scoreResult.pd_pct.toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">HGB: {scoreResult.challenger_pd_pct}%</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                    <div className="text-[11px] text-[var(--text-muted)]">LGD / EAD</div>
                    <div className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {scoreResult.lgd_pct.toFixed(0)}%
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {formatMoneyFromUsd(scoreResult.ead_usd, currency, fxRate, true)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Expected Loss</div>
                    <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatMoneyFromUsd(scoreResult.expected_loss_usd, currency, fxRate)}
                    </div>
                  </div>
                  <div className="flex flex-col justify-center rounded-lg bg-[var(--bg-canvas)] p-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Grade &amp; Decision</div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="font-mono text-[18px] font-bold text-[var(--text-primary)]">
                        {scoreResult.risk_grade}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          scoreResult.decision === "APPROVE"
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : scoreResult.decision === "DECLINE"
                            ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                      >
                        {humanizeLabel(scoreResult.decision)}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                    Additive log-odds risk drivers (scorecard attribution)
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
                          margin={{ top: 6, right: 18, left: 4, bottom: 6 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 11, fill: "#64748B" }} />
                          <YAxis
                            dataKey="shortLabel"
                            type="category"
                            width={104}
                            interval={0}
                            tick={{ fontSize: 11, fill: "#334155" }}
                          />
                          <Tooltip
                            formatter={(val: number) => [`${val.toFixed(3)} log-odds`, "Contribution"]}
                            contentStyle={{ borderRadius: 8, border: "1px solid #E2E8F0", fontSize: 12 }}
                          />
                          <ReferenceLine x={0} stroke="#475569" />
                          <Bar dataKey="contribution_log_odds" radius={[3, 3, 3, 3]}>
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

      {/* Calibration Curve & PSI Drift Charts */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <div className="card-surface p-5">
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            PD Calibration Curve (Decile Reliability)
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            Predicted default probability vs observed test-set default rate.
          </p>
          <div className="mt-4 h-[260px] min-h-[260px] w-full">
            {mounted && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={summary.calibration_curve} margin={{ top: 10, right: 20, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="predicted_pct"
                    unit="%"
                    tick={{ fontSize: 11, fill: "#64748B" }}
                  />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "#64748B" }} />
                  <Tooltip
                    formatter={(val: number, name: string) => [`${val.toFixed(2)}%`, name]}
                    contentStyle={{ borderRadius: 8, border: "1px solid #E2E8F0", fontSize: 12 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line
                    type="monotone"
                    dataKey="predicted_pct"
                    name="Ideal calibrated"
                    stroke="#94A3B8"
                    strokeDasharray="4 4"
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="observed_pct"
                    name="Observed default %"
                    stroke="#1D4ED8"
                    strokeWidth={2.4}
                    dot={{ r: 3.5, fill: "#1D4ED8" }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="card-surface p-5">
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Population Stability Index (PSI) Drift
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            Score distribution shift between Baseline (n={summary.portfolio.baseline_count}) and Recent cohort (n={summary.portfolio.recent_count}).
          </p>
          <div className="mt-4 h-[260px] min-h-[260px] w-full">
            {mounted && (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={psi.buckets} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="bucket" tick={{ fontSize: 10, fill: "#64748B" }} />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "#64748B" }} />
                  <Tooltip
                    formatter={(val: number, name: string) => [`${val.toFixed(2)}%`, name]}
                    contentStyle={{ borderRadius: 8, border: "1px solid #E2E8F0", fontSize: 12 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="baseline_pct" name="Baseline share %" fill="#94A3B8" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="recent_pct" name="Recent share %" fill="#1D4ED8" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Risk Grade Expected Loss Table */}
      <section className="card-surface overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Basel Risk-Grade Exposure Breakdown
          </h2>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold text-[var(--text-muted)]">
                <th className="px-5 py-2.5">Grade</th>
                <th className="px-3 py-2.5 text-right">Borrowers</th>
                <th className="px-3 py-2.5 text-right">Share</th>
                <th className="px-3 py-2.5 text-right">Avg PD</th>
                <th className="px-3 py-2.5 text-right">Observed default</th>
                <th className="px-3 py-2.5 text-right">Total EAD</th>
                <th className="px-5 py-2.5 text-right">Expected Loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums text-[12px]">
              {summary.grades.map((g) => (
                <tr key={g.grade} className="hover:bg-[var(--bg-canvas)]">
                  <td className="px-5 py-2.5 font-sans font-semibold text-[var(--text-primary)]">Grade {g.grade}</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">{g.count.toLocaleString()}</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">{g.share_pct.toFixed(1)}%</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-primary)]">{g.avg_pd_pct.toFixed(2)}%</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">{g.observed_default_pct.toFixed(2)}%</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-primary)]">
                    {formatMoneyFromUsd(g.total_ead_usd, currency, fxRate, true)}
                  </td>
                  <td className="px-5 py-2.5 text-right font-semibold text-[var(--text-primary)]">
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
