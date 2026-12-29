"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ClipboardCheck,
  FileSpreadsheet,
  FlaskConical,
  GitFork,
  Landmark,
  Layers,
  Menu,
  Scale,
  Search,
  ShieldAlert,
  Webhook,
  X,
} from "lucide-react";
import type { ActorRole, OverviewResponse } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents } from "@/lib/format";
import SegmentedControl from "@/components/SegmentedControl";
import { useSlidingNavIndicator } from "@/components/MotionPrimitives";

export type TabKey =
  | "overview"
  | "accounts"
  | "fraud"
  | "credit"
  | "approvals"
  | "webhooks"
  | "integrity";

const CURRENCY_OPTIONS = [
  { id: "USD", label: "USD" },
  { id: "IDR", label: "IDR" },
] as const;

interface ShellProps {
  activeTab: TabKey;
  onSelectTab: (tab: TabKey) => void;
  onPrefetchTab?: (tab: TabKey) => void;
  currency: DisplayCurrency;
  onToggleCurrency: (c: DisplayCurrency) => void;
  role: ActorRole;
  onChangeRole: (r: ActorRole) => void;
  sseLive: boolean;
  onOpenPalette: () => void;
  onOpenLab: () => void;
  overview: OverviewResponse | null;
  children: React.ReactNode;
}

