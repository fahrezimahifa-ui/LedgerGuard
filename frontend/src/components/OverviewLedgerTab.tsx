"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  Repeat2,
  Send,
  ShieldCheck,
  Zap,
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

interface OverviewLedgerTabProps {
  overview: OverviewResponse | null;
  currency: DisplayCurrency;
  onRefreshAll: () => Promise<void>;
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

export default function OverviewLedgerTab({
  overview,
  currency,
  onRefreshAll,
}: OverviewLedgerTabProps) {
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [entries, setEntries] = useState<JournalEntryItem[]>([]);
  const [entryFilter, setEntryFilter] = useState<string>("ALL");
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
  const [posting, setPosting] = useState<boolean>(false);
  const [txReceipt, setTxReceipt] = useState<{ status: number; result: TransferResult } | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  // Concurrency stress test state
  const [stressRunning, setStressRunning] = useState<boolean>(false);
  const [stressSummary, setStressSummary] = useState<StressSummary | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [acctRes, entryRes] = await Promise.all([
        apiFetch<{ accounts: AccountItem[] }>("/api/accounts"),
        apiFetch<{ entries: JournalEntryItem[] }>(
          `/api/ledger/entries?limit=25&entry_type=${encodeURIComponent(entryFilter)}`
        ),
      ]);
      setAccounts(acctRes.accounts);
      setEntries(entryRes.entries);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load ledger data.");
    } finally {
      setLoading(false);
    }
  }, [entryFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const fx = overview?.fx_usd_idr ?? 15850;
  const spendableAccounts = accounts.filter((a) => !a.allow_negative && a.category !== "SYSTEM");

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
    const activeKey = useSameKey ? idemKey : idemKey;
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
        const detail = "detail" in resp.data ? resp.data.detail : `Transfer rejected (${resp.status})`;
        setTxError(detail);
        setTxReceipt(null);
      } else {
        setTxReceipt({ status: resp.status, result: resp.data as TransferResult });
        await Promise.all([loadData(), onRefreshAll()]);
      }
    } catch (e) {
      setTxError(e instanceof Error ? e.message : "Network error while posting transfer.");
    } finally {
      setPosting(false);
    }
  };

  const handleStressTest = async () => {
    setStressRunning(true);
    setStressSummary(null);
    const runStart = performance.now();
    const sharedKey = randomIdemKey("race-dup");

    const tasks = Array.from({ length: 20 }, (_, i) => {
      // 1-5: duplicate idempotency burst (expect 1x 201 + 4x 200 replay)
      if (i < 5) {
        return postTransferRaw(
          {
            source_account_id: "ACC-WALLET-01",
            destination_account_id: "ACC-WALLET-02",
            amount_cents: 120_00,
            fee_cents: 1_00,
            description: "Race-condition duplicate idempotency probe",
          },
          sharedKey
        );
      }
      // 6-8: intentional overspend race (expect 422 Insufficient Funds)
      if (i < 8) {
        return postTransferRaw(
          {
            source_account_id: "ACC-DEV-M1",
            destination_account_id: "ACC-MERCH-APEX",
            amount_cents: 950_000_00,
            fee_cents: 0,
            description: "Intentional overspend guard probe",
          },
          randomIdemKey(`over-${i}`)
        );
      }
      // 9-20: bidirectional concurrent swaps (A->B & B->A testing deadlock-free canonical lock order)
      const even = i % 2 === 0;
      return postTransferRaw(
        {
          source_account_id: even ? "ACC-WALLET-01" : "ACC-WALLET-02",
          destination_account_id: even ? "ACC-WALLET-02" : "ACC-WALLET-01",
          amount_cents: 150_00,
          fee_cents: 1_20,
          description: `Bidirectional stress swap #${i + 1}`,
        },
        randomIdemKey(`swap-${i}`)
      );
    });

    try {
      const results = await Promise.all(tasks);
      const elapsedTotalMs = Math.round(performance.now() - runStart);
      const latencies = results.map((r) => r.elapsedMs).sort((a, b) => a - b);
      const p50Ms = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
      const p95Ms = latencies[Math.floor(latencies.length * 0.95)] ?? latencies[latencies.length - 1] ?? 0;

      let posted = 0;
      let replayed = 0;
      let blockedInsufficient = 0;
      let otherErrors = 0;
      for (const r of results) {
        if (r.status === 201) posted += 1;
        else if (r.status === 200) replayed += 1;
        else if (r.status === 422) blockedInsufficient += 1;
        else otherErrors += 1;
      }

      const tb = await apiFetch<{ balanced: boolean; delta_cents: number }>("/api/ledger/trial-balance");
      setStressSummary({
        total: results.length,
        posted,
        replayed,
        blockedInsufficient,
        otherErrors,
        p50Ms,
        p95Ms,
        elapsedTotalMs,
        postDeltaCents: tb.delta_cents,
        balanced: tb.balanced,
      });
      await Promise.all([loadData(), onRefreshAll()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Stress test failed.");
    } finally {
      setStressRunning(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-5" aria-busy="true" aria-label="Loading ledger overview">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-28 w-full" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="skeleton h-80 w-full" />
          <div className="skeleton h-80 w-full" />
        </div>
        <div className="skeleton h-72 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="font-display text-[15px] font-semibold">Unable to load ledger state</h2>
        </div>
        <p className="max-w-xl text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button type="button" onClick={loadData} className="btn-secondary inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium">
          <RefreshCw className="h-4 w-4" />
          Retry connection
        </button>
      </div>
    );
  }

  const kpis = overview?.kpis;

  return (
    <div className="space-y-5">
      {/* 4-Card Precision KPI Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key ledger metrics">
        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Processed payment volume</div>
          <div className="mt-2 font-mono text-[22px] font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
            {formatMoneyFromCents(kpis?.processed_volume_cents ?? 0, currency, fx)}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono tabular-nums">{kpis?.posted_transfers_count ?? 0}</span> balanced journal entries
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Platform fee revenue GL</div>
          <div className="mt-2 font-mono text-[22px] font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
            {formatMoneyFromCents(kpis?.fee_revenue_cents ?? 0, currency, fx)}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--status-ok)]">
            Captured in <span className="font-mono">ACC-FEE-REV</span>
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Open fraud graph exposure</div>
          <div className="mt-2 font-mono text-[22px] font-semibold leading-tight tabular-nums text-[var(--status-danger)]">
            {formatMoneyFromCents(kpis?.fraud_exposure_cents ?? 0, currency, fx)}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono tabular-nums">{kpis?.open_fraud_alerts ?? 0}</span> active rings &amp; clusters
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Basel expected loss (5,000 loans)</div>
          <div className="mt-2 font-mono text-[22px] font-semibold leading-tight tabular-nums text-[var(--text-primary)]">
            {formatMoneyFromUsd(kpis?.portfolio_expected_loss_usd ?? 0, currency, fx, true)}
          </div>
          <div className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono tabular-nums">{kpis?.expected_loss_rate_bps ?? 0} bps</span> on{" "}
            <span className="font-mono tabular-nums">{formatMoneyFromUsd(kpis?.portfolio_ead_usd ?? 0, currency, fx, true)}</span> EAD
          </div>
        </div>
      </section>

      {/* Interactive Transfer Composer + Race-Condition Stress Test */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Live Double-Entry Composer */}
        <div className="card-surface p-5 xl:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                Double-Entry Transfer Composer
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Posts atomic integer-cent Debit and Credit legs guarded by an idempotency key.
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
              ACID
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor="src-account" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Source account (Debit)
              </label>
              <select
                id="src-account"
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)]"
              >
                {spendableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} ({formatMoneyFromCents(a.balance_cents, currency, fx)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="dst-account" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Destination account (Credit)
              </label>
              <select
                id="dst-account"
                value={destId}
                onChange={(e) => setDestId(e.target.value)}
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)]"
              >
                {spendableAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id} · {a.name.split(" ").slice(0, 2).join(" ")}
                  </option>
                ))}
              </select>
            </div>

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
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 font-mono text-[13px] tabular-nums text-[var(--text-primary)]"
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
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 font-mono text-[13px] tabular-nums text-[var(--text-primary)]"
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
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 font-mono text-[12px] text-[var(--text-primary)]"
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
                  <RefreshCw className="h-3.5 w-3.5" />
                  New key
                </button>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={posting}
              aria-busy={posting}
              onClick={() => handleTransfer(false)}
              className="btn-primary inline-flex min-h-[40px] items-center gap-2 px-4 py-2 text-[13px] font-semibold"
            >
              {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {posting ? "Posting…" : "Post balanced transfer"}
            </button>

            <button
              type="button"
              disabled={posting}
              onClick={() => handleTransfer(true)}
              className="btn-secondary inline-flex min-h-[40px] items-center gap-2 px-3.5 py-2 text-[13px] font-medium"
            >
              <Repeat2 className="h-4 w-4 text-[var(--text-muted)]" />
              Replay same key
            </button>
          </div>

          {txError && (
            <div className="mt-3.5 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--status-danger)]">
              {txError}
            </div>
          )}

          {txReceipt && (
            <div
              className={`mt-3.5 rounded-lg border px-3.5 py-3 text-[12px] ${
                txReceipt.result.idempotent_replay
                  ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
                  : "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <CheckCircle2
                    className={`h-4 w-4 ${
                      txReceipt.result.idempotent_replay ? "text-[var(--accent-solid)]" : "text-[var(--status-ok)]"
                    }`}
                  />
                  {txReceipt.status === 200
                    ? "200 OK — Idempotent replay (no duplicate debit)"
                    : "201 Created — Balanced entry posted"}
                </span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {txReceipt.result.journal_entry_id}
                </span>
              </div>
              <div className="mt-2 space-y-1 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                {txReceipt.result.lines.map((line, idx) => (
                  <div key={idx} className="flex items-center justify-between gap-2">
                    <span>
                      <strong className={line.direction === "DEBIT" ? "text-[var(--status-danger)]" : "text-[var(--status-ok)]"}>
                        {line.direction}
                      </strong>{" "}
                      {line.account_id}
                    </span>
                    <span>{formatMoneyFromCents(line.amount_cents, currency, fx)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Live Concurrency Race-Condition Lab */}
        <div className="card-surface flex flex-col justify-between p-5 xl:col-span-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                  ACID Concurrency Stress Lab
                </h2>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  Fires 20 parallel HTTP transfers mixing duplicate keys, overspends, and bidirectional A ↔ B swaps.
                </p>
              </div>
              <Zap className="h-4 w-4 shrink-0 text-[var(--accent-solid)]" />
            </div>

            <div className="mt-4 space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-[12px] text-[var(--text-secondary)]">
              <div className="flex items-center justify-between">
                <span>5× identical Idempotency-Key burst</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">Expect 1×201, 4×200</span>
              </div>
              <div className="flex items-center justify-between">
                <span>3× intentional overspend attempts</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">Expect 3×422</span>
              </div>
              <div className="flex items-center justify-between">
                <span>12× bidirectional swaps (WAL / FOR UPDATE)</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">Expect 12×201</span>
              </div>
            </div>

            <button
              type="button"
              disabled={stressRunning}
              aria-busy={stressRunning}
              onClick={handleStressTest}
              className="btn-primary mt-4 inline-flex min-h-[42px] w-full items-center justify-center gap-2 px-4 py-2 text-[13px] font-semibold"
            >
              {stressRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              {stressRunning ? "Executing 20 parallel transfers…" : "Fire 20 concurrent transfers"}
            </button>
          </div>

          {stressSummary ? (
            <div className="mt-4 space-y-3 border-t border-[var(--border-subtle)] pt-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-[var(--status-ok-bg)] px-2 py-2">
                  <div className="font-mono text-[18px] font-semibold tabular-nums text-[var(--status-ok)]">
                    {stressSummary.posted}
                  </div>
                  <div className="text-[11px] font-medium text-[var(--status-ok)]">Posted (201)</div>
                </div>
                <div className="rounded-lg bg-[var(--accent-soft)] px-2 py-2">
                  <div className="font-mono text-[18px] font-semibold tabular-nums text-[var(--accent-solid)]">
                    {stressSummary.replayed}
                  </div>
                  <div className="text-[11px] font-medium text-[var(--accent-solid)]">Replays (200)</div>
                </div>
                <div className="rounded-lg bg-[var(--status-warn-bg)] px-2 py-2">
                  <div className="font-mono text-[18px] font-semibold tabular-nums text-[var(--status-warn)]">
                    {stressSummary.blockedInsufficient}
                  </div>
                  <div className="text-[11px] font-medium text-[var(--status-warn)]">Blocked (422)</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] px-3 py-2 text-[12px]">
                <span className="font-medium text-[var(--status-ok)]">
                  Post-test audit: {stressSummary.balanced ? "Balanced" : "Drift"} (Δ{" "}
                  <span className="font-mono tabular-nums">{formatMoneyFromCents(stressSummary.postDeltaCents, currency)}</span>)
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  p50 {stressSummary.p50Ms}ms · p95 {stressSummary.p95Ms}ms
                </span>
              </div>
            </div>
          ) : (
            <div className="mt-4 border-t border-[var(--border-subtle)] pt-3 text-[12px] text-[var(--text-muted)]">
              Run the burst to verify zero deadlocks, zero double-spends, and exact zero trial-balance drift in real time.
            </div>
          )}
        </div>
      </section>

      {/* Balanced Double-Entry Journal Entries Table */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              Double-Entry Journal Ledger
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Select any row to expand its balanced Debit and Credit posting legs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter journal entries">
            {["ALL", "TRANSFER", "SETTLEMENT", "FUNDING", "FRAUD_SIM"].map((type) => {
              const active = entryFilter === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setEntryFilter(type)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--text-primary)] text-white"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {humanizeLabel(type)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold text-[var(--text-muted)]">
                <th className="w-10 px-4 py-2.5" aria-label="Expand" />
                <th className="px-3 py-2.5">Reference</th>
                <th className="px-3 py-2.5">Type</th>
                <th className="px-3 py-2.5">Flow</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5 text-right">Fee</th>
                <th className="px-3 py-2.5">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
                    No journal entries match the selected filter. Choose &ldquo;All&rdquo; or post a new transfer above.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isOpen = expandedId === entry.id;
                  return (
                    <React.Fragment key={entry.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : entry.id)}
                        className="cursor-pointer transition-colors hover:bg-[var(--bg-canvas)]"
                      >
                        <td className="px-4 py-3 text-[var(--text-muted)]">
                          {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-mono text-[12px] font-medium text-[var(--text-primary)]">{entry.reference}</div>
                          <div className="max-w-[200px] truncate text-[11px] text-[var(--text-muted)]">{entry.description}</div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              entry.fraud_flag
                                ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                                : entry.entry_type === "FUNDING"
                                ? "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                : "bg-[var(--accent-soft)] text-[var(--accent-solid)]"
                            }`}
                          >
                            {entry.fraud_flag ? "Flagged" : humanizeLabel(entry.entry_type)}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                            <span>{entry.source_account_id}</span>
                            <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" />
                            <span>{entry.destination_account_id}</span>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-[12px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatMoneyFromCents(entry.total_amount_cents, currency, fx)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-[12px] tabular-nums text-[var(--text-muted)]">
                          {entry.fee_cents > 0 ? formatMoneyFromCents(entry.fee_cents, currency, fx) : "—"}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                          {formatShortTime(entry.created_at)}
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-[var(--bg-canvas)]">
                          <td colSpan={7} className="px-6 py-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 text-[11px] text-[var(--text-muted)]">
                              <span>
                                Journal ID: <span className="font-mono text-[var(--text-primary)]">{entry.id}</span>
                              </span>
                              <span>
                                Idempotency Key:{" "}
                                <span className="font-mono text-[var(--text-primary)]">
                                  {entry.idempotency_key || "none"}
                                </span>
                              </span>
                            </div>
                            <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                              <table className="w-full text-left text-[12px]">
                                <thead>
                                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[11px] font-medium text-[var(--text-muted)]">
                                    <th className="px-3 py-1.5">Account GL</th>
                                    <th className="px-3 py-1.5">Direction</th>
                                    <th className="px-3 py-1.5 text-right">Amount</th>
                                    <th className="px-3 py-1.5 text-right">Balance After</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                                  {entry.lines.map((line, idx) => (
                                    <tr key={idx}>
                                      <td className="px-3 py-1.5 text-[var(--text-primary)]">{line.account_id}</td>
                                      <td className="px-3 py-1.5">
                                        <span
                                          className={`font-semibold ${
                                            line.direction === "DEBIT"
                                              ? "text-[var(--status-danger)]"
                                              : "text-[var(--status-ok)]"
                                          }`}
                                        >
                                          {line.direction}
                                        </span>
                                      </td>
                                      <td className="px-3 py-1.5 text-right text-[var(--text-primary)]">
                                        {formatMoneyFromCents(line.amount_cents, currency, fx)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right text-[var(--text-muted)]">
                                        {formatMoneyFromCents(line.balance_after_cents, currency, fx)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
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
