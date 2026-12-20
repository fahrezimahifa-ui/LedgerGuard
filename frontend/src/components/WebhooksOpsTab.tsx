"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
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
      <div className="space-y-5" aria-busy="true">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="skeleton h-48" />
          <div className="skeleton h-48" />
        </div>
        <div className="skeleton h-72" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="font-display text-[15px] font-semibold">Webhook ops unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
        <button type="button" onClick={loadData} className="btn-secondary inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium">
          <RefreshCw className="h-4 w-4" />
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

  return (
    <div className="space-y-5">
      {/* Endpoint Controls + Rate-Limit Burst Lab */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="card-surface p-5 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3.5">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                Downstream Webhook Endpoints
              </h2>
              <p className="text-[12px] text-[var(--text-muted)]">
                Switch an endpoint to 503 Outage to trigger exponential retries and DLQ capture, then recover and replay.
              </p>
            </div>
            <button
              type="button"
              disabled={dispatching}
              onClick={handleDispatch}
              className="btn-primary inline-flex min-h-[38px] items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-semibold"
            >
              {dispatching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Dispatch test event
            </button>
          </div>

          <div className="mt-4 space-y-3">
            {endpoints.map((ep) => (
              <div
                key={ep.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--text-primary)]">{ep.name}</div>
                  <div className="font-mono text-[11px] text-[var(--text-muted)]">
                    {ep.url} · secret {ep.secret_preview}
                  </div>
                </div>
                <div className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                  {(["OK", "FAIL_503", "TIMEOUT"] as const).map((mode) => {
                    const active = ep.simulated_mode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={busyId === ep.id}
                        onClick={() => handleModeChange(ep.id, mode)}
                        className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                          active
                            ? mode === "OK"
                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                              : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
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

        {/* Sliding-Window Rate Limiter Lab */}
        <div className="card-surface p-5 xl:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                Sliding-Window Rate Limiter
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Probe cap: <span className="font-mono font-medium text-[var(--text-primary)]">10 req / 15s</span> (Redis Lua / atomic sliding window).
              </p>
            </div>
            <Activity className="h-4 w-4 shrink-0 text-[var(--accent-solid)]" />
          </div>

          <button
            type="button"
            disabled={bursting}
            onClick={handleBurst}
            className="btn-secondary mt-4 inline-flex min-h-[40px] w-full items-center justify-center gap-2 px-4 py-2 text-[13px] font-semibold"
          >
            {bursting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Activity className="h-4 w-4 text-[var(--accent-solid)]" />}
            {bursting ? "Sending 15 concurrent probes…" : "Fire 15-request burst"}
          </button>

          {burstResults.length > 0 && (
            <div className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[var(--status-ok)]">{okCount} allowed (200 OK)</span>
                <span className="font-medium text-[var(--status-danger)]">{blockedCount} throttled (429)</span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {burstResults.map((b) => (
                  <div
                    key={b.idx}
                    className={`rounded-md border px-2 py-1.5 text-center font-mono text-[11px] font-semibold tabular-nums ${
                      b.status === 200
                        ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                        : "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                    }`}
                  >
                    #{b.idx} · {b.status}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Webhook Delivery & DLQ Log */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Delivery Log &amp; Dead-Letter Queue (DLQ)
          </h2>
          <div className="flex items-center gap-1.5" role="group" aria-label="Filter webhook deliveries">
            {(["ALL", "DLQ", "DELIVERED"] as const).map((st) => {
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--text-primary)] text-white"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {st === "ALL" ? "All" : st === "DLQ" ? "DLQ" : "Delivered"}
                </button>
              );
            })}
          </div>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold text-[var(--text-muted)]">
                <th className="px-5 py-2.5">Delivery</th>
                <th className="px-3 py-2.5">Endpoint &amp; Event</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-center">Attempts</th>
                <th className="px-3 py-2.5">HMAC Signature</th>
                <th className="px-5 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredDeliveries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-[13px] text-[var(--text-muted)]">
                    No webhook deliveries match the selected status filter.
                  </td>
                </tr>
              ) : (
              filteredDeliveries.map((d) => (
                <tr key={d.id} className="hover:bg-[var(--bg-canvas)]">
                  <td className="px-5 py-3">
                    <div className="font-mono text-[12px] font-medium text-[var(--text-primary)]">{d.id}</div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)]">{formatShortTime(d.created_at)}</div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">{d.endpoint_name}</div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)]">{d.event_type}</div>
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        d.status === "DELIVERED"
                          ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                          : d.status === "DLQ"
                          ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      }`}
                    >
                      {d.status} {d.last_http_status ? `(${d.last_http_status})` : ""}
                    </span>
                    {d.last_error && (
                      <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-[var(--status-danger)]">
                        {d.last_error}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 text-center font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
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
                      className="max-w-[180px] truncate font-mono text-[11px] text-[var(--accent-solid)] hover:underline"
                      title="Load into HMAC verifier below"
                    >
                      {d.signature_header.slice(0, 26)}…
                    </button>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => handleReplay(d.id)}
                      className="btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold"
                    >
                      {busyId === d.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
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

      {/* Interactive HMAC-SHA256 Signature Verifier */}
      <section className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              HMAC-SHA256 Payload Verifier
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Edit a single character in the JSON payload below and re-verify to confirm constant-time tamper detection.
            </p>
          </div>
          <button
            type="button"
            disabled={verifying}
            onClick={handleVerify}
            className="btn-primary inline-flex min-h-[38px] items-center gap-1.5 px-4 py-1.5 text-[12px] font-semibold"
          >
            <ShieldCheck className="h-4 w-4" />
            Verify signature
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div>
            <label htmlFor="hmac-payload" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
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
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--text-primary)]"
            />
          </div>
          <div className="space-y-3">
            <div>
              <label htmlFor="hmac-sig" className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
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
                className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 font-mono text-[11px] text-[var(--text-primary)]"
              />
            </div>

            {verifyResult && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-[12px] font-medium ${
                  verifyResult.valid
                    ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    : "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                }`}
              >
                {verifyResult.valid ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <ShieldX className="h-4 w-4 shrink-0" />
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