interface NavItem {
  key: TabKey;
  label: string;
  section: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const OVERVIEW_ITEM: NavItem = {
  key: "overview",
  label: "Overview",
  section: "Ledger",
  icon: Layers,
};

const NAV_GROUPS: Array<{
  id: "ledger" | "risk" | "ops";
  title: string;
  items: NavItem[];
}> = [
  {
    id: "ledger",
    title: "Accounts",
    items: [{ key: "accounts", label: "Accounts & GL", section: "Accounts", icon: Landmark }],
  },
  {
    id: "risk",
    title: "Risk & compliance",
    items: [
      { key: "fraud", label: "Fraud graph", section: "Risk & compliance", icon: GitFork },
      { key: "credit", label: "Basel credit risk", section: "Risk & compliance", icon: Scale },
      { key: "approvals", label: "Approvals & holds", section: "Risk & compliance", icon: ClipboardCheck },
    ],
  },
  {
    id: "ops",
    title: "Operations",
    items: [
      { key: "webhooks", label: "Webhooks & limits", section: "Operations", icon: Webhook },
      { key: "integrity", label: "Integrity & exports", section: "Operations", icon: FileSpreadsheet },
    ],
  },
];

export const ALL_LEDGER_ITEMS: NavItem[] = [OVERVIEW_ITEM, ...NAV_GROUPS.flatMap((g) => g.items)];

function BrandMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
      <rect width="24" height="24" rx="7" fill="#0F172A" />
      <path
        d="M6.75 9.25L12 6.25L17.25 9.25V14.75L12 17.75L6.75 14.75V9.25Z"
        stroke="#FFFFFF"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M9.75 12H14.25M12 9.75V14.25" stroke="#60A5FA" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

export default function Shell({
  activeTab,
  onSelectTab,
  onPrefetchTab,
  currency,
  onToggleCurrency,
  role,
  onChangeRole,
  sseLive,
  onOpenPalette,
  onOpenLab,
  overview,
  children,
}: ShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<"ledger" | "risk" | "ops", boolean>>({
    ledger: true,
    risk: true,
    ops: true,
  });
  const desktopNavRef = useRef<HTMLElement | null>(null);
  const navIndicator = useSlidingNavIndicator(
    desktopNavRef,
    `${activeTab}-${collapsed}-${openGroups.ledger}-${openGroups.risk}-${openGroups.ops}`
  );

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const balanced = overview?.trial_balance.balanced ?? true;
  const deltaCents = overview?.trial_balance.delta_cents ?? 0;
  const engineLabel =
    overview?.db_dialect === "postgresql"
      ? overview?.rate_limit.backend === "redis-lua"
        ? "PostgreSQL + Redis"
        : "PostgreSQL"
      : "SQLite WAL";
  const openFraudCount = overview?.kpis.open_fraud_alerts ?? 0;
  const dlqCount = overview?.kpis.webhook_dlq_count ?? 0;
  const queueBadgeCount =
    (overview?.kpis.active_holds_count ?? 0) + (overview?.kpis.pending_approvals_count ?? 0);

  const activeNav = ALL_LEDGER_ITEMS.find((n) => n.key === activeTab) ?? OVERVIEW_ITEM;

  const getBadge = (key: TabKey) => {
    if (key === "fraud" && openFraudCount > 0) return openFraudCount;
    if (key === "approvals" && queueBadgeCount > 0) return queueBadgeCount;
    if (key === "webhooks" && dlqCount > 0) return dlqCount;
    return null;
  };

  const renderNavButton = (item: NavItem, isMobile: boolean, isTreeChild = false) => {
    const Icon = item.icon;
    const isActive = item.key === activeTab;
    const badge = getBadge(item.key);
    const isCompact = collapsed && !isMobile;

    return (
      <button
        key={item.key}
        type="button"
        data-tab={item.key}
        data-nav-active={!isMobile && isActive ? "true" : undefined}
        title={isCompact ? item.label : undefined}
        onMouseEnter={() => onPrefetchTab?.(item.key)}
        onFocus={() => onPrefetchTab?.(item.key)}
        onClick={() => {
          onSelectTab(item.key);
          setDrawerOpen(false);
        }}
        aria-current={isActive ? "page" : undefined}
        className={`tap-press group relative z-10 flex w-full items-center rounded-[8px] text-[13px] cursor-pointer ${
          isMobile ? "min-h-[42px]" : "h-8.5"
        } ${
          isCompact
            ? "justify-center px-0"
            : isTreeChild
            ? "justify-between pl-3 pr-2.5"
            : "justify-between px-2.5"
        } ${
          isActive
            ? isMobile
              ? "bg-white text-[var(--text-primary)] font-medium shadow-[var(--shadow-nav-pill)] ring-1 ring-slate-900/[0.06]"
              : "text-[var(--text-primary)] font-medium"
            : "text-[var(--text-secondary)] font-normal hover:bg-slate-900/[0.04] hover:text-[var(--text-primary)]"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon
            className={`h-4 w-4 shrink-0 ${
              isActive
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
            }`}
            strokeWidth={1.65}
          />
          {!isCompact && <span className="truncate">{item.label}</span>}
        </span>
        {!isCompact && badge !== null && (
          <span
            className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-medium tabular-nums ${
              isActive
                ? "bg-[#0F172A] text-white"
                : "bg-slate-200/80 text-[var(--text-primary)]"
            }`}
          >
            {badge}
          </span>
        )}
      </button>
    );
  };

  const renderSidebarContent = (isMobile = false) => {
    const isCompact = collapsed && !isMobile;
    return (
      <div className="flex h-full flex-col justify-between bg-[var(--bg-sidebar)]">
        <div className="flex min-h-0 flex-1 flex-col">
          <div className={`flex h-14 shrink-0 items-center ${isCompact ? "justify-center px-2" : "justify-between px-4"}`}>
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandMark />
              {!isCompact && (
                <span className="truncate text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                  LedgerGuard
                </span>
              )}
            </div>
            {isMobile ? (
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-10 w-10 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-slate-900/[0.05]"
              >
                <X className="h-4.5 w-4.5" strokeWidth={1.75} />
              </button>
            ) : (
              !isCompact && (
                <button
                  type="button"
                  onClick={() => setCollapsed(true)}
                  aria-label="Collapse sidebar"
                  className="tap-press flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-white text-[var(--text-muted)] shadow-2xs hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronsLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )
            )}
          </div>

          {isCompact && !isMobile && (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                aria-label="Expand sidebar"
                className="tap-press flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-white text-[var(--text-muted)] shadow-2xs hover:text-[var(--text-primary)] cursor-pointer"
              >
                <ChevronsRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>
          )}

          <nav
            ref={!isMobile ? desktopNavRef : undefined}
            className={`relative flex flex-1 flex-col overflow-y-auto ${isCompact ? "px-2.5 py-2 gap-2" : "px-3 py-2 gap-3.5"}`}
            aria-label="Primary console navigation"
          >
            {!isMobile && navIndicator.height > 0 && (
              <span
                aria-hidden="true"
                data-ready={navIndicator.ready ? "true" : "false"}
                className="nav-indicator pointer-events-none absolute top-0 left-0 z-0 rounded-[8px] bg-white shadow-[var(--shadow-nav-pill)] ring-1 ring-slate-900/[0.06]"
                style={{
                  width: `${navIndicator.width}px`,
                  height: `${navIndicator.height}px`,
                  transform: `translate3d(${navIndicator.left}px, ${navIndicator.top}px, 0)`,
                }}
              />
            )}
            <div>{renderNavButton(OVERVIEW_ITEM, isMobile, false)}</div>
            {NAV_GROUPS.map((group) => {
              const isOpen = openGroups[group.id];
              if (isCompact) {
                return (
                  <div key={group.id} className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                    {group.items.map((item) => renderNavButton(item, isMobile, false))}
                  </div>
                );
              }
              return (
                <div key={group.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setOpenGroups((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
                    aria-expanded={isOpen}
                    className="tap-press flex w-full items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span>{group.title}</span>
                    <ChevronDown
                      className={`chevron-rot h-3 w-3 opacity-70 ${isOpen ? "rotate-0" : "-rotate-90"}`}
                      strokeWidth={1.8}
                    />
                  </button>
                  <div className="collapse-grid" data-open={isOpen ? "true" : "false"}>
                    <div className="collapse-inner">
                      <div className="ml-3.5 border-l border-slate-900/[0.08] pl-2 py-0.5 space-y-0.5">
                        {group.items.map((item) => renderNavButton(item, isMobile, true))}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-[var(--border-subtle)] px-4 py-3 text-[11.5px] text-[var(--text-muted)]">
          {isCompact ? (
            <div className="flex justify-center" title={engineLabel}>
              <span className={`h-2 w-2 rounded-full ${balanced ? "bg-emerald-500" : "bg-rose-500"}`} />
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-2 text-[var(--text-secondary)]">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${balanced ? "bg-emerald-500" : "bg-rose-500"}`} />
                  <span className="truncate">{engineLabel}</span>
                </span>
                <span className="tabular-nums text-[var(--text-muted)]">
                  {overview?.trial_balance.line_count ?? "—"} lines
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${sseLive ? "bg-emerald-500" : "bg-slate-400"}`} />
                  {sseLive ? "SSE live" : "Polling idle"}
                </span>
                <span className="tabular-nums">15,850 IDR</span>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen w-full overflow-x-clip bg-[var(--bg-canvas)]">
      <div
        className={`sidebar-rail hidden shrink-0 self-stretch border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] lg:block ${
          collapsed ? "w-[68px]" : "w-[238px]"
        }`}
      >
        <aside className="sticky top-0 flex h-[100dvh] flex-col overflow-hidden">
          {renderSidebarContent(false)}
        </aside>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="backdrop-enter fixed inset-0 bg-slate-950/25 backdrop-blur-[1px]" onClick={() => setDrawerOpen(false)} />
          <aside className="drawer-enter relative z-10 h-full w-[264px] max-w-[84vw] border-r border-[var(--border-subtle)] shadow-xl">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 px-4 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="tap-press flex h-10 w-10 -ml-2 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-white lg:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" strokeWidth={1.7} />
            </button>
            <nav key={activeTab} aria-label="Breadcrumb" className="value-swap flex min-w-0 items-center gap-1.5 text-[13px]">
              <span className="hidden text-[var(--text-muted)] lg:inline">{activeNav.section}</span>
              <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/70 lg:inline" strokeWidth={1.7} />
              <h1 className="truncate font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                {activeNav.label}
              </h1>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div
              title={balanced ? `Δ ${formatMoneyFromCents(0, currency)}` : `Drift Δ ${formatMoneyFromCents(deltaCents, currency)}`}
              className={`hidden items-center gap-1.5 text-[12px] xl:inline-flex ${
                balanced ? "text-[var(--status-ok)]" : "text-[var(--status-danger)]"
              }`}
            >
              {balanced ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="h-3.5 w-3.5 shrink-0" />}
              <span className="font-medium">{balanced ? "Balanced" : "Drift"}</span>
            </div>

            {/* Demo RBAC Role Switcher */}
            <select
              value={role}
              onChange={(e) => onChangeRole(e.target.value as ActorRole)}
              aria-label="Simulated RBAC role"
              title="Interactive demo role switcher (X-Actor-Role header)"
              className="hidden h-8 rounded-[7px] border border-[var(--border-subtle)] bg-white px-2 text-[11.5px] font-medium text-[var(--text-secondary)] sm:block"
            >
              <option value="OPERATOR">Role: Operator</option>
              <option value="RISK_ANALYST">Role: Risk Analyst</option>
              <option value="APPROVER">Role: Approver</option>
              <option value="AUDITOR">Role: Auditor</option>
            </select>

            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              className="btn-secondary inline-flex h-8 shrink-0 items-center gap-1.5 px-2 text-[12px] text-[var(--text-secondary)]"
            >
              <Search className="h-3.5 w-3.5" strokeWidth={1.75} />
              <kbd className="hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-well)] px-1 text-[10px] text-[var(--text-muted)] md:inline">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={onOpenLab}
              aria-label="Open Chaos and Stress Lab"
              title="Chaos & simulation lab"
              className="btn-secondary inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-[12px] font-medium text-[var(--text-secondary)]"
            >
              <FlaskConical className="h-3.5 w-3.5 text-[var(--accent-cobalt)]" strokeWidth={1.75} />
              <span className="hidden sm:inline">Lab</span>
            </button>

            <SegmentedControl
              options={CURRENCY_OPTIONS}
              value={currency}
              onChange={onToggleCurrency}
              ariaLabel="Display currency"
              size="xs"
              variant="ink"
            />
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}
