"use client";

import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useRef, useState } from "react";
import CommandPalette from "@/components/CommandPalette";
import LabDrawer from "@/components/LabDrawer";
import OverviewLedgerTab from "@/components/OverviewLedgerTab";
import Shell, { type TabKey } from "@/components/Shell";
import ToastHost, { type ToastItem } from "@/components/ToastHost";
import {
  API_BASE,
  type ActorRole,
  apiFetch,
  getActorRole,
  type OverviewResponse,
  setActorRole,
} from "@/lib/api";
import type { DisplayCurrency } from "@/lib/format";

function TabLoadingSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="skeleton h-[180px] lg:col-span-5" />
        <div className="skeleton h-[180px] lg:col-span-7" />
      </div>
      <div className="skeleton h-[340px]" />
    </div>
  );
}

const loadAccounts = () => import("@/components/AccountsGlTab");
const loadFraud = () => import("@/components/FraudGraphTab");
const loadCredit = () => import("@/components/CreditRiskTab");
const loadApprovals = () => import("@/components/ApprovalsHoldsTab");
const loadWebhooks = () => import("@/components/WebhooksOpsTab");
const loadIntegrity = () => import("@/components/IntegrityExportsTab");

const AccountsGlTab = dynamic(loadAccounts, { loading: TabLoadingSkeleton });
const FraudGraphTab = dynamic(loadFraud, { loading: TabLoadingSkeleton });
const CreditRiskTab = dynamic(loadCredit, { loading: TabLoadingSkeleton });
const ApprovalsHoldsTab = dynamic(loadApprovals, { loading: TabLoadingSkeleton });
const WebhooksOpsTab = dynamic(loadWebhooks, { loading: TabLoadingSkeleton });
const IntegrityExportsTab = dynamic(loadIntegrity, { loading: TabLoadingSkeleton });

const VALID_TABS = new Set<string>([
  "overview",
  "accounts",
  "fraud",
  "credit",
  "approvals",
  "webhooks",
  "integrity",
]);

const FINPULSE_URL = (process.env.NEXT_PUBLIC_FINPULSE_URL ?? "").trim();
const RESEARCHOPS_URL = (process.env.NEXT_PUBLIC_RESEARCHOPS_URL ?? "").trim();

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>("overview");
  const [currency, setCurrency] = useState<DisplayCurrency>("USD");
  const [role, setRoleState] = useState<ActorRole>("OPERATOR");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [sseLive, setSseLive] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const urlReadyRef = useRef(false);

  const pushToast = useCallback((tone: ToastItem["tone"], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, tone, message }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await apiFetch<OverviewResponse>("/api/overview");
      setOverview(data);
      setRefreshTick((t) => t + 1);
    } catch {
      // tabs surface errors
    }
  }, []);

  useEffect(() => {
    setRoleState(getActorRole());
    if (typeof window !== "undefined") {
      const t = new URLSearchParams(window.location.search).get("tab") ?? "";
      if (VALID_TABS.has(t)) setActiveTab(t as TabKey);
      urlReadyRef.current = true;
    }
    void refreshOverview();
  }, [refreshOverview]);

  useEffect(() => {
    if (!urlReadyRef.current || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", activeTab);
    window.history.replaceState(null, "", url.pathname + url.search);
  }, [activeTab]);

  // Global Cmd+K / Ctrl+K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Real-time SSE connection for live updates
  useEffect(() => {
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;
    const es = new EventSource(`${API_BASE}/api/stream`);
    es.addEventListener("connected", () => setSseLive(true));
    const onEvt = () => void refreshOverview();
    ["transfer.posted", "hold.created", "hold.resolved", "approval.updated", "fraud.case_updated", "account.frozen", "credit.originated"].forEach(
      (name) => es.addEventListener(name, onEvt)
    );
    es.onerror = () => setSseLive(false);
    return () => {
      es.close();
      setSseLive(false);
    };
  }, [refreshOverview]);

  const handleChangeRole = (next: ActorRole) => {
    setActorRole(next);
    setRoleState(next);
    pushToast("info", `Switched demo role to ${next.replace("_", " ").toLowerCase()}.`);
  };

  const preloadTab = useCallback((tab: TabKey) => {
    if (tab === "accounts") void loadAccounts();
    else if (tab === "fraud") void loadFraud();
    else if (tab === "credit") void loadCredit();
    else if (tab === "approvals") void loadApprovals();
    else if (tab === "webhooks") void loadWebhooks();
    else if (tab === "integrity") void loadIntegrity();
  }, []);

  const fxRate = overview?.fx_usd_idr ?? 15850;

  return (
    <>
      <Shell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onPrefetchTab={preloadTab}
        currency={currency}
        onToggleCurrency={setCurrency}
        role={role}
        onChangeRole={handleChangeRole}
        sseLive={sseLive}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenLab={() => setLabOpen(true)}
        overview={overview}
      >
        {activeTab === "overview" && (
          <OverviewLedgerTab
            overview={overview}
            currency={currency}
            onRefreshAll={refreshOverview}
            onJumpTab={setActiveTab}
            onOpenLab={() => setLabOpen(true)}
            onNotify={pushToast}
            refreshTick={refreshTick}
          />
        )}
        {activeTab === "accounts" && (
          <AccountsGlTab
            currency={currency}
            fxRate={fxRate}
            role={role}
            onRefreshAll={refreshOverview}
            onNotify={pushToast}
          />
        )}
        {activeTab === "fraud" && (
          <FraudGraphTab
            currency={currency}
            fxRate={fxRate}
            role={role}
            onRefreshAll={refreshOverview}
            onNotify={pushToast}
          />
        )}
        {activeTab === "credit" && (
          <CreditRiskTab
            currency={currency}
            fxRate={fxRate}
            onRefreshAll={refreshOverview}
            onNotify={pushToast}
          />
        )}
        {activeTab === "approvals" && (
          <ApprovalsHoldsTab
            currency={currency}
            fxRate={fxRate}
            role={role}
            onRefreshAll={refreshOverview}
            onNotify={pushToast}
          />
        )}
        {activeTab === "webhooks" && (
          <WebhooksOpsTab onRefreshAll={refreshOverview} onNotify={pushToast} />
        )}
        {activeTab === "integrity" && (
          <IntegrityExportsTab overview={overview} currency={currency} />
        )}
      </Shell>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelectTab={setActiveTab}
        onOpenLab={() => setLabOpen(true)}
        onRefresh={() => void refreshOverview()}
        finpulseUrl={FINPULSE_URL || undefined}
        researchOpsUrl={RESEARCHOPS_URL || undefined}
      />

      <LabDrawer
        open={labOpen}
        onClose={() => setLabOpen(false)}
        onAfterMutate={refreshOverview}
        onNotify={pushToast}
      />

      <ToastHost toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((x) => x.id !== id))} />
    </>
  );
}
