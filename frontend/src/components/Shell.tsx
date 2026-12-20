"use client";

import React, { useState } from "react";
import {
  Activity,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  GitFork,
  Layers,
  Menu,
  Scale,
  ShieldAlert,
  Webhook,
  X,
} from "lucide-react";
import type { OverviewResponse } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents } from "@/lib/format";

export type TabKey = "overview" | "fraud" | "credit" | "webhooks" | "integrity";

interface ShellProps {
  activeTab: TabKey;
  onSelectTab: (tab: TabKey) => void;
  currency: DisplayCurrency;
  onToggleCurrency: (c: DisplayCurrency) => void;
  overview: OverviewResponse | null;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  key: TabKey;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: "overview", label: "Overview & Ledger", sublabel: "Double-entry & ACID", icon: Layers },
  { key: "fraud", label: "Fraud Graph", sublabel: "Cycles & mule rings", icon: GitFork },
  { key: "credit", label: "Basel Credit Risk", sublabel: "PD / LGD / PSI drift", icon: Scale },
  { key: "webhooks", label: "Webhooks & Limits", sublabel: "HMAC, DLQ & bursts", icon: Webhook },
  { key: "integrity", label: "Integrity & Exports", sublabel: "Audit & Power BI", icon: FileSpreadsheet },
];

export default function Shell({
  activeTab,
  onSelectTab,
  currency,
  onToggleCurrency,
  overview,
  children,
}: ShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const balanced = overview?.trial_balance.balanced ?? true;
  const deltaCents = overview?.trial_balance.delta_cents ?? 0;
  const engineLabel = overview?.db_dialect === "postgresql"
    ? (overview?.rate_limit.backend === "redis-lua" ? "PostgreSQL + Redis" : "PostgreSQL + Memory")
    : "Local SQLite WAL";
  const rlRemaining = overview?.rate_limit.remaining ?? 120;
  const rlLimit = overview?.rate_limit.limit ?? 120;

  const activeNav = NAV_ITEMS.find((n) => n.key === activeTab) ?? NAV_ITEMS[0];

  const renderSidebarContent = (isMobile = false) => (
    <div className="flex h-full flex-col justify-between bg-[var(--bg-surface)]">
      <div>
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F172A] text-white">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 7.5L12 3L20 7.5V16.5L12 21L4 16.5V7.5Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
                <path d="M8.5 12H15.5M12 8.5V15.5" stroke="#60A5FA" strokeWidth="1.9" strokeLinecap="round" />
              </svg>
            </div>
            <div>
              <div className="font-display text-[15px] font-bold leading-tight text-[var(--text-primary)]">
                LedgerGuard
              </div>
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Payment &amp; Risk Core
              </div>
            </div>
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close navigation menu"
              className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <nav className="space-y-1 p-3" aria-label="Primary console navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = item.key === activeTab;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  onSelectTab(item.key);
                  setDrawerOpen(false);
                }}
                aria-current={isActive ? "page" : undefined}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                  isMobile ? "min-h-[44px]" : ""
                } ${
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-solid)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${isActive ? "text-[var(--accent-solid)]" : "text-[var(--text-muted)]"}`} />
                <div className="min-w-0 flex-1">
                  <div className={`truncate text-[13px] leading-tight ${isActive ? "font-semibold" : "font-medium"}`}>
                    {item.label}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                    {item.sublabel}
                  </div>
                </div>
                {item.key === "fraud" && (overview?.kpis.open_fraud_alerts ?? 0) > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--status-danger-bg)] px-1.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--status-danger)]">
                    {overview?.kpis.open_fraud_alerts}
                  </span>
                )}
                {item.key === "webhooks" && (overview?.kpis.webhook_dlq_count ?? 0) > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--status-warn-bg)] px-1.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--status-warn)]">
                    {overview?.kpis.webhook_dlq_count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-[var(--border-subtle)] p-4">
        <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)]">
            <Database className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="truncate">{engineLabel}</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>Lines posted</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {overview?.trial_balance.line_count ?? "—"}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>Reference FX</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              15,850 IDR
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen w-full overflow-x-clip bg-[var(--bg-canvas)]">
      {/* Desktop Sticky Rail */}
      <aside className="hidden w-[236px] shrink-0 border-r border-[var(--border-subtle)] lg:sticky lg:top-0 lg:block lg:h-screen lg:shrink-0">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/30 backdrop-blur-[1px]"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full w-[272px] max-w-[85vw] border-r border-[var(--border-subtle)] shadow-xl">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Status Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display truncate text-[16px] font-semibold text-[var(--text-primary)]">
                {activeNav.label}
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Trial Balance Proof Pill */}
            <div
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium sm:inline-flex ${
                balanced
                  ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                  : "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
              }`}
            >
              {balanced ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="font-mono tabular-nums">
                {balanced ? `Balanced · Δ ${formatMoneyFromCents(0, currency)}` : `Drift Δ ${formatMoneyFromCents(deltaCents, currency)}`}
              </span>
            </div>

            {/* Rate-Limit Headroom Pill */}
            <div className="hidden items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] md:inline-flex">
              <Activity className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span className="font-mono tabular-nums">
                {rlRemaining}/{rlLimit} req
              </span>
            </div>

            {/* Currency Toggle */}
            <div
              className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
              role="group"
              aria-label="Display currency"
            >
              {(["USD", "IDR"] as DisplayCurrency[]).map((c) => {
                const active = currency === c;
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => onToggleCurrency(c)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
