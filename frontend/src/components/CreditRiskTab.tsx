"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  ShieldX,
  SlidersHorizontal,
} from "lucide-react";
import {
  apiFetch,
  type CreditScoreResponse,
  type CreditSummaryResponse,
  type PolicySimResult,
} from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromUsd, humanizeLabel } from "@/lib/format";
import { HatchedProgressBar } from "@/components/MicroCharts";
import MetricHelp from "@/components/MetricHelp";
import { AnimatedNumber, KineticSlider } from "@/components/MotionPrimitives";

interface CreditRiskTabProps {
  currency: DisplayCurrency;
  fxRate: number;
  onRefreshAll?: () => Promise<void>;
  onNotify?: (tone: "success" | "error" | "info", message: string) => void;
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

function DriversSvg({ drivers }: { drivers: CreditScoreResponse["drivers"] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const maxAbs = Math.max(0.25, ...drivers.map((d) => Math.abs(d.contribution_log_odds)));
  const W = 460;
  const rowH = 28;
  const H = drivers.length * rowH + 24;
  const labelW = 104;
  const chartW = W - labelW - 56;
  const midX = labelW + chartW / 2;
  const active = hoverIdx !== null ? drivers[hoverIdx] : null;

  return (
    <div className="relative" onMouseLeave={() => setHoverIdx(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="Additive log-odds risk driver contributions">
        <line x1={midX} y1={4} x2={midX} y2={H - 18} stroke="#CBD5E1" strokeWidth="1" />
        <text x={labelW} y={H - 4} fontSize="10" fill="#64748B">Lower PD</text>
        <text x={midX} y={H - 4} textAnchor="middle" fontSize="10" fill="#64748B">0.00</text>
        <text x={labelW + chartW} y={H - 4} textAnchor="end" fontSize="10" fill="#64748B">Higher PD</text>
        {drivers.map((d, idx) => {
          const y = idx * rowH + 8;
          const val = d.contribution_log_odds;
          const barW = Math.max(3, (Math.abs(val) / maxAbs) * (chartW / 2));
          const x = val >= 0 ? midX : midX - barW;
          const fill = val >= 0 ? "#BE123C" : "#047857";
          const dimmed = hoverIdx !== null && hoverIdx !== idx;
          return (
            <g
              key={d.feature}
              onMouseEnter={() => setHoverIdx(idx)}
              style={{ cursor: "pointer", opacity: dimmed ? 0.36 : 1, transition: "opacity 130ms ease" }}
            >
              <rect x={0} y={y - 2} width={W} height={rowH} fill="transparent" />
              <text x={labelW - 8} y={y + 13} textAnchor="end" fontSize="11" fill="#334155">
                {DRIVER_SHORT_LABELS[d.feature] ?? d.label}
              </text>
              <rect
                className="chart-bar-x"
                x={x}
                y={y + 2}
                width={barW}
                height={15}
                rx={3.5}
                fill={fill}
                opacity={0.92}
              />
              <text
                x={val >= 0 ? midX + barW + 5 : midX - barW - 5}
                y={y + 13}
                textAnchor={val >= 0 ? "start" : "end"}
                fontSize="10"
                fill="#64748B"
                className="tabular-nums"
              >
                {val >= 0 ? "+" : ""}{val.toFixed(2)}
              </text>
            </g>
          );
        })}
      </svg>
      {active && hoverIdx !== null && (
        <div
          className="chart-tooltip-glide pointer-events-none absolute right-2 top-0 z-10 rounded-[8px] border border-[var(--border-subtle)] bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-xs tabular-nums"
          style={{ transform: `translate3d(0, ${Math.max(0, hoverIdx * 24 - 4)}px, 0)` }}
        >
          <div className="font-medium text-[var(--text-primary)]">{active.label}</div>
          <div className={active.contribution_log_odds >= 0 ? "text-[var(--status-danger)]" : "text-[var(--status-ok)]"}>
            {active.contribution_log_odds >= 0 ? "+" : ""}{active.contribution_log_odds.toFixed(3)} log-odds ({active.contribution_bps} bps)
          </div>
        </div>
      )}
    </div>
  );
}

function CalibrationSvg({ data }: { data: CreditSummaryResponse["calibration_curve"] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 460;
  const H = 220;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 34;
  const maxVal = Math.max(55, ...data.flatMap((d) => [d.predicted_pct, d.observed_pct]));
  const x = (v: number) => padL + (v / maxVal) * (W - padL - padR);
  const y = (v: number) => H - padB - (v / maxVal) * (H - padT - padB);
  const lineD = data
    .map((d, i) => `${i === 0 ? "M" : "L"}${x(d.predicted_pct).toFixed(1)},${y(d.observed_pct).toFixed(1)}`)
    .join(" ");
  const active = hoverIdx !== null ? data[hoverIdx] : null;

  return (
    <div className="relative" onMouseLeave={() => setHoverIdx(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="PD calibration curve against ideal diagonal">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const v = t * maxVal;
          const yy = y(v);
          return (
            <g key={t}>
              <line x1={padL} y1={yy} x2={W - padR} y2={yy} stroke="#E2E8F0" strokeDasharray="3 3" />
              <text x={padL - 6} y={yy + 3.5} textAnchor="end" fontSize="10" fill="#64748B" className="tabular-nums">
                {v.toFixed(0)}%
              </text>
            </g>
          );
        })}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const v = t * maxVal;
          return (
            <text key={t} x={x(v)} y={H - 12} textAnchor="middle" fontSize="10" fill="#64748B" className="tabular-nums">
              {v.toFixed(0)}%
            </text>
          );
        })}
        <line x1={x(0)} y1={y(0)} x2={x(maxVal)} y2={y(maxVal)} stroke="#94A3B8" strokeWidth="1.25" strokeDasharray="4 4" />
        <path className="chart-line-draw" d={lineD} fill="none" stroke="#0F172A" strokeWidth="2.2" strokeLinejoin="round" />
        {active && (
          <line
            x1={x(active.predicted_pct)}
            x2={x(active.predicted_pct)}
            y1={padT}
            y2={H - padB}
            stroke="#2563EB"
            strokeOpacity="0.28"
            strokeDasharray="3 3"
          />
        )}
        {data.map((d, i) => {
          const isH = hoverIdx === i;
          return (
            <g key={i} onMouseEnter={() => setHoverIdx(i)} style={{ cursor: "pointer" }}>
              <circle cx={x(d.predicted_pct)} cy={y(d.observed_pct)} r={12} fill="transparent" />
              <circle
                className="chart-dot-pop"
                style={{ ["--i" as string]: i }}
                cx={x(d.predicted_pct)}
                cy={y(d.observed_pct)}
                r={isH ? 5.6 : 3.8}
                fill={isH ? "#2563EB" : "#0F172A"}
                stroke="#FFFFFF"
                strokeWidth="1.5"
              />
            </g>
          );
        })}
      </svg>
      {active && hoverIdx !== null && (
        <div
          className="chart-tooltip-glide pointer-events-none absolute left-2 top-2 z-10 min-w-[156px] rounded-[9px] border border-[var(--border-subtle)] bg-white/95 px-3 py-2 text-[11px] shadow-md backdrop-blur-xs tabular-nums"
          style={{
            transform: `translate3d(${Math.min(220, Math.max(0, (active.predicted_pct / maxVal) * 240))}px, 0, 0)`,
          }}
        >
          <div className="font-medium text-[var(--text-primary)]">Decile {hoverIdx + 1} (n={active.count})</div>
          <div className="mt-1 flex justify-between gap-3 text-[var(--text-secondary)]">
            <span>Predicted</span>
            <span className="font-medium text-[var(--text-primary)]">{active.predicted_pct.toFixed(2)}%</span>
          </div>
          <div className="flex justify-between gap-3 text-[var(--text-secondary)]">
            <span>Observed</span>
            <span className="font-medium text-[var(--accent-cobalt)]">{active.observed_pct.toFixed(2)}%</span>
          </div>
        </div>
      )}
    </div>
  );
}

function PsiDriftSvg({ buckets }: { buckets: CreditSummaryResponse["psi"]["buckets"] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 460;
  const H = 220;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 34;
  const maxPct = Math.max(18, ...buckets.flatMap((b) => [b.baseline_pct, b.recent_pct]));
  const slotW = (W - padL - padR) / Math.max(1, buckets.length);
  const barW = Math.max(4, slotW * 0.34);
  const active = hoverIdx !== null ? buckets[hoverIdx] : null;

  return (
    <div className="relative" onMouseLeave={() => setHoverIdx(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="Population stability index distribution shift">
        {[0, 0.33, 0.66, 1].map((t) => {
          const v = t * maxPct;
          const yy = H - padB - t * (H - padT - padB);
          return (
            <g key={t}>
              <line x1={padL} y1={yy} x2={W - padR} y2={yy} stroke="#E2E8F0" strokeDasharray="3 3" />
              <text x={padL - 5} y={yy + 3.5} textAnchor="end" fontSize="10" fill="#64748B" className="tabular-nums">
                {v.toFixed(0)}%
              </text>
            </g>
          );
        })}
        {buckets.map((b, i) => {
          const cx = padL + i * slotW + slotW / 2;
          const hBase = (b.baseline_pct / maxPct) * (H - padT - padB);
          const hRec = (b.recent_pct / maxPct) * (H - padT - padB);
          const dimmed = hoverIdx !== null && hoverIdx !== i;
          return (
            <g
              key={b.bucket}
              onMouseEnter={() => setHoverIdx(i)}
              style={{ cursor: "pointer", opacity: dimmed ? 0.38 : 1, transition: "opacity 130ms ease" }}
            >
              <rect x={cx - slotW / 2} y={padT} width={slotW} height={H - padT - padB} fill="transparent" />
              <rect
                className="chart-bar-y"
                style={{ ["--i" as string]: i }}
                x={cx - barW - 1}
                y={H - padB - hBase}
                width={barW}
                height={hBase}
                rx={2.5}
                fill="#CBD5E1"
              />
              <rect
                className="chart-bar-y"
                style={{ ["--i" as string]: i + 1 }}
                x={cx + 1}
                y={H - padB - hRec}
                width={barW}
                height={hRec}
                rx={2.5}
                fill="#2563EB"
              />
              {i % 2 === 0 && (
                <text x={cx} y={H - 12} textAnchor="middle" fontSize="9" fill="#64748B">
                  {b.bucket.split("–")[0]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {active && hoverIdx !== null && (
        <div
          className="chart-tooltip-glide pointer-events-none absolute left-2 top-2 z-10 min-w-[154px] rounded-[9px] border border-[var(--border-subtle)] bg-white/95 px-3 py-2 text-[11px] shadow-md backdrop-blur-xs tabular-nums"
          style={{
            transform: `translate3d(${Math.min(220, Math.max(0, (hoverIdx / Math.max(buckets.length - 1, 1)) * 220))}px, 0, 0)`,
          }}
        >
          <div className="font-medium text-[var(--text-primary)]">PD bucket {active.bucket}</div>
          <div className="mt-1 flex justify-between gap-3 text-[var(--text-secondary)]">
            <span>Baseline</span>
            <span>{active.baseline_pct.toFixed(1)}%</span>
          </div>
          <div className="flex justify-between gap-3 text-[var(--accent-cobalt)]">
            <span>Recent</span>
            <span className="font-medium">{active.recent_pct.toFixed(1)}%</span>
          </div>
          <div className="mt-0.5 flex justify-between gap-3 border-t border-[var(--border-subtle)] pt-0.5 text-[var(--text-muted)]">
            <span>PSI contrib</span>
            <span>+{active.psi_contribution}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CreditRiskTab({ currency, fxRate, onRefreshAll, onNotify }: CreditRiskTabProps) {
  const [summary, setSummary] = useState<CreditSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Live debounced underwriting scorer & origination
  const [segment, setSegment] = useState<"SME_MERCHANT" | "BNPL_CONSUMER" | "CORPORATE_CARD">("SME_MERCHANT");
  const [income, setIncome] = useState<number>(92000);
  const [loanAmt, setLoanAmt] = useState<number>(24000);
  const [dti, setDti] = useState<number>(0.36);
  const [util, setUtil] = useState<number>(0.52);
  const [historyMo, setHistoryMo] = useState<number>(54);
  const [delinq, setDelinq] = useState<number>(1);
  const [cbBps, setCbBps] = useState<number>(45);
  const [scoring, setScoring] = useState(false);
  const [originating, setOriginating] = useState(false);
  const [destWallet, setDestWallet] = useState("ACC-WALLET-01");
  const [scoreResult, setScoreResult] = useState<CreditScoreResponse | null>(null);

  // Policy Cutoff & Macro Stress Simulator
  const [cutoffPct, setCutoffPct] = useState(24);
  const [macroMult, setMacroMult] = useState(1.0);
  const [lgdShift, setLgdShift] = useState(0);
  const [policySim, setPolicySim] = useState<PolicySimResult | null>(null);

  // Searchable Top Borrowers
  const [bQuery, setBQuery] = useState("");
  const [bGrade, setBGrade] = useState("ALL");
  const [borrowers, setBorrowers] = useState<CreditSummaryResponse["top_borrowers"]>([]);

  const scoreAbortRef = useRef<AbortController | null>(null);
  const policyAbortRef = useRef<AbortController | null>(null);

  const runScore = useCallback(async () => {
    scoreAbortRef.current?.abort();
    const ctrl = new AbortController();
    scoreAbortRef.current = ctrl;
    setScoring(true);
    try {
      const res = await apiFetch<CreditScoreResponse>("/api/credit/score", {
        method: "POST",
        signal: ctrl.signal,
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
      // keep prior
    } finally {
      if (scoreAbortRef.current === ctrl) setScoring(false);
    }
  }, [segment, income, loanAmt, dti, util, historyMo, delinq, cbBps]);

  const loadSummary = useCallback(async () => {
    setError(null);
    try {
      const data = await apiFetch<CreditSummaryResponse>("/api/credit/summary");
      setSummary(data);
      setBorrowers(data.top_borrowers);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load Basel credit risk summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  // Debounced live slider scoring
  useEffect(() => {
    const t = window.setTimeout(() => void runScore(), 75);
    return () => window.clearTimeout(t);
  }, [runScore]);

  // Debounced macro policy simulation
  useEffect(() => {
    const t = window.setTimeout(async () => {
      policyAbortRef.current?.abort();
      const ctrl = new AbortController();
      policyAbortRef.current = ctrl;
      try {
        const res = await apiFetch<PolicySimResult>("/api/credit/policy-simulate", {
          method: "POST",
          signal: ctrl.signal,
          body: JSON.stringify({
            pd_cutoff_pct: cutoffPct,
            macro_pd_multiplier: macroMult,
            macro_lgd_add_pct: lgdShift,
          }),
        });
        setPolicySim(res);
      } catch {
        // ignore
      }
    }, 65);
    return () => window.clearTimeout(t);
  }, [cutoffPct, macroMult, lgdShift]);

  // Borrower search
  useEffect(() => {
    if (!summary) return;
    const t = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ borrowers: CreditSummaryResponse["top_borrowers"] }>(
          `/api/credit/borrowers?q=${encodeURIComponent(bQuery)}&grade=${encodeURIComponent(bGrade)}&limit=15`
        );
        setBorrowers(res.borrowers);
      } catch {
        // ignore
      }
    }, 160);
    return () => window.clearTimeout(t);
  }, [bQuery, bGrade, summary]);

  const handleOriginate = async () => {
    setOriginating(true);
    try {
      const res = await apiFetch<{ status: string; borrower_code?: string; approval_id?: string; message?: string }>(
        "/api/credit/originate",
        {
          method: "POST",
          body: JSON.stringify({
            segment,
            country: "ID",
            destination_account_id: destWallet,
            annual_income_usd: income,
            loan_amount_usd: loanAmt,
            dti_ratio: dti,
            credit_utilization: util,
            credit_history_months: historyMo,
            delinquencies_24m: delinq,
            chargeback_rate_bps: cbBps,
          }),
        }
      );
      if (res.status === "DISBURSED") {
        onNotify?.("success", `Disbursed loan ${res.borrower_code} into ${destWallet} via balanced treasury posting.`);
      } else if (res.status === "PENDING_APPROVAL") {
        onNotify?.("info", `Queued ${res.approval_id} in Approvals & holds for Checker review.`);
      } else {
        onNotify?.("error", res.message || "Facility declined by underwriting policy.");
      }
      await Promise.all([loadSummary(), onRefreshAll?.()]);
    } catch (e) {
      onNotify?.("error", e instanceof Error ? e.message : "Origination failed.");
    } finally {
      setOriginating(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="skeleton h-[156px] lg:col-span-5" />
          <div className="skeleton h-[156px] lg:col-span-7" />
        </div>
        <div className="skeleton h-[360px]" />
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <div className="skeleton h-[260px]" />
          <div className="skeleton h-[260px]" />
        </div>
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="text-[15px] font-medium">Credit engine unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button type="button" onClick={loadSummary} className="btn-secondary inline-flex h-9 items-center gap-2 px-4 text-[12.5px] font-medium">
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
    <div className="space-y-4">
      {/* Governance Header Bento */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="card-surface flex flex-col justify-between p-6 lg:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-muted)]">
                Calibrated scorecard ROC-AUC
                <MetricHelp
                  title="ROC-AUC & KS Statistic"
                  body="ROC-AUC measures how well the scorecard ranks defaulters above non-defaulters (0.50 random, 1.00 perfect). KS is the peak separation between cumulative good and bad distributions."
                  align="left"
                />
              </span>
              <div className="mt-1.5 flex items-baseline gap-3">
                <span className="text-[36px] font-light leading-none tracking-[-0.035em] text-[var(--text-primary)] tabular-nums">
                  {sc.roc_auc.toFixed(4)}
                </span>
                <span className="text-[12px] text-[var(--text-muted)] tabular-nums">vs HGB {hgb.roc_auc.toFixed(4)}</span>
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
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
              <span>Zero-sklearn pure-JSON inference</span>
              <span>Platt 5-fold calibrated</span>
            </div>
          </div>
        </div>

        <div className="card-surface flex flex-col justify-between lg:col-span-7">
          <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="p-5">
              <div className="text-[12px] font-medium text-[var(--text-muted)]">PR-AUC (imbalanced)</div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] tabular-nums">{sc.pr_auc.toFixed(4)}</div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">Challenger {hgb.pr_auc.toFixed(4)}</div>
            </div>
            <div className="p-5">
              <div className="text-[12px] font-medium text-[var(--text-muted)]">Brier calibration</div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] tabular-nums">{sc.brier_score.toFixed(4)}</div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">Lower indicates tighter fit</div>
            </div>
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--text-muted)]">
                  PSI drift
                  <MetricHelp
                    title="Population Stability Index (PSI)"
                    body="Measures distribution shift between training baseline and recent borrowers. Under 0.10 is stable, 0.10–0.25 warrants monitoring, and above 0.25 flags material drift."
                    align="right"
                  />
                </span>
                <span className={`status-tag ${psi.status === "STABLE" ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]" : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"}`}>
                  {humanizeLabel(psi.status)}
                </span>
              </div>
              <div className="mt-1.5 text-[24px] font-normal tracking-[-0.025em] tabular-nums">{psi.value.toFixed(4)}</div>
              <div className="mt-1 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                PD {psi.baseline_mean_pd_pct.toFixed(1)}% → {psi.recent_mean_pd_pct.toFixed(1)}%
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-[12px] text-[var(--text-muted)] tabular-nums">
            <span>{summary.portfolio.total_borrowers.toLocaleString()} scored loans</span>
            <span>Default rate {summary.portfolio.observed_default_rate_pct.toFixed(1)}%</span>
            <span className="font-medium text-[var(--text-primary)]">
              EL {formatMoneyFromUsd(summary.portfolio.total_expected_loss_usd, currency, fxRate, true)} ({summary.portfolio.expected_loss_rate_bps.toFixed(0)} bps)
            </span>
          </div>
        </div>
      </section>

      {/* Interactive Live Underwriting Scorer + Loan Origination */}
      <section className="card-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-[15px] font-medium text-[var(--text-primary)]">
              <Calculator className="h-4 w-4 text-[var(--accent-cobalt)]" strokeWidth={1.75} />
              Live underwriting scorer &amp; loan origination
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Sliders re-score instantaneously; Approve disbursements post straight to the double-entry ledger, Manual Review queues Maker-Checker.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={destWallet}
              onChange={(e) => setDestWallet(e.target.value)}
              aria-label="Target disbursement wallet"
              className="h-9 rounded-[8px] border border-[var(--border-subtle)] bg-white px-2.5 font-mono text-[11.5px]"
            >
              <option value="ACC-WALLET-01">ACC-WALLET-01</option>
              <option value="ACC-WALLET-02">ACC-WALLET-02</option>
              <option value="ACC-WALLET-04">ACC-WALLET-04</option>
            </select>
            <button
              type="button"
              disabled={originating || !scoreResult}
              onClick={() => void handleOriginate()}
              className="btn-primary inline-flex h-9 items-center gap-1.5 px-3.5 text-[12.5px] font-medium"
            >
              {originating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Originate facility
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="space-y-3 xl:col-span-5">
            <select
              value={segment}
              onChange={(e) => setSegment(e.target.value as typeof segment)}
              className="h-9 w-full rounded-[8px] border border-[var(--border-subtle)] bg-white px-3 text-[12.5px]"
            >
              <option value="SME_MERCHANT">SME Merchant (Secured, 35% LGD)</option>
              <option value="CORPORATE_CARD">Corporate Card (45% LGD)</option>
              <option value="BNPL_CONSUMER">BNPL Consumer (Unsecured, 65% LGD)</option>
            </select>
            <div className="grid grid-cols-2 gap-3 text-[12px]">
              {[
                { label: "Annual income", val: `$${(income / 1000).toFixed(0)}K`, min: 12000, max: 350000, step: 2000, raw: income, set: setIncome },
                { label: "Facility amount", val: `$${(loanAmt / 1000).toFixed(0)}K`, min: 1000, max: 150000, step: 1000, raw: loanAmt, set: setLoanAmt },
                { label: "Debt-to-income", val: `${(dti * 100).toFixed(0)}%`, min: 0.05, max: 0.85, step: 0.01, raw: dti, set: setDti },
                { label: "Utilization", val: `${(util * 100).toFixed(0)}%`, min: 0.02, max: 0.99, step: 0.01, raw: util, set: setUtil },
                { label: "Credit history", val: `${historyMo} mo`, min: 3, max: 180, step: 3, raw: historyMo, set: setHistoryMo },
                { label: "Delinquencies (24m)", val: String(delinq), min: 0, max: 6, step: 1, raw: delinq, set: setDelinq },
              ].map((s) => (
                <label key={s.label} className="block space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">{s.label}</span>
                    <span className="font-medium text-[var(--text-primary)] tabular-nums">{s.val}</span>
                  </div>
                  <KineticSlider min={s.min} max={s.max} step={s.step} value={s.raw} onChange={s.set} ariaLabel={s.label} />
                </label>
              ))}
              <label className="col-span-2 block space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Chargeback rate</span>
                  <span className="font-medium text-[var(--text-primary)] tabular-nums">{cbBps} bps</span>
                </div>
                <KineticSlider min={0} max={250} step={5} value={cbBps} onChange={setCbBps} ariaLabel="Chargeback rate" />
              </label>
            </div>
          </div>

          <div className="space-y-4 xl:col-span-7">
            {scoreResult && (
              <>
                <div className="inner-well grid grid-cols-2 divide-x divide-y divide-[var(--border-subtle)] sm:grid-cols-4 sm:divide-y-0">
                  <div className="p-3.5">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span>Calibrated PD</span>
                      {scoring && <Loader2 className="h-3 w-3 animate-spin" />}
                    </div>
                    <div className="mt-1 text-[22px] font-normal tabular-nums">
                      <AnimatedNumber value={scoreResult.pd_pct} format={(n) => `${n.toFixed(2)}%`} durationMs={200} />
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      HGB <AnimatedNumber value={scoreResult.challenger_pd_pct} format={(n) => `${n.toFixed(2)}%`} durationMs={200} />
                    </div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-[11px] text-[var(--text-muted)]">LGD / EAD</div>
                    <div className="mt-1 text-[22px] font-normal tabular-nums">
                      <AnimatedNumber value={scoreResult.lgd_pct} format={(n) => `${n.toFixed(0)}%`} durationMs={200} />
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      <AnimatedNumber value={scoreResult.ead_usd} format={(n) => formatMoneyFromUsd(n, currency, fxRate, true)} durationMs={200} />
                    </div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-[11px] text-[var(--text-muted)]">Expected loss</div>
                    <div className="mt-1 text-[22px] font-normal tabular-nums">
                      <AnimatedNumber value={scoreResult.expected_loss_usd} format={(n) => formatMoneyFromUsd(n, currency, fxRate)} durationMs={200} />
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">PD × LGD × EAD</div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-[11px] text-[var(--text-muted)]">Decision</div>
                    <div className="mt-1 text-[22px] font-normal">{scoreResult.risk_grade}</div>
                    <span
                      className={`mt-0.5 status-tag ${
                        scoreResult.decision === "APPROVE"
                          ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                          : scoreResult.decision === "DECLINE"
                          ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      }`}
                    >
                      {scoreResult.decision === "APPROVE" ? <CheckCircle2 className="h-3 w-3" /> : scoreResult.decision === "DECLINE" ? <ShieldX className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                      {humanizeLabel(scoreResult.decision)}
                    </span>
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-[12px] font-medium text-[var(--text-secondary)]">Additive log-odds risk drivers</div>
                  <DriversSvg drivers={scoreResult.drivers} />
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Zero-Recharts Custom SVG Calibration & PSI Drift */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="card-surface p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-medium text-[var(--text-primary)]">PD calibration curve</h3>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">Observed default rate vs predicted deciles (dashed = ideal).</p>
            </div>
            <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--text-muted)]">Custom SVG</span>
          </div>
          <div className="mt-3">
            <CalibrationSvg data={summary.calibration_curve} />
          </div>
        </section>

        <section className="card-surface p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-medium text-[var(--text-primary)]">Population stability index (PSI) drift</h3>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">Baseline (gray) vs recent cohort (blue) score distribution.</p>
            </div>
            <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--text-muted)]">Custom SVG</span>
          </div>
          <div className="mt-3">
            <PsiDriftSvg buckets={psi.buckets} />
          </div>
        </section>
      </div>

      {/* Policy Cutoff & Macro Stress Simulator */}
      <section className="card-surface p-6">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent-cobalt)]" />
          <h3 className="text-[14.5px] font-medium text-[var(--text-primary)]">Policy cutoff &amp; macro stress simulator</h3>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-3.5 text-[12px] lg:col-span-5">
            <label className="block space-y-1.5">
              <div className="flex justify-between"><span>Auto-approve PD cutoff</span><span className="font-medium tabular-nums">{cutoffPct}%</span></div>
              <KineticSlider min={4} max={60} step={2} value={cutoffPct} onChange={setCutoffPct} fillColor="#0F172A" ariaLabel="Auto-approve PD cutoff" />
            </label>
            <label className="block space-y-1.5">
              <div className="flex justify-between"><span>Macro PD stress multiplier</span><span className="font-medium tabular-nums">{macroMult.toFixed(2)}x</span></div>
              <KineticSlider min={0.8} max={2.5} step={0.05} value={macroMult} onChange={setMacroMult} fillColor="#BE123C" ariaLabel="Macro PD stress multiplier" />
            </label>
            <label className="block space-y-1.5">
              <div className="flex justify-between"><span>Collateral LGD shock</span><span className="font-medium tabular-nums">+{lgdShift} pp</span></div>
              <KineticSlider min={0} max={25} step={1} value={lgdShift} onChange={setLgdShift} fillColor="#B45309" ariaLabel="Collateral LGD shock" />
            </label>
          </div>

          {policySim && (
            <div className="inner-well grid grid-cols-2 divide-x divide-y divide-[var(--border-subtle)] sm:grid-cols-4 sm:divide-y-0 lg:col-span-7">
              <div className="p-4">
                <div className="text-[11px] text-[var(--text-muted)]">Approval rate</div>
                <div className="mt-1 text-[22px] font-normal tabular-nums">
                  <AnimatedNumber value={policySim.approval_rate_pct} format={(n) => `${n.toFixed(1)}%`} durationMs={200} />
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">{policySim.approved_borrowers.toLocaleString()} loans</div>
              </div>
              <div className="p-4">
                <div className="text-[11px] text-[var(--text-muted)]">Approved EAD</div>
                <div className="mt-1 text-[22px] font-normal tabular-nums">
                  <AnimatedNumber value={policySim.approved_ead_usd} format={(n) => formatMoneyFromUsd(n, currency, fxRate, true)} durationMs={200} />
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">of {formatMoneyFromUsd(policySim.total_ead_usd, currency, fxRate, true)}</div>
              </div>
              <div className="p-4">
                <div className="text-[11px] text-[var(--text-muted)]">EL reduction</div>
                <div className="mt-1 text-[22px] font-normal text-[var(--status-ok)] tabular-nums">
                  <AnimatedNumber value={policySim.el_reduction_pct} format={(n) => `${n.toFixed(1)}%`} durationMs={200} />
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">{policySim.approved_el_rate_bps.toFixed(0)} bps book</div>
              </div>
              <div className="p-4">
                <div className="text-[11px] text-[var(--text-muted)]">Defaults blocked</div>
                <div className="mt-1 text-[22px] font-normal tabular-nums">
                  <AnimatedNumber value={policySim.defaults_captured_pct} format={(n) => `${n.toFixed(1)}%`} durationMs={200} />
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">Stressed EL {formatMoneyFromUsd(policySim.stressed_portfolio_el_usd, currency, fxRate, true)}</div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Searchable Top Borrowers Table */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-6 py-4">
          <h3 className="text-[14.5px] font-medium text-[var(--text-primary)]">Top borrowers by expected loss</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                value={bQuery}
                onChange={(e) => setBQuery(e.target.value)}
                placeholder="Search code or segment..."
                className="h-8 w-[190px] rounded-[7px] border border-[var(--border-subtle)] bg-white pl-8 pr-2.5 text-[12px]"
              />
            </div>
            <select
              value={bGrade}
              onChange={(e) => setBGrade(e.target.value)}
              className="h-8 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2 text-[12px]"
            >
              <option value="ALL">All grades</option>
              {["A", "B", "C", "D", "E", "F"].map((g) => <option key={g} value={g}>Grade {g}</option>)}
            </select>
          </div>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="px-6 py-2.5">Borrower</th>
                <th className="px-3 py-2.5">Segment</th>
                <th className="px-3 py-2.5">Grade</th>
                <th className="px-3 py-2.5 text-right">PD</th>
                <th className="px-3 py-2.5 text-right">EAD</th>
                <th className="px-6 py-2.5 text-right">Expected loss</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
              {borrowers.slice(0, 12).map((b) => (
                <tr key={b.id} className="hover:bg-[var(--bg-well)]/60">
                  <td className="px-6 py-2.5 font-mono text-[12px] font-medium text-[var(--text-primary)]">{b.borrower_code}</td>
                  <td className="px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">{humanizeLabel(b.segment)} ({b.country})</td>
                  <td className="px-3 py-2.5"><span className="status-tag bg-[var(--bg-well)] text-[var(--text-primary)]">{b.risk_grade}</span></td>
                  <td className="px-3 py-2.5 text-right">{b.pd_pct.toFixed(1)}%</td>
                  <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">{formatMoneyFromUsd(b.ead_usd, currency, fxRate)}</td>
                  <td className="px-6 py-2.5 text-right font-medium text-[var(--status-danger)]">{formatMoneyFromUsd(b.expected_loss_usd, currency, fxRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
