"use client";

import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export interface ToastItem {
  id: string;
  tone: "success" | "error" | "info";
  message: string;
}

export default function ToastHost({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-[360px] flex-col gap-2 px-4 sm:px-0"
    >
      {toasts.map((t) => {
        const Icon = t.tone === "success" ? CheckCircle2 : t.tone === "error" ? AlertCircle : Info;
        const iconColor =
          t.tone === "success"
            ? "text-[var(--status-ok)]"
            : t.tone === "error"
            ? "text-[var(--status-danger)]"
            : "text-[var(--accent-cobalt)]";
        return (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className="panel-enter pointer-events-auto flex items-start gap-2.5 rounded-[10px] border border-[var(--border-strong)] bg-white px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)] shadow-lg"
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.8} />
            <span className="flex-1 leading-[1.45]">{t.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              className="mt-0.5 rounded-[5px] p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
