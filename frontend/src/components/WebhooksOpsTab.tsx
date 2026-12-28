"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import {
  API_BASE,
  apiFetch,
  type WebhookDeliveryItem,
  type WebhookEndpointItem,
} from "@/lib/api";
import { formatShortTime } from "@/lib/format";

interface WebhooksOpsTabProps {
  onRefreshAll: () => Promise<void>;
}

interface BurstResultItem {
  idx: number;
  status: number;
  remaining: string;
}

export default function WebhooksOpsTab({ onRefreshAll }: WebhooksOpsTabProps) {
  const [endpoints, setEndpoints] = useState<WebhookEndpointItem[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<"ALL" | "DLQ" | "DELIVERED">("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dispatching, setDispatching] = useState(false);

  // HMAC verifier state
  const [verifyEndpointId, setVerifyEndpointId] = useState<string>("");
  const [verifyPayload, setVerifyPayload] = useState<string>("");
  const [verifySig, setVerifySig] = useState<string>("");
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; reason: string } | null>(null);
  const [verifying, setVerifying] = useState(false);

  // Rate limit burst state
  const [bursting, setBursting] = useState(false);
  const [burstResults, setBurstResults] = useState<BurstResultItem[]>([]);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [epRes, delRes] = await Promise.all([
        apiFetch<{ endpoints: WebhookEndpointItem[] }>("/api/webhooks/endpoints"),
        apiFetch<{ deliveries: WebhookDeliveryItem[] }>("/api/webhooks/deliveries?limit=20"),
      ]);
      setEndpoints(epRes.endpoints);
      setDeliveries(delRes.deliveries);
      if (delRes.deliveries.length > 0 && !verifyPayload) {
        const first = delRes.deliveries[0];
        setVerifyEndpointId(first.endpoint_id);
        setVerifyPayload(first.payload_json);
        setVerifySig(first.signature_header);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load webhook operations.");
    } finally {
      setLoading(false);
    }
  }, [verifyPayload]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleModeChange = async (endpointId: string, mode: "OK" | "FAIL_503" | "TIMEOUT") => {
    setBusyId(endpointId);
    try {
      await apiFetch(`/api/webhooks/endpoints/${endpointId}`, {
        method: "PATCH",
        body: JSON.stringify({ simulated_mode: mode }),
      });
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  const handleDispatch = async () => {
    setDispatching(true);
    try {
      await apiFetch("/api/webhooks/dispatch", {
        method: "POST",
        body: JSON.stringify({
          event_type: "transfer.posted",
          message: "Manual verification event dispatched from LedgerGuard console",
        }),
      });
      await Promise.all([loadData(), onRefreshAll()]);
    } finally {
      setDispatching(false);
    }
  };

  const handleReplay = async (deliveryId: string) => {
    setBusyId(deliveryId);
    try {
      await apiFetch(`/api/webhooks/deliveries/${deliveryId}/replay`, { method: "POST" });
      await Promise.all([loadData(), onRefreshAll()]);
    } finally {
      setBusyId(null);
    }
  };

  const handleVerify = async () => {
    if (!verifyEndpointId) return;
    setVerifying(true);
    try {
      const res = await apiFetch<{ valid: boolean; reason: string }>("/api/webhooks/verify-signature", {
        method: "POST",
        body: JSON.stringify({
          endpoint_id: verifyEndpointId,
          payload_json: verifyPayload,
          signature_header: verifySig,
        }),
      });
      setVerifyResult(res);
    } finally {
      setVerifying(false);
    }
  };

  const handleBurst = async () => {
    setBursting(true);
    setBurstResults([]);
    try {
      const calls = Array.from({ length: 15 }, async (_, i) => {
        const res = await fetch(`${API_BASE}/api/rate-limit/probe`, { method: "POST" });
        return {
          idx: i + 1,
          status: res.status,
          remaining: res.headers.get("X-RateLimit-Remaining") ?? "0",
        };
      });
      const results = await Promise.all(calls);
      setBurstResults(results);
    } finally {
      setBursting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          <div className="skeleton h-[230px] xl:col-span-7" />
          <div className="skeleton h-[230px] xl:col-span-5" />
        </div>
        <div className="skeleton h-[320px]" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
          <h2 className="text-[15px] font-medium">Webhook ops unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button
          type="button"
          onClick={loadData}
          className="btn-secondary inline-flex h-10 items-center gap-2 px-4 text-[13px] font-medium"
        >
          <RefreshCw className="h-4 w-4" strokeWidth={1.7} />
          Retry
        </button>
      </div>
    );
  }

  const okCount = burstResults.filter((b) => b.status === 200).length;
  const blockedCount = burstResults.filter((b) => b.status === 429).length;
  const filteredDeliveries = deliveries.filter((d) =>
    statusFilter === "ALL" ? true : d.status === statusFilter
  );

  // 15 visual probe slots: live results after burst, or pre-burst window preview (10 OK + 5 cap zone)
  const probeSlots = Array.from({ length: 15 }, (_, i) => {
    const live = burstResults[i];
    if (live) {
      return { idx: i + 1, state: live.status === 200 ? "ok" : "blocked", code: String(live.status) };
    }
    return { idx: i + 1, state: i < 10 ? "ready" : "cap-zone", code: i < 10 ? "OK" : "429" };
  });

  return (
    <div className="space-y-4">
      {/* Balanced Asymmetric Top Controls (eliminates empty white space on right card) */}
      <section className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        {/* Left: Downstream Webhook Endpoints (clean hairline list, zero nested cards) */}
        <div className="card-surface p-6 xl:col-span-7">
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                Downstream webhook endpoints
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Toggle 503 or Timeout to trigger retries and DLQ capture, then replay.
              </p>
            </div>
            <button
              type="button"
              disabled={dispatching}
              onClick={handleDispatch}
              className="btn-primary inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 px-3.5 py-1.5 text-[12.5px] font-medium"
            >
              {dispatching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" strokeWidth={1.8} />
              )}
              Dispatch test event
            </button>
          </div>

          <div className="divide-y divide-[var(--border-subtle)]">
            {endpoints.map((ep) => (
              <div
                key={ep.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-4 last:pb-0"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        ep.simulated_mode === "OK" ? "bg-emerald-500" : "bg-rose-500"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      {ep.name}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11.5px] text-[var(--text-muted)]">
                    {ep.url} <span className="text-[var(--text-secondary)]">({ep.secret_preview})</span>
                  </div>
                </div>

                <div
                  className="inline-flex items-center gap-0.5 rounded-[8px] bg-[var(--bg-well)] p-0.5"
                  role="group"
                  aria-label={`Simulation mode for ${ep.name}`}
                >
                  {(["OK", "FAIL_503", "TIMEOUT"] as const).map((mode) => {
                    const active = ep.simulated_mode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={busyId === ep.id}
                        onClick={() => handleModeChange(ep.id, mode)}
                        className={`tap-press rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium cursor-pointer ${
                          active
                            ? mode === "OK"
                              ? "bg-white text-[var(--status-ok)] shadow-2xs"
                              : "bg-white text-[var(--status-danger)] shadow-2xs"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {mode === "OK" ? "200 OK" : mode === "FAIL_503" ? "503" : "Timeout"}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Sliding-Window Rate Limiter with Live 15-Slot Window Gauge */}
        <div className="card-surface flex flex-col justify-between p-6 xl:col-span-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                  Sliding-window rate limiter
                </h2>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  Atomic probe window capped at{" "}
                  <span className="font-medium text-[var(--text-primary)] tabular-nums">10 req / 15s</span>.
                </p>
              </div>
              <Activity className="h-4 w-4 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
            </div>

            {/* 15-Slot Request Window Visualizer (eliminates dead whitespace before burst) */}
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between text-[11.5px]">
                {burstResults.length > 0 ? (
                  <>
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--status-ok)] tabular-nums">
                      <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                      {okCount} allowed (200)
                    </span>
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--status-danger)] tabular-nums">
                      <ShieldX className="h-3.5 w-3.5" strokeWidth={1.8} />
                      {blockedCount} throttled (429)
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[var(--text-secondary)]">Slots 1–10 allowed</span>
                    <span className="text-[var(--text-muted)]">Slots 11–15 throttled (429)</span>
                  </>
                )}
              </div>

              <div
                key={burstResults.length > 0 ? "live-burst" : "preview-burst"}
                className={`${burstResults.length > 0 ? "panel-enter " : ""}grid grid-cols-3 gap-1.5 sm:grid-cols-5`}
              >
                {probeSlots.map((slot) => (
                  <div
                    key={slot.idx}
                    className={`flex items-center justify-between gap-1 rounded-[6px] px-2.5 py-1.5 text-[11px] font-medium tabular-nums ${
                      slot.state === "ok"
                        ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                        : slot.state === "blocked"
                        ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                        : slot.state === "ready"
                        ? "bg-[var(--bg-well)] text-[var(--text-secondary)]"
                        : "border border-dashed border-slate-300 bg-white text-[var(--text-muted)]"
                    }`}
                  >
                    <span>#{slot.idx}</span>
                    <span className="font-mono text-[10.5px]">{slot.code}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={bursting}
            onClick={handleBurst}
            className="btn-secondary mt-4 inline-flex min-h-[40px] w-full items-center justify-center gap-2 px-4 py-2 text-[13px] font-medium"
          >
            {bursting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.8} />
            )}
            {bursting ? "Sending 15 concurrent probes…" : "Fire 15-request burst"}
          </button>
        </div>
      </section>

      {/* Delivery Log & DLQ Table */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
          <div className="flex items-center gap-3">
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Delivery log &amp; DLQ
            </h2>
            <span className="hidden h-3.5 w-px bg-[var(--border-strong)] sm:inline-block" aria-hidden="true" />
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
              {filteredDeliveries.length} deliveries
            </span>
          </div>

          <div
            className="inline-flex items-center gap-1 rounded-[8px] bg-[var(--bg-well)] p-1"
            role="group"
            aria-label="Filter webhook deliveries"
          >
            {(["ALL", "DLQ", "DELIVERED"] as const).map((st) => {
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`tap-press rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium cursor-pointer ${
                    active
                      ? "bg-white text-[var(--text-primary)] shadow-2xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {st === "ALL" ? "All" : st === "DLQ" ? "DLQ" : "Delivered"}
                </button>
              );
            })}
          </div>
        </div>

        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-well)]/60 text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="px-6 py-3">Delivery</th>
                <th className="px-3 py-3">Endpoint &amp; event</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Attempts</th>
                <th className="px-3 py-3">HMAC signature</th>
                <th className="px-6 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredDeliveries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-[13px] text-[var(--text-muted)]">
                    No webhook deliveries match this status filter.
                  </td>
                </tr>
              ) : (
                filteredDeliveries.map((d) => (
                  <tr key={d.id} className="hover:bg-[var(--bg-well)]/50">
                    <td className="px-6 py-3">
                      <div className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {d.id}
                      </div>
                      <div className="text-[11.5px] tabular-nums text-[var(--text-muted)]">
                        {formatShortTime(d.created_at)}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        {d.endpoint_name}
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-muted)]">{d.event_type}</div>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`status-tag ${
                          d.status === "DELIVERED"
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : d.status === "DLQ"
                            ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                      >
                        {d.status === "DELIVERED" ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        ) : d.status === "DLQ" ? (
                          <ShieldX className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        ) : (
                          <Clock className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                        )}
                        {d.status === "DELIVERED" ? "Delivered" : d.status}{" "}
                        {d.last_http_status ? `(${d.last_http_status})` : ""}
                      </span>
                      {d.last_error && (
                        <div className="mt-1 max-w-[210px] truncate text-[11px] text-[var(--status-danger)]">
                          {d.last_error}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right text-[12.5px] tabular-nums text-[var(--text-secondary)]">
                      {d.attempts}/{d.max_attempts}
                    </td>
                    <td className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => {
                          setVerifyEndpointId(d.endpoint_id);
                          setVerifyPayload(d.payload_json);
                          setVerifySig(d.signature_header);
                          setVerifyResult(null);
                        }}
                        className="max-w-[190px] truncate font-mono text-[11.5px] text-[var(--accent-cobalt)] hover:underline cursor-pointer"
                        title="Load into HMAC verifier below"
                      >
                        {d.signature_header.slice(0, 26)}…
                      </button>
                    </td>
                    <td className="px-6 py-3 text-right">
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => handleReplay(d.id)}
                        className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-medium"
                      >
                        {busyId === d.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.7} />
                        )}
                        Replay
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive HMAC-SHA256 Payload Verifier */}
      <section className="card-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              HMAC-SHA256 payload verifier
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Edit a single character in the JSON payload below and re-verify to test constant-time tamper detection.
            </p>
          </div>
          <button
            type="button"
            disabled={verifying}
            onClick={handleVerify}
            className="btn-primary inline-flex min-h-[38px] items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium"
          >
            <ShieldCheck className="h-4 w-4" strokeWidth={1.75} />
            Verify signature
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <label htmlFor="hmac-payload" className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              Raw JSON payload
            </label>
            <textarea
              id="hmac-payload"
              rows={4}
              value={verifyPayload}
              onChange={(e) => {
                setVerifyPayload(e.target.value);
                setVerifyResult(null);
              }}
              className="w-full rounded-[10px] bg-[var(--bg-code)] p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100 focus:outline-none"
            />
          </div>
          <div className="space-y-3">
            <div>
              <label htmlFor="hmac-sig" className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                X-LedgerGuard-Signature header
              </label>
              <input
                id="hmac-sig"
                type="text"
                value={verifySig}
                onChange={(e) => {
                  setVerifySig(e.target.value);
                  setVerifyResult(null);
                }}
                className="h-10 w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-well)] px-3 font-mono text-[11.5px] text-[var(--text-primary)]"
              />
            </div>

            {verifyResult && (
              <div
                className={`panel-enter flex items-center gap-2 rounded-[10px] px-3.5 py-3 text-[12.5px] font-medium ${
                  verifyResult.valid
                    ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                }`}
              >
                {verifyResult.valid ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                ) : (
                  <ShieldX className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                )}
                <span>{verifyResult.reason}</span>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
