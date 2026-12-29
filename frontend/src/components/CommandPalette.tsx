"use client";

import { ArrowRight, CornerDownLeft, ExternalLink, FlaskConical, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TabKey } from "@/components/Shell";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectTab: (tab: TabKey) => void;
  onOpenLab: () => void;
  onRefresh: () => void;
  finpulseUrl?: string;
  researchOpsUrl?: string;
}

interface Entry {
  key: string;
  group: "Views" | "Actions" | "Ecosystem";
  label: string;
  subtitle?: string;
  keywords: string;
  icon: typeof ArrowRight;
  run: () => void;
}

export default function CommandPalette({
  open,
  onClose,
  onSelectTab,
  onOpenLab,
  onRefresh,
  finpulseUrl,
  researchOpsUrl,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const entries = useMemo<Entry[]>(() => {
    const items: Entry[] = [
      { key: "v-ov", group: "Views", label: "Overview", subtitle: "Treasury KPIs & transfer composer", keywords: "overview ledger transfer home", icon: ArrowRight, run: () => { onSelectTab("overview"); onClose(); } },
      { key: "v-ac", group: "Views", label: "Accounts & GL", subtitle: "Directory, statements & CSV reconciliation", keywords: "accounts gl directory statement csv reconcile", icon: ArrowRight, run: () => { onSelectTab("accounts"); onClose(); } },
      { key: "v-fr", group: "Views", label: "Fraud graph", subtitle: "Topology, cases, rules & SAR export", keywords: "fraud graph ring smurf mule sar freeze rules", icon: ArrowRight, run: () => { onSelectTab("fraud"); onClose(); } },
      { key: "v-cr", group: "Views", label: "Basel credit risk", subtitle: "PD scorer, origination & macro stress", keywords: "credit basel pd lgd ead loan originate stress", icon: ArrowRight, run: () => { onSelectTab("credit"); onClose(); } },
      { key: "v-ap", group: "Views", label: "Approvals & holds", subtitle: "Maker-checker queue, escrow & audit trail", keywords: "approvals maker checker escrow holds audit log", icon: ArrowRight, run: () => { onSelectTab("approvals"); onClose(); } },
      { key: "v-wh", group: "Views", label: "Webhooks & limits", subtitle: "Endpoints, secret rotation & HMAC verifier", keywords: "webhooks hmac dlq replay rate limit secret", icon: ArrowRight, run: () => { onSelectTab("webhooks"); onClose(); } },
      { key: "v-in", group: "Views", label: "Integrity & exports", subtitle: "Trial balance proof & Gold CSV marts", keywords: "integrity trial balance export csv powerbi", icon: ArrowRight, run: () => { onSelectTab("integrity"); onClose(); } },
      { key: "a-lab", group: "Actions", label: "Open Chaos & Stress Lab", subtitle: "ACID burst, rate-limit probe & ring simulator", keywords: "lab sandbox chaos stress test acid burst", icon: FlaskConical, run: () => { onClose(); onOpenLab(); } },
      { key: "a-ref", group: "Actions", label: "Refresh overview state", subtitle: "Reload balances, holds & trial balance", keywords: "refresh sync reload", icon: RefreshCw, run: () => { onClose(); onRefresh(); } },
    ];
    if (finpulseUrl) {
      items.push({ key: "e-fp", group: "Ecosystem", label: "Open FinPulse OS", subtitle: finpulseUrl, keywords: "finpulse quant market terminal", icon: ExternalLink, run: () => { window.open(finpulseUrl, "_blank", "noopener,noreferrer"); onClose(); } });
    }
    if (researchOpsUrl) {
      items.push({ key: "e-ro", group: "Ecosystem", label: "Open AI-ResearchOps", subtitle: researchOpsUrl, keywords: "researchops filings rag", icon: ExternalLink, run: () => { window.open(researchOpsUrl, "_blank", "noopener,noreferrer"); onClose(); } });
    }
    return items;
  }, [onSelectTab, onOpenLab, onRefresh, finpulseUrl, researchOpsUrl, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? entries.filter((e) => e.keywords.includes(q) || e.label.toLowerCase().includes(q)) : entries;
  }, [entries, query]);

  useEffect(() => setActiveIdx(0), [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0)); }
      else if (e.key === "Enter" && filtered[activeIdx]) { e.preventDefault(); filtered[activeIdx].run(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, filtered, activeIdx, onClose]);

  if (!open) return null;

  const groups: Array<{ name: string; items: Array<{ item: Entry; idx: number }> }> = [];
  filtered.forEach((item, idx) => {
    let g = groups.find((x) => x.name === item.group);
    if (!g) { g = { name: item.group, items: [] }; groups.push(g); }
    g.items.push({ item, idx });
  });

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="backdrop-enter fixed inset-0 bg-slate-900/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="panel-enter relative z-10 flex max-h-[70vh] w-full max-w-[540px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a ledger view or action..."
            className="w-full bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
          />
          <kbd className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-well)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">Esc</kbd>
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          {groups.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">No matching view or action.</div>
          ) : (
            groups.map((g) => (
              <div key={g.name} className="mb-2 last:mb-0">
                <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-[var(--text-muted)]">{g.name}</div>
                {g.items.map(({ item, idx }) => {
                  const Icon = item.icon;
                  const active = idx === activeIdx;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={item.run}
                      className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] cursor-pointer ${
                        active ? "bg-[var(--bg-well)] text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? "text-[var(--accent-cobalt)]" : "text-[var(--text-muted)]"}`} strokeWidth={1.75} />
                        <span className="font-medium">{item.label}</span>
                        {item.subtitle && <span className="truncate text-[11.5px] text-[var(--text-muted)]">{item.subtitle}</span>}
                      </div>
                      {active && <CornerDownLeft className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-well)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <span>Arrow keys to navigate, Enter to jump</span>
          <span className="font-mono text-[10.5px]">LedgerGuard v2.0</span>
        </div>
      </div>
    </div>
  );
}
