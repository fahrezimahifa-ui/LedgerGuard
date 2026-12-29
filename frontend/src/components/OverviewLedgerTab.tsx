"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FlaskConical,
  Landmark,
  Loader2,
  RefreshCw,
  Repeat2,
  Search,
  Send,
  ShieldCheck,
} from "lucide-react";
import {
  type AccountItem,
  apiFetch,
  type JournalEntryItem,
  type OverviewResponse,
  postTransferRaw,
  type TransferResult,
} from "@/lib/api";
import {
  type DisplayCurrency,
  formatMoneyFromCents,
  formatMoneyFromUsd,
  formatShortTime,
  humanizeLabel,
  randomIdemKey,
} from "@/lib/format";
import {
  DotMatrixSparkline,
  DottedHeroBarChart,
  HatchedProgressBar,
  MicroTickSparkline,
} from "@/components/MicroCharts";
import { AnimatedNumber } from "@/components/MotionPrimitives";
import SegmentedControl from "@/components/SegmentedControl";

const FILTER_OPTIONS = [
  { id: "ALL", label: "All" },
  { id: "TRANSFER", label: "Transfer" },
  { id: "SETTLEMENT", label: "Settlement" },
  { id: "FUNDING", label: "Funding" },
  { id: "FRAUD_SIM", label: "Fraud Sim" },
] as const;

interface OverviewLedgerTabProps {
  overview: OverviewResponse | null;
  currency: DisplayCurrency;
  onRefreshAll: () => Promise<void>;
  onJumpTab?: (tab: "accounts" | "approvals" | "fraud") => void;
  onOpenLab?: () => void;
  onNotify?: (tone: "success" | "error" | "info", message: string) => void;
  refreshTick?: number;
}

interface StressSummary {
  total: number;
  posted: number;
  replayed: number;
  blockedInsufficient: number;
  otherErrors: number;
  p50Ms: number;
  p95Ms: number;
  elapsedTotalMs: number;
  postDeltaCents: number;
  balanced: boolean;
}

const FILTER_TYPES = ["ALL", "TRANSFER", "SETTLEMENT", "FUNDING", "FRAUD_SIM"] as const;

