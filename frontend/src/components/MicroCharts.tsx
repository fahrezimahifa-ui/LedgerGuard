"use client";

import React, { useId, useState } from "react";

/**
 * Orbelo-inspired vertical dotted column chart for luminous focal hero cards.
 * Uses pure CSS flexbox columns of crisp 1:1 circular dots so dots never stretch
 * across Computer, Tablet, or Phone viewports. Powered strictly by real API data.
 */
interface DottedHeroBarChartProps {
  values: number[];
  labels?: string[];
  highlightIndex?: number;
  rows?: number;
}

export const DottedHeroBarChart = React.memo(function DottedHeroBarChart({
  values,
  labels = [],
  highlightIndex,
  rows = 8,
}: DottedHeroBarChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const safeValues = values.length > 0 ? values : [0];
  const maxVal = Math.max(...safeValues, 1);
  const cols = safeValues.length;
  const activeIdx = highlightIndex ?? cols - 1;

  return (
    <div
      className="relative flex w-full items-end justify-between gap-1.5 pt-2"
      role="img"
      aria-label="Recent posted journal volume distribution"
      onMouseLeave={() => setHoverIdx(null)}
    >
      {hoverIdx !== null && labels[hoverIdx] && (
        <div
          className="chart-tooltip-glide pointer-events-none absolute -top-7 left-0 z-10 whitespace-nowrap rounded-[6px] bg-slate-950/90 px-2 py-0.5 text-[10.5px] font-medium text-white shadow-md backdrop-blur-xs tabular-nums"
          style={{
            transform: `translate3d(${Math.min(72, Math.max(0, (hoverIdx / Math.max(cols - 1, 1)) * 72))}%, 0, 0)`,
          }}
        >
          {labels[hoverIdx]}
        </div>
      )}
      {safeValues.map((v, colIdx) => {
        // Gentle sqrt scaling keeps both small transfers and large settlements legible without distorting order
        const normalized = v <= 0 ? 0.12 : Math.sqrt(v / maxVal);
        const litDots = Math.max(2, Math.min(rows, Math.round(normalized * rows)));
        const isPeak = colIdx === activeIdx;
        const isHovered = colIdx === hoverIdx;
        const isDimmed = hoverIdx !== null && !isHovered;
        const opacity = isHovered
          ? 1
          : isPeak
          ? 0.98
          : 0.42 + (colIdx / Math.max(cols - 1, 1)) * 0.44;

        return (
          <div
            key={colIdx}
            onMouseEnter={() => setHoverIdx(colIdx)}
            className="flex cursor-pointer flex-col-reverse items-center gap-[4px] py-0.5"
            style={{ opacity: isDimmed ? 0.45 : 1, transition: "opacity 130ms ease" }}
          >
            {Array.from({ length: rows }).map((_, rIdx) => {
              const active = rIdx < litDots;
              return (
                <span
                  key={rIdx}
                  className="micro-dot block h-[5px] w-[5px] rounded-full"
                  style={{
                    transform: isHovered && active ? "scale(1.22)" : "scale(1)",
                    backgroundColor: active
                      ? `rgba(255, 255, 255, ${opacity.toFixed(2)})`
                      : "rgba(255, 255, 255, 0.14)",
                  }}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
});

/**
 * Orbelo-inspired thin vertical micro-tick sparkline for calm white KPI cards.
 * Pure CSS bars guarantee razor-sharp 3px capsule widths across all screen sizes.
 */
interface MicroTickSparklineProps {
  values: number[];
  accentColor?: string;
  mutedColor?: string;
  height?: number;
}

export const MicroTickSparkline = React.memo(function MicroTickSparkline({
  values,
  accentColor = "#0F172A",
  mutedColor = "#CBD5E1",
  height = 30,
}: MicroTickSparklineProps) {
  const series = values.length > 0 ? values : [1, 1, 1, 1, 1, 1];
  const maxVal = Math.max(...series, 0.01);
  const count = series.length;

  return (
    <div
      className="flex w-full items-end justify-between gap-[3px]"
      style={{ height }}
      aria-hidden="true"
    >
      {series.map((v, i) => {
        const normalized = v <= 0 ? 0.15 : Math.sqrt(v / maxVal);
        const h = Math.max(5, Math.round(normalized * height));
        const isRecent = i >= count - 3;
        return (
          <span
            key={i}
            className="micro-bar block w-[3px] shrink-0 rounded-full"
            style={{
              height: h,
              backgroundColor: isRecent ? accentColor : mutedColor,
              opacity: isRecent ? 0.9 - (count - 1 - i) * 0.16 : 0.72,
            }}
          />
        );
      })}
    </div>
  );
});

/**
 * FinTrack-inspired dot-matrix spotlight sparkline with guaranteed 1:1 round dots.
 */
interface DotMatrixSparklineProps {
  values: number[];
  spotlightColor?: string;
  mutedColor?: string;
  rows?: number;
}

export const DotMatrixSparkline = React.memo(function DotMatrixSparkline({
  values,
  spotlightColor = "#BE123C",
  mutedColor = "#CBD5E1",
  rows = 5,
}: DotMatrixSparklineProps) {
  const series = values.length > 0 ? values : [1, 2, 1, 3, 2, 1];
  const maxVal = Math.max(...series, 1);
  const peakIdx = series.indexOf(maxVal);

  return (
    <div
      className="flex w-full items-end justify-between gap-1"
      aria-hidden="true"
    >
      {series.map((v, colIdx) => {
        const lit = Math.max(1, Math.min(rows, Math.round((v / maxVal) * rows)));
        const isHot = Math.abs(colIdx - peakIdx) <= 1 && v > 0;

        return (
          <div key={colIdx} className="flex flex-col-reverse items-center gap-[3px]">
            {Array.from({ length: rows }).map((_, rIdx) => {
              const active = rIdx < lit;
              return (
                <span
                  key={rIdx}
                  className="micro-dot block h-[4px] w-[4px] rounded-full"
                  style={{
                    backgroundColor: active
                      ? isHot
                        ? spotlightColor
                        : "#94A3B8"
                      : mutedColor,
                    opacity: active ? (isHot ? 0.92 : 0.7) : 0.34,
                  }}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
});

/**
 * Orbelo-inspired segmented capsule track with SVG diagonal hatch pattern
 * for pending/risk/remaining states (Rule 21: never rely on color alone).
 */
interface HatchedProgressBarProps {
  segments: Array<{
    ratio: number;
    tone: "solid" | "cobalt" | "ok" | "hatched-danger" | "hatched-warn" | "muted";
    label?: string;
  }>;
  height?: number;
}

export const HatchedProgressBar = React.memo(function HatchedProgressBar({ segments, height = 7 }: HatchedProgressBarProps) {
  const rawId = useId().replace(/:/g, "");
  const dangerPat = `hatch-danger-${rawId}`;
  const warnPat = `hatch-warn-${rawId}`;
  const total = Math.max(
    segments.reduce((acc, s) => acc + Math.max(0, s.ratio), 0),
    0.001
  );

  let cursor = 0;
  const width = 320;
  const gap = 4;
  const usableW = width - Math.max(0, segments.length - 1) * gap;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full"
      style={{ height }}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={dangerPat}
          width="6"
          height="6"
          patternTransform="rotate(45 0 0)"
          patternUnits="userSpaceOnUse"
        >
          <rect width="6" height="6" fill="#FFE4E6" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="#BE123C" strokeWidth="2.4" />
        </pattern>
        <pattern
          id={warnPat}
          width="6"
          height="6"
          patternTransform="rotate(45 0 0)"
          patternUnits="userSpaceOnUse"
        >
          <rect width="6" height="6" fill="#FEF3C7" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="#B45309" strokeWidth="2.4" />
        </pattern>
      </defs>

      {segments.map((seg, i) => {
        const segW = Math.max(10, (Math.max(0, seg.ratio) / total) * usableW);
        const x = cursor;
        cursor += segW + gap;

        const fill =
          seg.tone === "solid"
            ? "#0F172A"
            : seg.tone === "cobalt"
            ? "#2563EB"
            : seg.tone === "ok"
            ? "#047857"
            : seg.tone === "hatched-danger"
            ? `url(#${dangerPat})`
            : seg.tone === "hatched-warn"
            ? `url(#${warnPat})`
            : "#E2E8F0";

        return (
          <rect
            key={i}
            className="hatch-seg"
            x={x}
            y={0}
            width={Math.max(6, Math.min(segW, width - x))}
            height={height}
            rx={height / 2}
            fill={fill}
          >
            {seg.label && <title>{seg.label}</title>}
          </rect>
        );
      })}
    </svg>
  );
});
