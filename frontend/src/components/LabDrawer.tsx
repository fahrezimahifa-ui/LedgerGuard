"use client";

import { Activity, FlaskConical, Loader2, PlusCircle, ShieldCheck, X, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { API_BASE, apiFetch, postTransferRaw } from "@/lib/api";
import { randomIdemKey } from "@/lib/format";

interface LabDrawerProps {
  open: boolean;
  onClose: () => void;
  onAfterMutate: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", message: string) => void;
}

export default function LabDrawer({ open, onClose, onAfterMutate, onNotify }: LabDrawerProps) {
  const [acidBusy, setAcidBusy] = useState(false);
  const [acidOut, setAcidOut] = useState<{ posted: number; replayed: number; blocked: number; p95: number; delta: number } | null>(null);
  const [burstBusy, setBurstBusy] = useState(false);
  const [burstOut, setBurstOut] = useState<{ ok: number; limited: number } | null>(null);
  const [ringBusy, setRingBusy] = useState(false);
  const [ringCount, setRingCount] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const runAcidBurst = async () => {
    setAcidBusy(true);
    setAcidOut(null);
    try {
      const sharedKey = randomIdemKey("lab-dup");
      const tasks = Array.from({ length: 20 }, (_, i) => {
        if (i < 5) {
          return postTransferRaw(
            {
              source_account_id: "ACC-WALLET-01",
              destination_account_id: "ACC-WALLET-02",
              amount_cents: 120_00,
              fee_cents: 1_00,
              description: "Sandbox idempotency burst",
              enforce_risk_gate: false,
            },
            sharedKey
          );
        }
        if (i < 8) {
          return postTransferRaw(
            {
              source_account_id: "ACC-DEV-M1",
              destination_account_id: "ACC-MERCH-APEX",
              amount_cents: 950_000_00,
              fee_cents: 0,
              description: "Sandbox overspend guard",
              enforce_risk_gate: false,
            },
            randomIdemKey(`lab-ov-${i}`)
          );
        }
        const even = i % 2 === 0;
        return postTransferRaw(
          {
            source_account_id: even ? "ACC-WALLET-01" : "ACC-WALLET-02",
            destination_account_id: even ? "ACC-WALLET-02" : "ACC-WALLET-01",
            amount_cents: 150_00,
            fee_cents: 1_20,
            description: `Sandbox lock-order swap #${i + 1}`,
            enforce_risk_gate: false,
          },
          randomIdemKey(`lab-sw-${i}`)
        );
      });
      const res = await Promise.all(tasks);
      const lats = res.map((r) => r.elapsedMs).sort((a, b) => a - b);
      const tb = await apiFetch<{ delta_cents: number }>("/api/ledger/trial-balance");
      const summary = {
        posted: res.filter((r) => r.status === 201).length,
        replayed: res.filter((r) => r.status === 200).length,
        blocked: res.filter((r) => r.status === 422).length,
        p95: lats[Math.min(lats.length - 1, Math.floor(lats.length * 0.95))],
        delta: tb.delta_cents,
      };
      setAcidOut(summary);
      onNotify("success", `ACID burst complete: ${summary.posted} posted, ${summary.replayed} replayed, Δ $${(summary.delta / 100).toFixed(2)}.`);
      await onAfterMutate();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "ACID stress run failed.");
    } finally {
      setAcidBusy(false);
    }
  };

  const runRateBurst = async () => {
    setBurstBusy(true);
    setBurstOut(null);
    try {
      const calls = await Promise.all(
        Array.from({ length: 15 }, () => fetch(`${API_BASE}/api/rate-limit/probe`, { method: "POST" }))
      );
      const out = {
        ok: calls.filter((c) => c.status === 200).length,
        limited: calls.filter((c) => c.status === 429).length,
      };
      setBurstOut(out);
      onNotify("info", `Rate-limit burst: ${out.ok} allowed (200), ${out.limited} throttled (429).`);
    } catch {
      onNotify("error", "Rate-limit probe failed.");
    } finally {
      setBurstBusy(false);
    }
  };

  const runInjectRing = async () => {
    setRingBusy(true);
    try {
      const res = await apiFetch<{ graph: { summary: { circular_rings_count: number } } }>(
        "/api/fraud/simulate-ring",
        { method: "POST" }
      );
      setRingCount(res.graph.summary.circular_rings_count);
      onNotify("info", `Injected 3-hop circular ring (${res.graph.summary.circular_rings_count} active rings).`);
      await onAfterMutate();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "Ring simulation failed.");
    } finally {
      setRingBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Chaos and stress lab">
      <div className="backdrop-enter fixed inset-0 bg-slate-900/35 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="drawer-enter-right relative z-10 flex h-full w-full max-w-[440px] flex-col border-l border-[var(--border-subtle)] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-[var(--accent-cobalt)]" strokeWidth={1.75} />
            <h2 className="text-[14.5px] font-medium text-[var(--text-primary)]">Chaos &amp; simulation lab</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lab drawer"
            className="flex h-8 w-8 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-well)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
            Interactive engineering harnesses tucked out of the daily operations workspace. Every simulation posts against the live double-entry engine and preserves exact zero trial-balance drift.
          </p>

          {/* Harness 1: ACID 20-Tx Concurrency */}
          <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-well)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
              <Zap className="h-4 w-4 text-[var(--accent-cobalt)]" />
              ACID concurrency stress burst
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Fires 20 parallel HTTP transfers (5 duplicate idempotency keys, 3 overspend probes, 12 bidirectional A↔B swaps) to verify canonical lock ordering.
            </p>
            <button type="button" disabled={acidBusy} onClick={runAcidBurst} className="btn-primary inline-flex h-9 w-full items-center justify-center gap-2 text-[12.5px] font-medium">
              {acidBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              {acidBusy ? "Running burst…" : "Fire 20 concurrent transfers"}
            </button>
            {acidOut && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-white px-3 py-2 text-[11.5px] tabular-nums">
                <span className="inline-flex items-center gap-1 text-[var(--status-ok)] font-medium">
                  <ShieldCheck className="h-3.5 w-3.5" /> Δ ${(acidOut.delta / 100).toFixed(2)}
                </span>
                <span className="text-[var(--text-secondary)]">
                  {acidOut.posted} posted, {acidOut.replayed} replay, {acidOut.blocked} blocked, p95 {acidOut.p95}ms
                </span>
              </div>
            )}
          </div>

          {/* Harness 2: Rate Limit Burst */}
          <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-well)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
              <Activity className="h-4 w-4 text-[var(--accent-cobalt)]" />
              Sliding-window rate-limit probe
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Sends 15 parallel requests against a 10 req / 15s atomic sliding window to verify 429 enforcement.
            </p>
            <button type="button" disabled={burstBusy} onClick={runRateBurst} className="btn-secondary inline-flex h-9 w-full items-center justify-center gap-2 text-[12.5px] font-medium">
              {burstBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
              {burstBusy ? "Probing…" : "Fire 15-request burst"}
            </button>
            {burstOut && (
              <div className="rounded-[8px] bg-white px-3 py-2 text-[12px] text-[var(--text-secondary)] tabular-nums">
                {burstOut.ok} allowed (200), {burstOut.limited} throttled (429)
              </div>
            )}
          </div>

          {/* Harness 3: Fraud Ring Injection */}
          <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-well)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
              <PlusCircle className="h-4 w-4 text-[var(--status-danger)]" />
              Circular laundering ring injector
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Posts a fresh 3-hop loop (<code className="font-mono text-[11px] text-[var(--text-primary)]">MULE-A → B → C → A</code>) via double-entry ledger postings and re-runs graph cycle detection.
            </p>
            <button type="button" disabled={ringBusy} onClick={runInjectRing} className="btn-secondary inline-flex h-9 w-full items-center justify-center gap-2 text-[12.5px] font-medium">
              {ringBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlusCircle className="h-3.5 w-3.5" />}
              {ringBusy ? "Injecting…" : "Inject circular ring"}
            </button>
            {ringCount !== null && (
              <div className="rounded-[8px] bg-white px-3 py-2 text-[12px] text-[var(--text-secondary)] tabular-nums">
                {ringCount} circular cycle(s) currently active in graph
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
