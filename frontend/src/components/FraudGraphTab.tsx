"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, PlusCircle, RefreshCw, ShieldAlert } from "lucide-react";
import { apiFetch, type FraudGraphResponse, type FraudNode } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents, humanizeLabel } from "@/lib/format";

interface FraudGraphTabProps {
  currency: DisplayCurrency;
  fxRate: number;
  onRefreshAll: () => Promise<void>;
}

function shortNodeLabel(id: string): string {
  return id.replace("ACC-", "");
}

export default function FraudGraphTab({ currency, fxRate, onRefreshAll }: FraudGraphTabProps) {
  const [graph, setGraph] = useState<FraudGraphResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [injecting, setInjecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadGraph = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<FraudGraphResponse>("/api/fraud/graph");
      setGraph(res);
      setSelectedId((prev) => {
        if (prev && res.nodes.some((n) => n.id === prev)) return prev;
        const top = [...res.nodes].sort((a, b) => b.risk_score - a.risk_score)[0];
        return top?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load fraud graph.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGraph();
  }, [loadGraph]);

  const handleInjectRing = async () => {
    setInjecting(true);
    setError(null);
    try {
      const res = await apiFetch<{ graph: FraudGraphResponse }>("/api/fraud/simulate-ring", {
        method: "POST",
      });
      setGraph(res.graph);
      setSelectedId("ACC-MULE-A");
      await onRefreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not simulate circular ring.");
    } finally {
      setInjecting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-5" aria-busy="true">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-24" />
          ))}
        </div>
        <div className="skeleton h-[460px]" />
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="font-display text-[15px] font-semibold">Fraud graph unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error || "No graph response."}</p>
        <button type="button" onClick={loadGraph} className="btn-secondary inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium">
          <RefreshCw className="h-4 w-4" />
          Retry scan
        </button>
      </div>
    );
  }

  const nodeMap = new Map<string, FraudNode>(graph.nodes.map((n) => [n.id, n]));
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;
  const focusId = hoveredId;

  const connectedNodes = new Set<string>();
  if (focusId) {
    connectedNodes.add(focusId);
    for (const edge of graph.edges) {
      if (edge.source === focusId || edge.target === focusId) {
        connectedNodes.add(edge.source);
        connectedNodes.add(edge.target);
      }
    }
  }

  return (
    <div className="space-y-5">
      {/* Summary Strip */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Circular laundering rings</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--status-danger)]">
            {graph.summary.circular_rings_count}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Length 3–5 simple cycles</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Smurfing / structuring</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--status-warn)]">
            {graph.summary.smurfing_alerts_count}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Sub-$1,000 split bursts</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Shared-device mule hubs</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--status-warn)]">
            {graph.summary.mule_clusters_count}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Linked device fingerprints</div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[12px] font-medium text-[var(--text-muted)]">Flagged graph exposure</div>
          <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--text-primary)]">
            {formatMoneyFromCents(graph.summary.total_exposure_cents, currency, fxRate, true)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            {graph.summary.high_risk_nodes_count}/{graph.summary.total_nodes} high-risk accounts
          </div>
        </div>
      </section>

      {/* Main Graph + Node Inspector */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="card-surface overflow-hidden xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                NetworkX Transaction Topology
              </h2>
              <p className="text-[12px] text-[var(--text-muted)]">
                Click any account node to inspect PageRank centrality, device fingerprint, and cycle paths.
              </p>
            </div>
            <button
              type="button"
              disabled={injecting}
              onClick={handleInjectRing}
              className="btn-secondary inline-flex min-h-[38px] items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold"
            >
              {injecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlusCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />}
              {injecting ? "Injecting…" : "Inject circular ring"}
            </button>
          </div>

          <div className="relative bg-[#FAFBFD] p-2">
            <svg
              viewBox="0 0 820 460"
              className="h-auto w-full select-none"
              role="img"
              aria-label="Directed payment graph highlighting circular fraud rings, smurfing bursts, and mule hubs"
            >
              <defs>
                <marker id="arrow-normal" viewBox="0 0 10 10" refX="21" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#94A3B8" />
                </marker>
                <marker id="arrow-cycle" viewBox="0 0 10 10" refX="23" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#BE123C" />
                </marker>
                <marker id="arrow-warn" viewBox="0 0 10 10" refX="22" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#B45309" />
                </marker>
              </defs>

              {/* Cluster zone guides (subtle editorial framing) */}
              <circle cx="235" cy="215" r="142" fill="#FFF1F2" fillOpacity="0.45" stroke="#FDA4AF" strokeWidth="1" strokeDasharray="4 4" />
              <text x="235" y="64" textAnchor="middle" fill="#BE123C" fontSize="11" fontWeight="600">
                Circular laundering ring
              </text>

              <ellipse cx="615" cy="148" rx="145" ry="102" fill="#FFFBEB" fillOpacity="0.55" stroke="#FCD34D" strokeWidth="1" strokeDasharray="4 4" />
              <text x="615" y="40" textAnchor="middle" fill="#B45309" fontSize="11" fontWeight="600">
                Shared-device mule hub
              </text>

              {/* Directed Edges */}
              {graph.edges.map((edge) => {
                const s = nodeMap.get(edge.source);
                const t = nodeMap.get(edge.target);
                if (!s || !t) return null;
                const isDimmed = focusId && edge.source !== focusId && edge.target !== focusId;
                const stroke = edge.is_cycle
                  ? "#BE123C"
                  : edge.is_smurf || edge.is_mule
                  ? "#B45309"
                  : "#94A3B8";
                const marker = edge.is_cycle
                  ? "url(#arrow-cycle)"
                  : edge.is_smurf || edge.is_mule
                  ? "url(#arrow-warn)"
                  : "url(#arrow-normal)";
                return (
                  <line
                    key={`${edge.source}-${edge.target}`}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    stroke={stroke}
                    strokeWidth={edge.is_cycle ? 2.4 : edge.is_smurf || edge.is_mule ? 1.9 : 1.2}
                    strokeOpacity={isDimmed ? 0.14 : edge.is_cycle ? 0.92 : 0.72}
                    markerEnd={marker}
                  />
                );
              })}

              {/* Account Nodes */}
              {graph.nodes.map((node) => {
                const isSelected = node.id === selectedId;
                const isCycle = node.flags.includes("CIRCULAR_RING");
                const isWarn = node.flags.includes("SMURFING") || node.flags.includes("MULE_CLUSTER");
                const isDimmed = focusId && !connectedNodes.has(node.id);
                const fill = isCycle ? "#FFF1F2" : isWarn ? "#FFFBEB" : "#FFFFFF";
                const stroke = isSelected
                  ? "#1D4ED8"
                  : isCycle
                  ? "#BE123C"
                  : isWarn
                  ? "#B45309"
                  : "#64748B";
                const radius = isCycle || node.id === "ACC-MULE-HUB" ? 18 : 14;

                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => setSelectedId(node.id)}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    style={{ cursor: "pointer", opacity: isDimmed ? 0.25 : 1, transition: "opacity 140ms ease" }}
                  >
                    {isSelected && <circle r={radius + 6} fill="none" stroke="#1D4ED8" strokeWidth="1.8" strokeOpacity="0.45" />}
                    <circle r={radius} fill={fill} stroke={stroke} strokeWidth={isSelected ? 2.6 : 1.8} />
                    <text
                      textAnchor="middle"
                      dy="3.5"
                      fontSize="9.5"
                      fontWeight="600"
                      fontFamily="var(--font-jetbrains), monospace"
                      fill={isCycle ? "#9F1239" : isWarn ? "#92400E" : "#0F172A"}
                    >
                      {Math.round(node.risk_score)}
                    </text>
                    <text
                      textAnchor="middle"
                      dy={radius + 14}
                      fontSize="10"
                      fontWeight="500"
                      fill="#334155"
                    >
                      {shortNodeLabel(node.id)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-[var(--border-subtle)] px-5 py-2.5 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-[#BE123C] bg-[#FFF1F2]" />
              Circular ring node (score inside circle)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-[#B45309] bg-[#FFFBEB]" />
              Smurfing / mule hub
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-[#64748B] bg-white" />
              Normal wallet / merchant
            </span>
          </div>
        </div>

        {/* Right Node Inspector */}
        <div className="card-surface flex flex-col justify-between p-5 xl:col-span-4">
          {selectedNode ? (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-[12px] font-semibold text-[var(--accent-solid)]">
                    {selectedNode.id}
                  </div>
                  <h3 className="font-display truncate text-[16px] font-semibold text-[var(--text-primary)]">
                    {selectedNode.name}
                  </h3>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    {humanizeLabel(selectedNode.category)} · {selectedNode.country}
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-1 font-mono text-[12px] font-semibold tabular-nums ${
                    selectedNode.risk_tier === "CRITICAL"
                      ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                      : selectedNode.risk_tier === "HIGH"
                      ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                  }`}
                >
                  {selectedNode.risk_score} / 100
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">PageRank</div>
                  <div className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {selectedNode.pagerank.toFixed(4)}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">Betweenness</div>
                  <div className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {selectedNode.betweenness.toFixed(4)}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">In / Out degree</div>
                  <div className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {selectedNode.in_degree} / {selectedNode.out_degree}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--text-muted)]">Balance</div>
                  <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatMoneyFromCents(selectedNode.balance_cents, currency, fxRate, true)}
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)]">Device fingerprint</span>
                  <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                    {selectedNode.device_fingerprint}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)]">IP subnet</span>
                  <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                    {selectedNode.ip_subnet}
                  </span>
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-[12px] font-medium text-[var(--text-secondary)]">Triggered anomaly flags</div>
                {selectedNode.flags.length === 0 ? (
                  <p className="text-[12px] text-[var(--status-ok)]">No suspicious graph patterns associated with this account.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedNode.flags.map((f) => (
                      <span
                        key={f}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-danger)]"
                      >
                        <ShieldAlert className="h-3 w-3" />
                        {humanizeLabel(f)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-[13px] text-[var(--text-muted)]">Select a node on the graph to inspect its risk profile.</p>
          )}

          {graph.cycles.length > 0 && (
            <div className="mt-4 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="mb-1.5 text-[12px] font-medium text-[var(--text-secondary)]">Active cycle traces</div>
              <div className="space-y-1.5">
                {graph.cycles.slice(0, 3).map((cyc, idx) => (
                  <div
                    key={idx}
                    className="rounded-md bg-[var(--status-danger-bg)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--status-danger)]"
                  >
                    {[...cyc, cyc[0]].map(shortNodeLabel).join(" → ")}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Alerts Table */}
      <section className="card-surface overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
            Detected Anomaly Alerts
          </h2>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-semibold text-[var(--text-muted)]">
                <th className="px-5 py-2.5">Alert</th>
                <th className="px-3 py-2.5">Pattern</th>
                <th className="px-3 py-2.5">Evidence summary</th>
                <th className="px-3 py-2.5 text-right">Exposure</th>
                <th className="px-5 py-2.5 text-right">Risk score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {graph.alerts.map((alert) => (
                <tr key={alert.id} className="hover:bg-[var(--bg-canvas)]">
                  <td className="px-5 py-3 font-mono text-[12px] font-medium text-[var(--text-primary)]">
                    {alert.id}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        alert.severity === "CRITICAL"
                          ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      }`}
                    >
                      {humanizeLabel(alert.pattern_type)}
                    </span>
                  </td>
                  <td className="max-w-[380px] px-3 py-3 text-[12px] text-[var(--text-secondary)]">
                    {alert.evidence_summary}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-[12px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatMoneyFromCents(alert.total_exposure_cents, currency, fxRate)}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-[12px] font-semibold tabular-nums text-[var(--status-danger)]">
                    {alert.risk_score.toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
