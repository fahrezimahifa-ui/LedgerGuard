"use client";

import { CheckCircle2, Clock, History, ShieldCheck, XCircle } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { type ActorRole, apiFetch, type ApprovalItem, type AuditEventItem, type HoldItem } from "@/lib/api";
import { type DisplayCurrency, formatMoneyFromCents, formatShortTime, humanizeLabel } from "@/lib/format";
import MetricHelp from "@/components/MetricHelp";

interface ApprovalsHoldsTabProps {
  currency: DisplayCurrency;
  fxRate: number;
  role: ActorRole;
  onRefreshAll: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", message: string) => void;
}

export default function ApprovalsHoldsTab({
  currency,
  fxRate,
  role,
  onRefreshAll,
  onNotify,
}: ApprovalsHoldsTabProps) {
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [holds, setHolds] = useState<HoldItem[]>([]);
  const [audit, setAudit] = useState<AuditEventItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(async () => {
    try {
      const [aRes, hRes, eRes] = await Promise.all([
        apiFetch<{ approvals: ApprovalItem[] }>("/api/approvals"),
        apiFetch<{ holds: HoldItem[] }>("/api/holds"),
        apiFetch<{ events: AuditEventItem[] }>("/api/audit-events?limit=40"),
      ]);
      setApprovals(aRes.approvals);
      setHolds(hRes.holds);
      setAudit(eRes.events);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const actApproval = async (id: string, kind: "approve" | "reject") => {
    try {
      await apiFetch(`/api/approvals/${id}/${kind}`, {
        method: "POST",
        body: JSON.stringify({ reason: `${kind === "approve" ? "Approved" : "Rejected"} by ${role}` }),
      });
      onNotify("success", `Approval ${id} ${kind === "approve" ? "approved & posted" : "rejected"}.`);
      await Promise.all([loadAll(), onRefreshAll()]);
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "Switch role to Approver to resolve maker-checker items.");
    }
  };

  const actHold = async (id: string, kind: "release" | "reverse") => {
    try {
      await apiFetch(`/api/holds/${id}/${kind}`, {
        method: "POST",
        body: JSON.stringify({ note: `${kind === "release" ? "Released" : "Reversed"} by ${role}` }),
      });
      onNotify("success", `Escrow hold ${id} ${kind === "release" ? "released to beneficiary" : "reversed to sender"}.`);
      await Promise.all([loadAll(), onRefreshAll()]);
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : "Switch role to Risk Analyst or Approver to resolve holds.");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="skeleton h-[220px]" />
        <div className="skeleton h-[220px]" />
        <div className="skeleton h-[220px]" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Maker-Checker Approval Queue */}
      <section className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-6 py-4">
          <div>
            <h2 className="inline-flex items-center gap-1.5 text-[15px] font-medium text-[var(--text-primary)]">
              Maker-Checker approval queue ({approvals.filter((a) => a.status === "PENDING").length} pending)
              <MetricHelp
                title="Separation of duties"
                body="Large transfers (>= $25,000) or Manual Review credit originations submitted by Operator wait here until a distinct Approver role approves or rejects them."
                align="left"
              />
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Active demo role: <span className="font-medium text-[var(--text-primary)]">{humanizeLabel(role)}</span> (makers cannot approve their own requests).
            </p>
          </div>
        </div>
        {approvals.length === 0 ? (
          <div className="px-6 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
            No pending approvals. Submit a transfer above $25,000 as Operator or originate a Grade D/E loan to populate this queue.
          </div>
        ) : (
          <div className="table-scroll overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-muted)]">
                  <th className="px-6 py-2.5">Request</th>
                  <th className="px-3 py-2.5">Maker</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-6 py-2.5 text-right">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {approvals.map((a) => (
                  <tr key={a.id}>
                    <td className="px-6 py-3">
                      <div className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">{a.id}</div>
                      <div className="text-[12px] text-[var(--text-secondary)]">{a.summary}</div>
                    </td>
                    <td className="px-3 py-3 text-[12px] text-[var(--text-secondary)]">{humanizeLabel(a.maker_role)}</td>
                    <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                      {formatMoneyFromCents(a.amount_cents, currency, fxRate)}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`status-tag ${a.status === "APPROVED" ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]" : a.status === "REJECTED" ? "bg-[var(--status-danger-bg)] text-[var(--status-danger)]" : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"}`}>
                        {a.status === "PENDING" ? <Clock className="h-3 w-3" /> : a.status === "APPROVED" ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                        {humanizeLabel(a.status)}
                      </span>
                    </td>
                    <td className="px-6 py-3 text-right">
                      {a.status === "PENDING" ? (
                        <div className="inline-flex gap-1.5">
                          <button type="button" onClick={() => void actApproval(a.id, "approve")} className="btn-primary h-7 px-2.5 text-[11.5px] font-medium">Approve</button>
                          <button type="button" onClick={() => void actApproval(a.id, "reject")} className="btn-secondary h-7 px-2.5 text-[11.5px] font-medium">Reject</button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">{a.result_ref || a.checker_role}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2-Phase ACC-ESCROW Holds */}
      <section className="card-surface overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-6 py-4">
          <h2 className="inline-flex items-center gap-1.5 text-[15px] font-medium text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-cobalt)]" strokeWidth={1.75} />
            2-phase escrow holds ({holds.filter((h) => h.status === "HELD").length} active)
            <MetricHelp
              title="ACC-ESCROW double-entry hold"
              body="Phase 1 debits sender and credits ACC-ESCROW so funds are locked safely without breaking ΣDr = ΣCr. Phase 2 either releases to the beneficiary + fee GL or reverses cleanly to the sender."
              align="left"
            />
          </h2>
        </div>
        {holds.length === 0 ? (
          <div className="px-6 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
            No escrow holds yet. Sending a transfer from a high-risk wallet (e.g. ACC-MULE-A) triggers an automatic escrow hold.
          </div>
        ) : (
          <div className="table-scroll overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-muted)]">
                  <th className="px-6 py-2.5">Hold</th>
                  <th className="px-3 py-2.5">Flow</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-6 py-2.5 text-right">Resolution</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {holds.map((h) => (
                  <tr key={h.id}>
                    <td className="px-6 py-3">
                      <div className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">{h.id} (risk {h.risk_score.toFixed(0)})</div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">{h.reason}</div>
                    </td>
                    <td className="px-3 py-3 font-mono text-[11.5px] text-[var(--text-secondary)]">
                      {h.source_account_id} → {h.destination_account_id}
                    </td>
                    <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                      {formatMoneyFromCents(h.amount_cents + h.fee_cents, currency, fxRate)}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`status-tag ${h.status === "RELEASED" ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]" : h.status === "REVERSED" ? "bg-[var(--bg-well)] text-[var(--text-secondary)]" : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"}`}>
                        {humanizeLabel(h.status)}
                      </span>
                    </td>
                    <td className="px-6 py-3 text-right">
                      {h.status === "HELD" ? (
                        <div className="inline-flex gap-1.5">
                          <button type="button" onClick={() => void actHold(h.id, "release")} className="btn-primary h-7 px-2.5 text-[11.5px] font-medium">Release</button>
                          <button type="button" onClick={() => void actHold(h.id, "reverse")} className="btn-secondary h-7 px-2.5 text-[11.5px] font-medium">Reverse</button>
                        </div>
                      ) : (
                        <span className="text-[11.5px] text-[var(--text-muted)]">{h.resolved_by_role}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Immutable Audit Events */}
      <section className="card-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
          <h2 className="flex items-center gap-2 text-[15px] font-medium text-[var(--text-primary)]">
            <History className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
            Immutable operator audit log
          </h2>
          <span className="text-[11.5px] text-[var(--text-muted)]">{audit.length} events</span>
        </div>
        {audit.length === 0 ? (
          <div className="px-6 py-8 text-center text-[12.5px] text-[var(--text-muted)]">No operator actions recorded yet.</div>
        ) : (
          <div className="table-scroll max-h-[280px] overflow-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-[12px]">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                  <th className="px-6 py-2">Time</th>
                  <th className="px-3 py-2">Actor</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-6 py-2">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] tabular-nums">
                {audit.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-6 py-2 font-mono text-[11px] text-[var(--text-muted)]">{formatShortTime(ev.created_at)}</td>
                    <td className="px-3 py-2 font-medium text-[var(--text-secondary)]">{humanizeLabel(ev.actor_role)}</td>
                    <td className="px-3 py-2"><span className="status-tag bg-[var(--bg-well)] text-[var(--text-primary)]">{ev.action}</span></td>
                    <td className="px-6 py-2 font-mono text-[11.5px] text-[var(--text-secondary)]">{ev.target_type}:{ev.target_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
