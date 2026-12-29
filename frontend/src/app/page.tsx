"use client";

import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useState } from "react";
import Shell, { type TabKey } from "@/components/Shell";
import OverviewLedgerTab from "@/components/OverviewLedgerTab";
import { apiFetch, type OverviewResponse } from "@/lib/api";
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

const loadFraud = () => import("@/components/FraudGraphTab");
const loadCredit = () => import("@/components/CreditRiskTab");
const loadWebhooks = () => import("@/components/WebhooksOpsTab");
const loadIntegrity = () => import("@/components/IntegrityExportsTab");

const FraudGraphTab = dynamic(loadFraud, { loading: TabLoadingSkeleton });
const CreditRiskTab = dynamic(loadCredit, { loading: TabLoadingSkeleton });
const WebhooksOpsTab = dynamic(loadWebhooks, { loading: TabLoadingSkeleton });
const IntegrityExportsTab = dynamic(loadIntegrity, { loading: TabLoadingSkeleton });

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>("overview");
  const [currency, setCurrency] = useState<DisplayCurrency>("USD");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await apiFetch<OverviewResponse>("/api/overview");
      setOverview(data);
    } catch {
      // Individual tabs render explicit error/retry states if backend is unreachable
    }
  }, []);

  const preloadTab = useCallback((tab: TabKey) => {
    if (tab === "fraud") void loadFraud();
    else if (tab === "credit") void loadCredit();
    else if (tab === "webhooks") void loadWebhooks();
    else if (tab === "integrity") void loadIntegrity();
  }, []);

  useEffect(() => {
    refreshOverview();
  }, [refreshOverview]);

  const fxRate = overview?.fx_usd_idr ?? 15850;

  return (
    <Shell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onPrefetchTab={preloadTab}
      currency={currency}
      onToggleCurrency={setCurrency}
      overview={overview}
    >
      {activeTab === "overview" && (
        <OverviewLedgerTab
          overview={overview}
          currency={currency}
          onRefreshAll={refreshOverview}
        />
      )}
      {activeTab === "fraud" && (
        <FraudGraphTab
          currency={currency}
          fxRate={fxRate}
          onRefreshAll={refreshOverview}
        />
      )}
      {activeTab === "credit" && (
        <CreditRiskTab currency={currency} fxRate={fxRate} />
      )}
      {activeTab === "webhooks" && (
        <WebhooksOpsTab onRefreshAll={refreshOverview} />
      )}
      {activeTab === "integrity" && (
        <IntegrityExportsTab overview={overview} currency={currency} />
      )}
    </Shell>
  );
}