export default function OverviewLedgerTab({
  overview,
  currency,
  onRefreshAll,
  onJumpTab,
  onOpenLab,
  onNotify,
  refreshTick = 0,
}: OverviewLedgerTabProps) {
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [entries, setEntries] = useState<JournalEntryItem[]>([]);
  const [recentAllEntries, setRecentAllEntries] = useState<JournalEntryItem[]>([]);
  const [entryFilter, setEntryFilter] = useState<(typeof FILTER_OPTIONS)[number]["id"]>("ALL");
  const [searchQ, setSearchQ] = useState("");
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Payment composer state
  const [sourceId, setSourceId] = useState<string>("ACC-WALLET-01");
  const [destId, setDestId] = useState<string>("ACC-MERCH-KINETIC");
  const [amountUsd, setAmountUsd] = useState<string>("1250.00");
  const [feePct, setFeePct] = useState<string>("0.8");
  const [description, setDescription] = useState<string>("Merchant payout batch");
  const [idemKey, setIdemKey] = useState<string>(() => randomIdemKey("pay"));
  const [lastPostedKey, setLastPostedKey] = useState<string | null>(null);
  const [posting, setPosting] = useState<boolean>(false);
  const [txReceipt, setTxReceipt] = useState<{ status: number; result: TransferResult & { hold_id?: string; approval_id?: string; reason?: string } } | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const qParam = searchQ.trim() ? `&q=${encodeURIComponent(searchQ.trim())}` : "";
      const [acctRes, entryRes, allRes] = await Promise.all([
        apiFetch<{ accounts: AccountItem[] }>("/api/accounts"),
        apiFetch<{ entries: JournalEntryItem[] }>(
          `/api/ledger/entries?limit=25&entry_type=${encodeURIComponent(entryFilter)}${qParam}`
        ),
        entryFilter === "ALL" && !searchQ.trim()
          ? Promise.resolve(null)
          : apiFetch<{ entries: JournalEntryItem[] }>("/api/ledger/entries?limit=20&entry_type=ALL"),
      ]);
      setAccounts(acctRes.accounts);
      setEntries(entryRes.entries);
      setRecentAllEntries(allRes ? allRes.entries : entryRes.entries.slice(0, 20));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load ledger data.");
    } finally {
      setLoading(false);
    }
  }, [entryFilter, searchQ]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadData(), searchQ ? 180 : 0);
    return () => window.clearTimeout(t);
  }, [loadData, searchQ, refreshTick]);

  const fx = overview?.fx_usd_idr ?? 15850;
  const spendableAccounts = useMemo(
    () => accounts.filter((a) => !a.allow_negative && a.category !== "SYSTEM"),
    [accounts]
  );

  const sourceAccount = useMemo(
    () => spendableAccounts.find((a) => a.id === sourceId) ?? null,
    [spendableAccounts, sourceId]
  );
  const destAccount = useMemo(
    () => spendableAccounts.find((a) => a.id === destId) ?? null,
    [spendableAccounts, destId]
  );

  // Real-data micro-chart series derived strictly from live backend entries
  const chronologicalEntries = useMemo(
    () => [...recentAllEntries].slice(0, 18).reverse(),
    [recentAllEntries]
  );

  const heroFlowSeries = useMemo(
    () => chronologicalEntries.map((e) => Math.max(1, e.total_amount_cents / 100)),
    [chronologicalEntries]
  );
  const heroFlowLabels = useMemo(
    () =>
      chronologicalEntries.map(
        (e) => `${e.reference}: ${formatMoneyFromCents(e.total_amount_cents, currency, fx)}`
      ),
    [chronologicalEntries, currency, fx]
  );
  const heroPeakIdx = useMemo(() => {
    if (heroFlowSeries.length === 0) return 0;
    let best = 0;
    for (let i = 1; i < heroFlowSeries.length; i++) {
      if (heroFlowSeries[i] > heroFlowSeries[best]) best = i;
    }
    return best;
  }, [heroFlowSeries]);

  const feeTickSeries = useMemo(() => {
    const fees = chronologicalEntries.map((e) => e.fee_cents / 100);
    return fees.length > 0 ? fees : [0];
  }, [chronologicalEntries]);

  const fraudDotSeries = useMemo(() => {
    const scores = chronologicalEntries.map((e) =>
      e.fraud_flag ? Math.max(85, e.fraud_score || 90) : Math.max(8, e.fraud_score || 12)
    );
    return scores.length > 0 ? scores : [10, 15, 20];
  }, [chronologicalEntries]);

  const handleTransfer = async (useSameKey: boolean) => {
    setTxError(null);
    const parsedAmt = Number(amountUsd);
    const parsedFeePct = Number(feePct);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setTxError("Enter a transfer amount greater than 0.");
      return;
    }
    if (sourceId === destId) {
      setTxError("Source and destination accounts must differ.");
      return;
    }
    const activeKey = useSameKey ? (lastPostedKey ?? idemKey) : idemKey;
    const amountCents = Math.round(parsedAmt * 100);
    const feeCents = Math.round(amountCents * (Math.max(0, parsedFeePct) / 100));

    setPosting(true);
    try {
      const resp = await postTransferRaw(
        {
          source_account_id: sourceId,
          destination_account_id: destId,
          amount_cents: amountCents,
          fee_cents: feeCents,
          description: description.trim() || `${sourceId} to ${destId}`,
          entry_type: destId.startsWith("ACC-MERCH") ? "SETTLEMENT" : "TRANSFER",
        },
        activeKey
      );
      if (resp.status >= 400) {
        const detail = "detail" in resp.data ? String(resp.data.detail) : `Transfer rejected (${resp.status})`;
        setTxError(detail);
        setTxReceipt(null);
        onNotify?.("error", detail);
      } else {
        setTxReceipt({ status: resp.status, result: resp.data as TransferResult & { hold_id?: string; approval_id?: string; reason?: string } });
        setLastPostedKey(activeKey);
        if (!useSameKey && (resp.status === 201 || resp.status === 202)) {
          setIdemKey(randomIdemKey("pay"));
        }
        if (resp.status === 202) {
          const d = resp.data as { hold_id?: string; approval_id?: string };
          onNotify?.(
            "info",
            d.hold_id
              ? `Risk gate placed transfer on escrow hold (${d.hold_id}). Review in Approvals & holds.`
              : `Transfer queued for Maker-Checker approval (${d.approval_id}).`
          );
        } else if (resp.status === 200) {
          onNotify?.("info", "Idempotent replay returned cached entry (zero duplicate debit).");
        } else {
          onNotify?.("success", "Balanced double-entry transfer posted.");
        }
        await Promise.all([loadData(), onRefreshAll()]);
      }
    } catch (e) {
      setTxError(e instanceof Error ? e.message : "Network error while posting transfer.");
    } finally {
      setPosting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading ledger overview">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="skeleton h-[268px] sm:h-[256px] lg:col-span-6" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-6">
            <div className="skeleton h-[132px]" />
            <div className="skeleton h-[132px]" />
            <div className="skeleton h-[126px] sm:h-[112px] sm:col-span-2" />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          <div className="skeleton h-[498px] sm:h-[420px] xl:col-span-7" />
          <div className="skeleton h-[340px] xl:col-span-5" />
        </div>
        <div className="skeleton h-[300px]" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
          <h2 className="text-[15px] font-medium">Unable to load ledger state</h2>
        </div>
        <p className="max-w-xl text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button
          type="button"
          onClick={loadData}
          className="btn-secondary inline-flex h-10 items-center gap-2 px-4 text-[13px] font-medium"
        >
          <RefreshCw className="h-4 w-4" strokeWidth={1.7} />
          Retry connection
        </button>
      </div>
    );
  }

  const kpis = overview?.kpis;
  const balanced = overview?.trial_balance.balanced ?? true;
  const elRatio =
    kpis && kpis.portfolio_ead_usd > 0
      ? Math.min(0.45, Math.max(0.06, kpis.portfolio_expected_loss_usd / kpis.portfolio_ead_usd))
      : 0.06;

  return (
    <div className="space-y-4">
      {/* Asymmetric Top Bento Mosaic (12px uniform gutter — Rules 5, 12, 13) */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-12" aria-label="Key treasury and risk summary">
        {/* Dominant Focal Hero Card: Luminous Orbelo Cobalt */}
        <div className="hero-cobalt-card flex flex-col justify-between p-6 lg:col-span-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-normal text-white/85">
                Processed payment volume
              </span>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] bg-white/16 px-2.5 py-1 text-[11.5px] font-medium text-white backdrop-blur-xs">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                {balanced ? "ACID balanced" : "Audit needed"}
              </span>
            </div>

            <div className="mt-2 flex min-h-[60px] flex-wrap items-baseline gap-x-3 gap-y-1 sm:min-h-[44px]">
              <AnimatedNumber
                value={kpis?.processed_volume_cents ?? 0}
                format={(n) => formatMoneyFromCents(Math.round(n), currency, fx)}
                className="text-[32px] font-light leading-none tracking-[-0.035em] text-white tabular-nums sm:text-[40px]"
              />
              <span className="text-[12.5px] font-normal text-white/75 tabular-nums">
                {kpis?.posted_transfers_count ?? 0} balanced entries
              </span>
            </div>
          </div>

          {/* Live Dotted Bar Flow Chart (real recent journal entries) */}
          <div className="mt-6">
            <DottedHeroBarChart
              values={heroFlowSeries}
              labels={heroFlowLabels}
              highlightIndex={heroPeakIdx}
              rows={8}
            />
            <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-white/75">
              <span>Recent {chronologicalEntries.length} posted flows</span>
              <span className="tabular-nums">
                Zero drift (Δ {formatMoneyFromCents(overview?.trial_balance.delta_cents ?? 0, currency, fx)})
              </span>
            </div>
          </div>
        </div>

        {/* Right Companion Asymmetric Stack (3 varied calm white bento cards) */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-6">
          {/* Card 2: Platform Fee Revenue + Orbelo Micro-Tick Sparkline */}
          <div className="card-surface flex flex-col justify-between p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-muted)]">
                  Platform fee revenue
                </span>
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                  ACC-FEE-REV
                </span>
              </div>
              <div className="mt-2 text-[24px] font-normal leading-tight tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                <AnimatedNumber
                  value={kpis?.fee_revenue_cents ?? 0}
                  format={(n) => formatMoneyFromCents(Math.round(n), currency, fx)}
                />
              </div>
            </div>

            <div className="mt-4">
              <MicroTickSparkline values={feeTickSeries} height={28} />
            </div>
          </div>

          {/* Card 3: Open Fraud Exposure + FinTrack Dot-Matrix Spotlight */}
          <div className="card-surface flex flex-col justify-between p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-muted)]">
                  Open fraud exposure
                </span>
                <span className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)]">
                  <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                  <span className="tabular-nums">{kpis?.open_fraud_alerts ?? 0} rings</span>
                </span>
              </div>
              <div className="mt-2 text-[24px] font-normal leading-tight tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                <AnimatedNumber
                  value={kpis?.fraud_exposure_cents ?? 0}
                  format={(n) => formatMoneyFromCents(Math.round(n), currency, fx)}
                />
              </div>
            </div>

            <div className="mt-4">
              <DotMatrixSparkline values={fraudDotSeries} spotlightColor="#BE123C" rows={5} />
            </div>
          </div>

          {/* Card 4: Full-width Basel Expected Loss + Diagonal-Hatched Coverage Bar */}
          <div className="card-surface flex flex-col justify-between p-5 sm:col-span-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <span className="text-[12px] font-medium text-[var(--text-muted)]">
                  Basel expected loss (5,000 loans)
                </span>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-[24px] font-normal leading-tight tracking-[-0.025em] text-[var(--text-primary)] tabular-nums">
                    <AnimatedNumber
                      value={kpis?.portfolio_expected_loss_usd ?? 0}
                      format={(n) => formatMoneyFromUsd(n, currency, fx, true)}
                    />
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                    {kpis?.expected_loss_rate_bps ?? 0} bps on{" "}
                    {formatMoneyFromUsd(kpis?.portfolio_ead_usd ?? 0, currency, fx, true)} EAD
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-[2px] bg-[#0F172A]" />
                  Performing EAD
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-[2px] border border-[#BE123C]/50"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(45deg, #FFE4E6, #FFE4E6 2px, #BE123C 2px, #BE123C 3px)",
                    }}
                  />
                  Expected loss
                </span>
              </div>
            </div>

            <div className="mt-3">
              <HatchedProgressBar
                segments={[
                  { ratio: 1 - elRatio, tone: "solid", label: "Performing EAD" },
                  { ratio: elRatio, tone: "hatched-danger", label: "Expected Loss Reserve" },
                ]}
                height={7}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Operations Row (7 / 5 asymmetric split, uniform 12px gutter) */}
      <section className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        {/* Left: Orbelo-Style Double-Entry Transfer Composer */}
        <div className="card-surface p-6 xl:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                Double-entry transfer composer
              </h2>
              <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                Atomic integer-cent debit and credit legs guarded by an idempotency key.
              </p>
            </div>
            <span className="status-tag bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              ACID
            </span>
          </div>

          {/* Concentric Flow Well: Source -> Destination (Orbelo Brex -> Revolut pattern) */}
          <div className="inner-well mt-4 grid grid-cols-1 items-center gap-2 p-3 sm:grid-cols-[1fr_auto_1fr]">
            <div className="min-w-0">
              <label
                htmlFor="src-account"
                className="mb-1 flex items-center justify-between text-[11.5px] font-medium text-[var(--text-muted)]"
              >
                <span>From (Debit)</span>
                {sourceAccount && (
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {formatMoneyFromCents(sourceAccount.balance_cents, currency, fx)}
                  </span>
                )}
              </label>
              <select
                id="src-account"
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-subtle)] bg-white px-3 text-[13px] text-[var(--text-primary)]"
              >
                {spendableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} ({formatMoneyFromCents(a.balance_cents, currency, fx)})
                  </option>
                ))}
              </select>
            </div>

            <div
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-[var(--text-secondary)] shadow-2xs ring-1 ring-slate-900/[0.06] sm:mt-5 sm:flex"
              aria-hidden="true"
            >
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.8} />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="dst-account"
                className="mb-1 flex items-center justify-between text-[11.5px] font-medium text-[var(--text-muted)]"
              >
                <span>To (Credit)</span>
                {destAccount && (
                  <span className="truncate text-[var(--text-secondary)]">
                    {destAccount.name.split(" ").slice(0, 2).join(" ")}
                  </span>
                )}
              </label>
              <select
                id="dst-account"
                value={destId}
                onChange={(e) => setDestId(e.target.value)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-subtle)] bg-white px-3 text-[13px] text-[var(--text-primary)]"
              >
                {spendableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} ({a.name.split(" ").slice(0, 2).join(" ")})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Numeric Inputs & Idempotency */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tx-amount" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Transfer amount (USD base)
              </label>
              <input
                id="tx-amount"
                type="number"
                min="1"
                step="0.01"
                inputMode="decimal"
                value={amountUsd}
                onChange={(e) => setAmountUsd(e.target.value)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-strong)] bg-white px-3 text-[13.5px] tabular-nums text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label htmlFor="tx-fee" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Platform fee (%)
              </label>
              <input
                id="tx-fee"
                type="number"
                min="0"
                max="10"
                step="0.1"
                inputMode="decimal"
                value={feePct}
                onChange={(e) => setFeePct(e.target.value)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-strong)] bg-white px-3 text-[13.5px] tabular-nums text-[var(--text-primary)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="tx-desc" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Transfer description
              </label>
              <input
                id="tx-desc"
                type="text"
                maxLength={256}
                placeholder="Invoice reference or settlement note"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="h-10 w-full rounded-[8px] border border-[var(--border-subtle)] bg-white px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="tx-idem" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Idempotency-Key header
              </label>
              <div className="flex gap-2">
                <input
                  id="tx-idem"
                  type="text"
                  value={idemKey}
                  onChange={(e) => setIdemKey(e.target.value)}
                  className="h-10 min-w-0 flex-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-well)] px-3 font-mono text-[12px] text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  onClick={() => {
                    setIdemKey(randomIdemKey("pay"));
                    setTxReceipt(null);
                    setTxError(null);
                  }}
                  aria-label="Generate new idempotency key"
                  className="btn-secondary inline-flex h-10 shrink-0 items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.7} />
                  New key
                </button>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={posting}
              aria-busy={posting}
              onClick={() => handleTransfer(false)}
              className="btn-primary inline-flex min-h-[40px] items-center gap-2 px-4 py-2 text-[13px] font-medium"
            >
              {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" strokeWidth={1.75} />}
              {posting ? "Posting…" : "Post balanced transfer"}
            </button>

            <button
              type="button"
              disabled={posting || !lastPostedKey}
              title={lastPostedKey ? `Replay ${lastPostedKey}` : "Post a transfer first to test idempotent replay"}
              onClick={() => handleTransfer(true)}
              className="btn-secondary inline-flex min-h-[40px] items-center gap-2 px-3.5 py-2 text-[13px] font-medium disabled:opacity-45"
            >
              <Repeat2 className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
              Replay last key
            </button>
          </div>

          {txError && (
            <div className="panel-enter mt-4 flex items-center gap-2 rounded-[10px] bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--status-danger)]">
              <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{txError}</span>
            </div>
          )}

          {txReceipt && (
            <div
              key={`${txReceipt.result.journal_entry_id}-${txReceipt.status}`}
              className={`panel-enter mt-4 rounded-[10px] px-4 py-3 text-[12px] ${
                txReceipt.result.idempotent_replay
                  ? "bg-[var(--accent-cobalt-soft)]"
                  : "bg-[var(--status-ok-bg)]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <CheckCircle2
                    className={`h-4 w-4 shrink-0 ${
                      txReceipt.result.idempotent_replay
                        ? "text-[var(--accent-cobalt)]"
                        : "text-[var(--status-ok)]"
                    }`}
                    strokeWidth={1.8}
                  />
                  {txReceipt.status === 202
                    ? txReceipt.result.hold_id
                      ? `202 Escrow hold (${txReceipt.result.hold_id})`
                      : `202 Queued for Approver (${txReceipt.result.approval_id})`
                    : txReceipt.status === 200
                    ? "200 OK Idempotent replay (no duplicate debit)"
                    : "201 Created Balanced entry posted"}
                </span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {txReceipt.result.journal_entry_id || txReceipt.result.approval_id}
                </span>
              </div>
              {Array.isArray(txReceipt.result.lines) && (
                <div className="mt-2 divide-y divide-slate-900/[0.06] text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                  {txReceipt.result.lines.map((line, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 py-1">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={`font-medium ${
                            line.direction === "DEBIT"
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-ok)]"
                          }`}
                        >
                          {line.direction}
                        </span>
                        <span className="font-mono text-[var(--text-primary)]">{line.account_id}</span>
                      </span>
                      <span className="font-medium text-[var(--text-primary)]">
                        {formatMoneyFromCents(line.amount_cents, currency, fx)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {txReceipt.result.reason && (
                <p className="mt-1.5 text-[11.5px] text-[var(--text-secondary)]">{txReceipt.result.reason}</p>
              )}
            </div>
          )}
        </div>

        {/* Right: Daily-Use Operations Pulse & Quick Governance Links */}
        <div className="card-surface flex flex-col justify-between p-6 xl:col-span-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                  Risk gate &amp; settlement posture
                </h2>
                <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                  Pre-posting checks guard every transfer against frozen accounts, structuring, and maker-checker limits.
                </p>
              </div>
              <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--status-ok)]" strokeWidth={1.75} />
            </div>

            <div className="mt-5 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] text-[12.5px]">
              <button
                type="button"
                onClick={() => onJumpTab?.("approvals")}
                className="flex w-full items-center justify-between gap-2 py-3 text-left hover:text-[var(--accent-cobalt)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                  <ClipboardCheck className="h-4 w-4 text-[var(--text-muted)]" />
                  Pending Maker-Checker approvals
                </span>
                <span className="font-medium text-[var(--text-primary)] tabular-nums">
                  {kpis?.pending_approvals_count ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onJumpTab?.("approvals")}
                className="flex w-full items-center justify-between gap-2 py-3 text-left hover:text-[var(--accent-cobalt)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                  <ShieldCheck className="h-4 w-4 text-[var(--text-muted)]" />
                  Active ACC-ESCROW holds
                </span>
                <span className="font-medium text-[var(--text-primary)] tabular-nums">
                  {kpis?.active_holds_count ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onJumpTab?.("fraud")}
                className="flex w-full items-center justify-between gap-2 py-3 text-left hover:text-[var(--accent-cobalt)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                  <AlertTriangle className="h-4 w-4 text-[var(--status-danger)]" />
                  Open anomaly fraud alerts
                </span>
                <span className="font-medium text-[var(--status-danger)] tabular-nums">
                  {kpis?.open_fraud_alerts ?? 0}
                </span>
              </button>
              <div className="flex items-center justify-between gap-2 py-3">
                <span className="text-[var(--text-secondary)]">Frozen wallets &amp; merchants</span>
                <span className="font-medium text-[var(--text-primary)] tabular-nums">
                  {accounts.filter((a) => a.is_frozen).length}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onJumpTab?.("accounts")}
              className="btn-secondary inline-flex h-9 flex-1 items-center justify-center gap-1.5 px-3 text-[12px] font-medium"
            >
              <Landmark className="h-3.5 w-3.5" />
              Accounts &amp; recon
            </button>
            <button
              type="button"
              onClick={() => onOpenLab?.()}
              className="btn-primary inline-flex h-9 flex-1 items-center justify-center gap-1.5 px-3 text-[12px] font-medium"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Chaos &amp; stress lab
            </button>
          </div>
        </div>
      </section>

      {/* Double-Entry Journal Ledger Table (FinTrack section divider + clean rectangular status tags) */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Journal ledger
            </h2>
            <span className="hidden h-3.5 w-px bg-[var(--border-strong)] sm:inline-block" aria-hidden="true" />
            <span className="text-[12px] text-[var(--text-muted)]">
              Select any row to inspect balanced debit and credit legs
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search ref, account..."
                className="h-8 w-[180px] rounded-[7px] border border-[var(--border-subtle)] bg-white pl-8 pr-2.5 text-[12px]"
              />
            </div>
            <SegmentedControl
              options={FILTER_OPTIONS}
              value={entryFilter}
              onChange={setEntryFilter}
              ariaLabel="Filter journal entries"
              size="xs"
            />
          </div>
        </div>

        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-0 border-collapse text-left text-[13px] md:min-w-[700px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-well)]/60 text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="w-7 pl-3 pr-1 py-3 sm:w-10 sm:px-4" aria-label="Expand" />
                <th className="px-2 py-3 sm:px-3">Reference</th>
                <th className="hidden px-3 py-3 sm:table-cell">Type</th>
                <th className="hidden px-3 py-3 md:table-cell">Account flow</th>
                <th className="pl-2 pr-3 py-3 text-right sm:px-3">Amount</th>
                <th className="hidden px-3 py-3 text-right md:table-cell">Fee</th>
                <th className="hidden px-6 py-3 text-right lg:table-cell">Timestamp</th>
              </tr>
            </thead>
            <tbody key={`${entryFilter}-${currency}`} className="panel-enter divide-y divide-[var(--border-subtle)]">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-[13px] text-[var(--text-muted)]">
                    No journal entries match this filter. Switch to All or post a transfer above.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isOpen = expandedId === entry.id;
                  return (
                    <React.Fragment key={entry.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : entry.id)}
                        className="interactive-row cursor-pointer hover:bg-[var(--bg-well)]/50"
                      >
                        <td className="pl-3 pr-1 py-3 text-[var(--text-muted)] sm:px-4">
                          <ChevronRight
                            className={`chevron-rot h-4 w-4 ${isOpen ? "rotate-90 text-[var(--text-primary)]" : "rotate-0"}`}
                            strokeWidth={1.7}
                          />
                        </td>
                        <td className="max-w-[190px] px-2 py-3 sm:max-w-none sm:px-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                              {entry.reference}
                            </span>
                            {entry.fraud_flag && (
                              <span className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)] sm:hidden">
                                Flagged
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11.5px] text-[var(--text-muted)] sm:max-w-[220px]">
                            {entry.description}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)] md:hidden">
                            {entry.source_account_id} → {entry.destination_account_id}
                          </div>
                        </td>
                        <td className="hidden px-3 py-3 sm:table-cell">
                          {entry.fraud_flag ? (
                            <span className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)]">
                              <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                              Flagged
                            </span>
                          ) : entry.entry_type === "FUNDING" ? (
                            <span className="status-tag bg-[var(--bg-well)] text-[var(--text-secondary)]">
                              <Landmark className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                              Funding
                            </span>
                          ) : entry.entry_type === "SETTLEMENT" ? (
                            <span className="status-tag bg-[var(--accent-cobalt-soft)] text-[var(--accent-cobalt-deep)]">
                              <Building2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                              Settlement
                            </span>
                          ) : (
                            <span className="status-tag bg-[var(--bg-well)] text-[var(--text-primary)]">
                              <ArrowUpRight className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                              {humanizeLabel(entry.entry_type)}
                            </span>
                          )}
                        </td>
                        <td className="hidden px-3 py-3 md:table-cell">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                            <span className="whitespace-nowrap">{entry.source_account_id}</span>
                            <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
                            <span className="whitespace-nowrap">{entry.destination_account_id}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap pl-2 pr-3 py-3 text-right text-[12.5px] font-medium tabular-nums text-[var(--text-primary)] sm:px-3 sm:text-[13px]">
                          {formatMoneyFromCents(entry.total_amount_cents, currency, fx)}
                        </td>
                        <td className="hidden whitespace-nowrap px-3 py-3 text-right text-[12.5px] tabular-nums text-[var(--text-muted)] md:table-cell">
                          {entry.fee_cents > 0 ? formatMoneyFromCents(entry.fee_cents, currency, fx) : "—"}
                        </td>
                        <td className="hidden whitespace-nowrap px-6 py-3 text-right text-[12px] tabular-nums text-[var(--text-muted)] lg:table-cell">
                          {formatShortTime(entry.created_at)}
                        </td>
                      </tr>

                      <tr className="bg-[var(--bg-well)]/60">
                        <td colSpan={7} className="p-0">
                          <div className="collapse-grid" data-open={isOpen ? "true" : "false"}>
                            <div className="collapse-inner">
                              <div className="px-6 py-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-[11.5px] text-[var(--text-muted)]">
                                  <span>
                                    Journal ID{" "}
                                    <span className="ml-1 font-mono text-[var(--text-primary)]">{entry.id}</span>
                                  </span>
                                  <span>
                                    Idempotency key{" "}
                                    <span className="ml-1 font-mono text-[var(--text-primary)]">
                                      {entry.idempotency_key || "none"}
                                    </span>
                                  </span>
                                </div>
                                <table className="w-full border-t border-[var(--border-subtle)] text-left text-[12px]">
                                  <thead>
                                    <tr className="border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                                      <th className="py-2 pr-3">Account GL</th>
                                      <th className="px-3 py-2">Direction</th>
                                      <th className="px-3 py-2 text-right">Amount</th>
                                      <th className="py-2 pl-3 text-right">Balance after</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                                    {entry.lines.map((line, idx) => (
                                      <tr key={idx}>
                                        <td className="py-2 pr-3 font-mono text-[var(--text-primary)]">
                                          {line.account_id}
                                        </td>
                                        <td className="px-3 py-2">
                                          <span
                                            className={`font-medium ${
                                              line.direction === "DEBIT"
                                                ? "text-[var(--status-danger)]"
                                                : "text-[var(--status-ok)]"
                                            }`}
                                          >
                                            {line.direction}
                                          </span>
                                        </td>
                                        <td className="px-3 py-2 text-right font-medium text-[var(--text-primary)]">
                                          {formatMoneyFromCents(line.amount_cents, currency, fx)}
                                        </td>
                                        <td className="py-2 pl-3 text-right text-[var(--text-muted)]">
                                          {formatMoneyFromCents(line.balance_after_cents, currency, fx)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
