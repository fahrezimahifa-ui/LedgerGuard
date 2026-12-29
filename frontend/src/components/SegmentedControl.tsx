"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  size?: "sm" | "xs";
  variant?: "light" | "ink";
}

export default function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "xs",
  variant = "light",
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{ x: number; w: number; ready: boolean }>({
    x: 0,
    w: 0,
    ready: false,
  });

  const measure = useCallback(
    (animate: boolean) => {
      const activeEl = btnRefs.current[value];
      if (!activeEl) return;
      setPill((prev) => ({
        x: activeEl.offsetLeft,
        w: activeEl.offsetWidth,
        ready: animate ? prev.ready || true : prev.ready,
      }));
    },
    [value]
  );

  useLayoutEffect(() => {
    measure(false);
    const id = requestAnimationFrame(() => {
      setPill((prev) => ({ ...prev, ready: true }));
    });
    return () => cancelAnimationFrame(id);
  }, [measure]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const padCls = size === "xs" ? "px-2.5 py-1 text-[11.5px]" : "px-3 py-1.5 text-[12px]";
  const isInk = variant === "ink";

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center rounded-[8px] p-0.5 select-none ${
        isInk
          ? "border border-[var(--border-subtle)] bg-white shadow-2xs"
          : "bg-[var(--bg-well)] ring-1 ring-slate-900/[0.04]"
      }`}
    >
      {pill.w > 0 && (
        <span
          aria-hidden="true"
          data-ready={pill.ready ? "true" : "false"}
          className={`seg-pill pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-[6px] ${
            isInk
              ? "bg-[#0F172A] shadow-2xs"
              : "bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-slate-900/[0.06]"
          }`}
          style={{
            width: `${pill.w}px`,
            transform: `translateX(${pill.x}px)`,
          }}
        />
      )}
      {options.map((opt) => {
        const selected = opt.id === value;
        return (
          <button
            key={opt.id}
            ref={(node) => {
              btnRefs.current[opt.id] = node;
            }}
            role="tab"
            type="button"
            aria-selected={selected}
            onClick={() => onChange(opt.id)}
            className={`tap-press relative z-10 rounded-[6px] font-medium whitespace-nowrap cursor-pointer ${padCls} ${
              selected
                ? isInk
                  ? "text-white"
                  : "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
