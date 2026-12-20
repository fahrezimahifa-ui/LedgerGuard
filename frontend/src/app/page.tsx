"use client";

import React, { useCallback, useEffect, useState } from "react";
import Shell, { type TabKey } from "@/components/Shell";
import OverviewLedgerTab from "@/components/OverviewLedgerTab";
import FraudGraphTab from "@/components/FraudGraphTab";
import CreditRiskTab from "@/components/CreditRiskTab";
import WebhooksOpsTab from "@/components/WebhooksOpsTab";
import IntegrityExportsTab from "@/components/IntegrityExportsTab";
import { apiFetch, type OverviewResponse } from "@/lib/api";
import type { DisplayCurrency } from "@/lib/format";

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

  useEffect(() => {
    refreshOverview();
  }, [refreshOverview]);

  const fxRate = overview?.fx_usd_idr ?? 15850;

  return (
    <Shell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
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
