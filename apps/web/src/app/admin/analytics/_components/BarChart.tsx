/**
 * BarChart — pure-SVG daily bar chart (Task B2; no chart dependencies).
 *
 * Server component: static SVG, native <title> tooltips, no client JS.
 * House style: navy bars on a white ground, hairline baseline, muted
 * axis labels (design-tokens.md — quiet, no gridlines beyond the max line).
 */

import type { DayCount } from "@/lib/analytics/queries";

const CHART_H = 160;
const BAR_GAP = 4;
const BAR_W = 18;
const AXIS_H = 22; // room for the x labels under the baseline
const TOP_PAD = 14; // room for the max-value label above the tallest bar

export function BarChart({ data }: { data: DayCount[] }) {
  const max = Math.max(...data.map((d) => d.count), 1);
  const width = data.length * (BAR_W + BAR_GAP) - BAR_GAP;
  const height = CHART_H + AXIS_H + TOP_PAD;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      role="img"
      aria-label={`Downloads per day, last ${data.length} days`}
      style={{ display: "block" }}
    >
      {/* max-value guide */}
      <line
        x1={0}
        y1={TOP_PAD}
        x2={width}
        y2={TOP_PAD}
        stroke="var(--border)"
        strokeWidth={1}
        strokeDasharray="2 4"
      />
      <text
        x={0}
        y={TOP_PAD - 4}
        fontSize={9}
        fill="var(--muted)"
        fontFamily="var(--sans)"
      >
        {max}
      </text>

      {/* baseline */}
      <line
        x1={0}
        y1={TOP_PAD + CHART_H}
        x2={width}
        y2={TOP_PAD + CHART_H}
        stroke="var(--border)"
        strokeWidth={1}
      />

      {data.map((d, i) => {
        const barH = d.count === 0 ? 0 : Math.max(2, (d.count / max) * CHART_H);
        const x = i * (BAR_W + BAR_GAP);
        const showLabel = i % 5 === 0 || i === data.length - 1;
        return (
          <g key={d.day}>
            <title>{`${d.label} — ${d.count} download${d.count === 1 ? "" : "s"}`}</title>
            {/* invisible full-height hit area so the tooltip works on zero days */}
            <rect
              x={x}
              y={TOP_PAD}
              width={BAR_W}
              height={CHART_H}
              fill="transparent"
            />
            {barH > 0 && (
              <rect
                x={x}
                y={TOP_PAD + CHART_H - barH}
                width={BAR_W}
                height={barH}
                rx={1.5}
                fill="var(--navy)"
              />
            )}
            {showLabel && (
              <text
                x={x + BAR_W / 2}
                y={TOP_PAD + CHART_H + 14}
                fontSize={9}
                fill="var(--muted)"
                fontFamily="var(--sans)"
                textAnchor="middle"
              >
                {d.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
