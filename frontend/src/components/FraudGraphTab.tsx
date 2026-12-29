"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { apiFetch, type FraudGraphResponse, type FraudNode } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents, humanizeLabel } from "@/lib/format";
import { HatchedProgressBar } from "@/components/MicroCharts";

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
      <div className="space-y-4" aria-busy="true">
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          <div className="skeleton h-[500px] xl:col-span-8" />
          <div className="flex flex-col gap-3 xl:col-span-4">
            <div className="skeleton h-[136px]" />
            <div className="skeleton h-[352px]" />
          </div>
        </div>
        <div className="skeleton h-[220px]" />
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="card-surface flex flex-col items-start gap-3 p-6">
        <div className="flex items-center gap-2 text-[var(--status-danger)]">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
          <h2 className="text-[15px] font-medium">Fraud graph unavailable</h2>
        </div>
        <p className="text-[13px] text-[var(--text-secondary)]">{error || "No graph response."}</p>
        <button
          type="button"
          onClick={loadGraph}
          className="btn-secondary inline-flex h-10 items-center gap-2 px-4 text-[13px] font-medium"
        >
          <RefreshCw className="h-4 w-4" strokeWidth={1.7} />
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

  const highRiskRatio =
    graph.summary.total_nodes > 0
      ? graph.summary.high_risk_nodes_count / graph.summary.total_nodes
      : 0;

  return (
    <div className="space-y-4">
      {/* Asymmetric Focal Topology (8 cols) + Compact Exposure & Account Inspector (4 cols) */}
      <section className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        {/* Dominant Focal Anchor: NetworkX Transaction Topology */}
        <div className="card-surface flex flex-col overflow-hidden xl:col-span-8">
          <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                NetworkX transaction topology
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                {graph.summary.total_nodes} monitored accounts, {graph.summary.total_edges} edges. Select any node to inspect centrality.
              </p>
            </div>
            <button
              type="button"
              disabled={injecting}
              onClick={handleInjectRing}
              className="btn-primary inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium"
            >
              {injecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlusCircle className="h-3.5 w-3.5" strokeWidth={1.8} />
              )}
              {injecting ? "Injecting…" : "Inject circular ring"}
            </button>
          </div>

          <div className="relative flex-1 bg-[#FAFBFD] px-3 py-2">
            <svg
              viewBox="0 0 820 460"
              className="h-auto w-full select-none"
              role="img"
              aria-label="Directed payment graph highlighting circular fraud rings, smurfing bursts, and mule hubs"
            >
              <defs>
                <pattern id="topo-dots" width="20" height="20" patternUnits="userSpaceOnUse">
                  <circle cx="2" cy="2" r="0.85" fill="#CBD5E1" fillOpacity="0.55" />
                </pattern>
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

              <rect width="820" height="460" fill="url(#topo-dots)" />

              {/* Cluster zone guides */}
              <circle cx="235" cy="215" r="144" fill="#FFF1F2" fillOpacity="0.48" stroke="#FDA4AF" strokeWidth="1" strokeDasharray="4 4" />
              <text x="235" y="56" textAnchor="middle" fill="#BE123C" fontSize="11" fontWeight="500">
                Circular laundering ring
              </text>

              <ellipse cx="615" cy="148" rx="146" ry="102" fill="#FFFBEB" fillOpacity="0.58" stroke="#FCD34D" strokeWidth="1" strokeDasharray="4 4" />
              <text x="615" y="34" textAnchor="middle" fill="#B45309" fontSize="11" fontWeight="500">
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
                    strokeWidth={edge.is_cycle ? 2.2 : edge.is_smurf || edge.is_mule ? 1.8 : 1.15}
                    strokeDasharray={edge.is_smurf ? "5 3" : undefined}
                    strokeOpacity={isDimmed ? 0.14 : edge.is_cycle ? 0.92 : 0.72}
                    markerEnd={marker}
                  />
                );
              })}

              {/* Account Nodes (distinct ring shapes + color so states never rely on color alone) */}
              {graph.nodes.map((node) => {
                const isSelected = node.id === selectedId;
                const isCycle = node.flags.includes("CIRCULAR_RING");
                const isWarn = node.flags.includes("SMURFING") || node.flags.includes("MULE_CLUSTER");
                const isDimmed = focusId && !connectedNodes.has(node.id);
                const fill = isCycle ? "#FFF1F2" : isWarn ? "#FFFBEB" : "#FFFFFF";
                const stroke = isSelected
                  ? "#0F172A"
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
                    {isSelected && (
                      <circle r={radius + 6} fill="none" stroke="#2563EB" strokeWidth="2" strokeOpacity="0.65" />
                    )}
                    {isCycle && (
                      <circle r={radius + 3} fill="none" stroke="#BE123C" strokeWidth="0.9" strokeDasharray="2.5 2.5" strokeOpacity="0.55" />
                    )}
                    <circle r={radius} fill={fill} stroke={stroke} strokeWidth={isSelected ? 2.4 : 1.65} />
                    <text
                      textAnchor="middle"
                      dy="3.5"
                      fontSize="9.5"
                      fontWeight="500"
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

          {/* Integrated Topology Legend + Pattern Counts */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-white px-6 py-3 text-[11.5px] text-[var(--text-muted)]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border border-[#BE123C] bg-[#FFF1F2]" />
                Circular ring ({graph.summary.circular_rings_count})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border border-[#B45309] bg-[#FFFBEB]" />
                Smurfing ({graph.summary.smurfing_alerts_count}) &amp; Mule hub ({graph.summary.mule_clusters_count})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border border-[#64748B] bg-white" />
                Standard account
              </span>
            </div>
            <span className="tabular-nums text-[var(--text-secondary)]">
              Risk score shown inside each node
            </span>
          </div>
        </div>

        {/* Right Column: Compact Flagged Exposure + Clean Hairline Node Inspector */}
        <div className="flex flex-col gap-3 xl:col-span-4">
          {/* Compact Exposure Summary Card (eliminates 4 empty single-digit cards) */}
          <div className="card-surface p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-[12px] font-medium text-[var(--text-muted)]">
                  Flagged graph exposure
                </span>
                <div
                  key={`exp-${currency}-${graph.summary.total_exposure_cents}`}
                  className="value-swap mt-1 text-[30px] font-light leading-tight tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
                >
                  {formatMoneyFromCents(graph.summary.total_exposure_cents, currency, fxRate, true)}
                </div>
              </div>
              <span className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)] tabular-nums">
                <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                {graph.summary.high_risk_nodes_count}/{graph.summary.total_nodes} flagged
              </span>
            </div>

            <div className="mt-3">
              <HatchedProgressBar
                segments={[
                  { ratio: Math.max(0.05, 1 - highRiskRatio), tone: "solid", label: "Clean accounts" },
                  { ratio: Math.max(0.05, highRiskRatio), tone: "hatched-danger", label: "Flagged accounts" },
                ]}
                height={6}
              />
            </div>

            <div className="mt-3 grid grid-cols-3 divide-x divide-[var(--border-subtle)] pt-1 text-center">
              <div className="px-1">
                <div className="text-[16px] font-medium tabular-nums text-[var(--status-danger)]">
                  {graph.summary.circular_rings_count}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">Cycles</div>
              </div>
              <div className="px-1">
                <div className="text-[16px] font-medium tabular-nums text-[var(--status-warn)]">
                  {graph.summary.smurfing_alerts_count}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">Smurfing</div>
              </div>
              <div className="px-1">
                <div className="text-[16px] font-medium tabular-nums text-[var(--status-warn)]">
                  {graph.summary.mule_clusters_count}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">Mule hubs</div>
              </div>
            </div>
          </div>

          {/* Clean Hairline Account Risk Inspector (Zero Nested Gray Boxes) */}
          <div className="card-surface flex flex-1 flex-col justify-between p-5">
            {selectedNode ? (
              <div key={selectedNode.id} className="panel-enter space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[11.5px] font-medium text-[var(--accent-cobalt)]">
                      {selectedNode.id}
                    </div>
                    <h3 className="mt-0.5 truncate text-[16px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
                      {selectedNode.name}
                    </h3>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      {humanizeLabel(selectedNode.category)}, {selectedNode.country}
                    </div>
                  </div>
                  <span
                    className={`status-tag tabular-nums ${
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

                {/* Hairline 2x2 Centrality & Balance Grid */}
                <div className="grid grid-cols-2 border-y border-[var(--border-subtle)]">
                  <div className="border-b border-r border-[var(--border-subtle)] py-3 pr-3">
                    <div className="text-[11px] text-[var(--text-muted)]">PageRank</div>
                    <div className="mt-0.5 text-[15px] font-medium tabular-nums text-[var(--text-primary)]">
                      {selectedNode.pagerank.toFixed(4)}
                    </div>
                  </div>
                  <div className="border-b border-[var(--border-subtle)] py-3 pl-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Betweenness</div>
                    <div className="mt-0.5 text-[15px] font-medium tabular-nums text-[var(--text-primary)]">
                      {selectedNode.betweenness.toFixed(4)}
                    </div>
                  </div>
                  <div className="border-r border-[var(--border-subtle)] py-3 pr-3">
                    <div className="text-[11px] text-[var(--text-muted)]">In / Out degree</div>
                    <div className="mt-0.5 text-[15px] font-medium tabular-nums text-[var(--text-primary)]">
                      {selectedNode.in_degree} / {selectedNode.out_degree}
                    </div>
                  </div>
                  <div className="py-3 pl-3">
                    <div className="text-[11px] text-[var(--text-muted)]">Balance</div>
                    <div className="mt-0.5 text-[15px] font-medium tabular-nums text-[var(--text-primary)]">
                      {formatMoneyFromCents(selectedNode.balance_cents, currency, fxRate, true)}
                    </div>
                  </div>
                </div>

                {/* Fingerprint Metadata */}
                <div className="space-y-2 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Device fingerprint</span>
                    <span className="font-mono text-[11.5px] text-[var(--text-primary)]">
                      {selectedNode.device_fingerprint}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">IP subnet</span>
                    <span className="font-mono text-[11.5px] text-[var(--text-primary)]">
                      {selectedNode.ip_subnet}
                    </span>
                  </div>
                </div>

                {/* Triggered Flags */}
                <div>
                  <div className="mb-2 text-[11.5px] font-medium text-[var(--text-muted)]">
                    Triggered anomaly flags
                  </div>
                  {selectedNode.flags.length === 0 ? (
                    <span className="status-tag bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                      <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                      No anomaly flags
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedNode.flags.map((f) => (
                        <span
                          key={f}
                          className="status-tag bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                        >
                          <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                          {humanizeLabel(f)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-[var(--text-muted)]">
                Select a node on the graph to inspect its risk profile.
              </p>
            )}

            {graph.cycles.length > 0 && (
              <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                <div className="mb-2 text-[11.5px] font-medium text-[var(--text-muted)]">
                  Active cycle trace
                </div>
                <div className="space-y-1.5">
                  {graph.cycles.slice(0, 3).map((cyc, idx) => (
                    <div
                      key={idx}
                      className="rounded-[8px] bg-[var(--status-danger-bg)] px-3 py-2 font-mono text-[11px] text-[var(--status-danger)]"
                    >
                      {[...cyc, cyc[0]].map(shortNodeLabel).join(" → ")}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Detected Anomaly Alerts Table */}
      <section className="card-surface overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
          <h2 className="text-[15px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            Detected anomaly alerts
          </h2>
          <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
            {graph.alerts.length} active findings
          </span>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full min-w-[700px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-well)]/60 text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="px-6 py-3">Alert ID</th>
                <th className="px-3 py-3">Pattern</th>
                <th className="px-3 py-3">Evidence summary</th>
                <th className="px-3 py-3 text-right">Exposure</th>
                <th className="px-6 py-3 text-right">Risk score</th>
              </tr>
            </thead>
            <tbody key={`${graph.alerts.length}-${currency}`} className="panel-enter divide-y divide-[var(--border-subtle)]">
              {graph.alerts.map((alert) => (
                <tr key={alert.id} className="interactive-row hover:bg-[var(--bg-well)]/50">
                  <td className="px-6 py-3 font-mono text-[12px] font-medium text-[var(--text-primary)]">
                    {alert.id}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={`status-tag ${
                        alert.severity === "CRITICAL"
                          ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                      }`}
                    >
                      {alert.severity === "CRITICAL" ? (
                        <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                      ) : (
                        <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                      )}
                      {humanizeLabel(alert.pattern_type)}
                    </span>
                  </td>
                  <td className="max-w-[380px] px-3 py-3 text-[12.5px] text-[var(--text-secondary)]">
                    {alert.evidence_summary}
                  </td>
                  <td className="px-3 py-3 text-right text-[13px] font-medium tabular-nums text-[var(--text-primary)]">
                    {formatMoneyFromCents(alert.total_exposure_cents, currency, fxRate)}
                  </td>
                  <td className="px-6 py-3 text-right text-[13px] font-medium tabular-nums text-[var(--status-danger)]">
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
