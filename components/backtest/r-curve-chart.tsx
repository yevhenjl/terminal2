"use client";

import { createChart, LineSeries, LineType, TickMarkType, type ISeriesApi, type Time } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { eventColor, eventLabel, type CurvePoint } from "@/lib/backtest/view";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart/time-format";

export interface Curve {
  event: string;
  points: CurvePoint[];
}

const signed = (r: number) => `${r > 0 ? "+" : ""}${r.toFixed(2)} R`;

/** The R curve of each event type (PRD §12.5): the sum of R after costs, a step wherever trades closed. The legend reads the values under the crosshair. */
export function RCurveChart({ curves }: { curves: readonly Curve[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<{ t: number; values: Map<string, number> } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const chart = createChart(container, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: "#9aa0a6" },
      grid: { vertLines: { visible: false }, horzLines: { color: "#1f2328" } },
      rightPriceScale: { borderColor: "#2a2e35" },
      timeScale: {
        borderColor: "#2a2e35", timeVisible: true,
        minBarSpacing: 0.001, // thousands of trades must fit into the width
        tickMarkFormatter: (time: Time, type: TickMarkType) =>
          formatTickMark(time as number, type === TickMarkType.Year || type === TickMarkType.Month || type === TickMarkType.DayOfMonth),
      },
      localization: { timeFormatter: (time: Time) => formatCrosshairTime(time as number), priceFormatter: (r: number) => r.toFixed(2) },
    });
    const end = Math.max(...curves.map(({ points }) => points[points.length - 1].t));
    const series = new Map<ISeriesApi<"Line">, Curve>();
    for (const curve of curves) {
      const line = chart.addSeries(LineSeries, {
        color: eventColor(curve.event), lineWidth: 2, lineType: LineType.WithSteps, priceLineVisible: false, lastValueVisible: false,
      });
      const last = curve.points[curve.points.length - 1];
      // every line runs to the end of the run, also where its last trade closed earlier
      const points = last.t < end ? [...curve.points, { t: end, r: last.r }] : curve.points;
      line.setData(points.map(({ t, r }) => ({ time: (t / 1000) as Time, value: r })));
      series.set(line, curve);
    }
    const [first] = series.keys();
    first?.createPriceLine({ price: 0, color: "#9aa0a6", lineWidth: 1, axisLabelVisible: false, title: "" });
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(({ time, point }) => {
      if (time === undefined || !point) return setHovered(null);
      const t = (time as number) * 1000;
      // a line without a point of its own at this moment stands where its last trade before it left it
      setHovered({ t, values: new Map([...series.values()].map(({ event, points }) => [event, points.findLast((p) => p.t <= t)?.r ?? 0])) });
    });
    return () => {
      chart.remove();
      setHovered(null);
    };
  }, [curves]);

  return (
    <section data-testid="r-curve" data-points={curves.map((c) => c.points.length).join(",")}>
      <header className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <h3 className="font-medium">Кривая R</h3>
        {curves.map(({ event, points }) => (
          <span key={event} className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 rounded-full" style={{ background: eventColor(event) }} aria-hidden />
            <span className="text-muted-foreground">{eventLabel(event)}</span>
            <span className="font-mono tabular-nums">{signed(hovered?.values.get(event) ?? points[points.length - 1].r)}</span>
          </span>
        ))}
        {hovered && <time className="ml-auto font-mono text-muted-foreground tabular-nums">{formatCrosshairTime(hovered.t / 1000)}</time>}
      </header>
      <div ref={containerRef} className="mt-1 h-72" />
    </section>
  );
}
