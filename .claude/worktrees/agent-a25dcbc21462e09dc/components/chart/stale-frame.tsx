/** Yellow frame over the chart when no data has arrived for 5 s (PRD §15 «Индикация состояния»). */
export function StaleFrame({ stale }: { stale: boolean }) {
  if (!stale) return null;
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 border-2 border-yellow-500"
      data-testid="stale-frame"
    >
      <span className="absolute left-2 top-2 rounded bg-yellow-500 px-2 py-0.5 text-xs font-semibold text-black">
        данные устарели
      </span>
    </div>
  );
}
