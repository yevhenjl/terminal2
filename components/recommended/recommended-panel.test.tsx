// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RatingEvent, ScalpRatingRow } from "@/lib/rating/events";
import type { InPlayRow } from "@/lib/in-play/events";
import type { WakingRow } from "@/lib/waking/events";
import type { ReversalRow } from "@/lib/reversal/events";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import { RecommendedButton } from "./recommended-button";
import { RecommendedPanel } from "./recommended-panel";

afterEach(() => { cleanup(); localStorage.clear(); });

const row = (symbol: string, over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: `id-${symbol}`, symbol, side: "long", state: "active", m5Pct: 5.53, r5Pct: 4.1, since: Date.now() - 1000, tailSince: null, oiChg15mPct: null, rvol5m: null, ...over,
});

test("rows show symbol, direction, M₅, R₅ and time, newest first; a tail row says how long ago", () => {
  const now = Date.now();
  render(
    <RecommendedPanel
      impulses={[
        row("SOLUSDT", { since: now - 7 * 60_000 - 5000, state: "tail", tailSince: now - 60_000 }),
        row("PEPEUSDT", { side: "short", m5Pct: -6.2, r5Pct: null, since: now - 1000 }),
      ]}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const rows = screen.getAllByTestId("impulse-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["PEPEUSDT", "SOLUSDT"]);
  expect(rows[0].textContent).toContain("▼ вниз");
  expect(rows[0].textContent).toContain("-6.20%");
  expect(rows[0].textContent).toContain("—");
  expect(rows[1].dataset.state).toBe("tail");
  expect(rows[1].textContent).toContain("+5.53%");
  expect(rows[1].textContent).toMatch(/сигнал 7 мин назад/);
});

test("a row click opens the symbol and the panel stays; Esc closes it", () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(<RecommendedPanel impulses={[row("SOLUSDT")]} initialTab="impulse" activeSymbol="BTCUSDT" onSelect={onSelect} onClose={onClose} />);
  fireEvent.click(screen.getByTestId("impulse-row"));
  expect(onSelect).toHaveBeenCalledWith("SOLUSDT");
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalled();
});

test("an empty tab says so", () => {
  render(<RecommendedPanel impulses={[]} initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.getByTestId("impulse-empty")).toBeTruthy();
});

test("the button shows the count and pulses (a new element) on every new Signal", () => {
  const { rerender } = render(<RecommendedButton count={0} pulse={0} open={false} onToggle={() => {}} />);
  const before = screen.getByTestId("recommended-count");
  expect(before.className).not.toContain("signal-pulse");
  rerender(<RecommendedButton count={2} pulse={1} open={false} onToggle={() => {}} />);
  const after = screen.getByTestId("recommended-count");
  expect(after.textContent).toBe("2");
  expect(after.className).toContain("signal-pulse");
  expect(after).not.toBe(before);
});

test("the ΔOI 15м column shows Bybit's change, or «нет данных» without it", () => {
  render(
    <RecommendedPanel
      impulses={[row("SOLUSDT", { oiChg15mPct: 2.5 }), row("DOGEUSDT", { since: Date.now() - 5000, oiChg15mPct: null })]}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const cells = screen.getAllByTestId("impulse-oi").map((c) => c.textContent);
  expect(cells).toEqual(["+2.50%", "нет данных"]);
});

const breakout = (symbol: string, over: Partial<BreakoutRow> = {}): BreakoutRow => ({
  id: `b-${symbol}`, symbol, side: "long", state: "breaking", level: 187.42, price: 187.8, distPct: 0.21, distAtr: 0.35, rvol: 2.4,
  oiChg3Pct: 1.8, strength: 78, overheated: false, since: Date.now() - 60_000, stateSince: Date.now() - 30_000, ...over,
});

test("Breakout tabs: long and short apart, by strength; status, level, distance, RVOL, ΔOI 45 min, strength", () => {
  render(
    <RecommendedPanel
      impulses={[]}
      breakouts={[
        breakout("SOLUSDT", { strength: 78 }),
        breakout("ETHUSDT", { strength: 85, state: "confirmed", overheated: true }),
        breakout("PEPEUSDT", { side: "short", state: "preparing", level: 0.0123456, distPct: -0.2, distAtr: -0.15, strength: 40, oiChg3Pct: null }),
      ]}
      warmup={{ ready: 120, total: 480 }}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.getByTestId("recommended-tab-breakoutLong").textContent).toBe("Пробой ЛОНГ 2");
  expect(screen.getByTestId("recommended-tab-breakoutShort").textContent).toBe("Пробой ШОРТ 1");
  fireEvent.click(screen.getByTestId("recommended-tab-breakoutLong"));
  const rows = screen.getAllByTestId("breakout-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["ETHUSDT", "SOLUSDT"]);
  expect(rows[0].textContent).toContain("Подтверждён");
  expect(rows[0].textContent).toContain("перегрет");
  expect(rows[1].textContent).toContain("Пробой");
  expect(rows[1].textContent).toContain("187.42");
  expect(rows[1].textContent).toContain("+0.21% · +0.35");
  expect(rows[1].textContent).toContain("2.4×");
  expect(rows[1].textContent).toContain("+1.80%");
  expect(screen.getByTestId("breakout-warmup").textContent).toContain("120 из 480");

  fireEvent.click(screen.getByTestId("recommended-tab-breakoutShort"));
  const [short] = screen.getAllByTestId("breakout-row");
  expect(short.textContent).toContain("Готовится");
  expect(short.textContent).toContain("0.0123456");
  expect(short.textContent).toContain("-0.20% · -0.15");
});

test("a Breakout row click opens 5m with the level, a double click 15m", () => {
  const onOpenBreakout = vi.fn();
  render(
    <RecommendedPanel impulses={[]} breakouts={[breakout("SOLUSDT")]} activeSymbol="BTCUSDT" onSelect={() => {}} onOpenBreakout={onOpenBreakout} onClose={() => {}} initialTab="breakoutLong" />,
  );
  const row = screen.getByTestId("breakout-row");
  fireEvent.click(row);
  expect(onOpenBreakout).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: "SOLUSDT", level: 187.42 }), "5m");
  fireEvent.doubleClick(row);
  expect(onOpenBreakout).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: "SOLUSDT" }), "15m");
});

test("the Impulse tab shows the RVOL of the forming 5m candle", () => {
  render(<RecommendedPanel impulses={[row("SOLUSDT", { rvol5m: 3.17 })]} initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.getByTestId("impulse-rvol").textContent).toBe("3.2×");
});

const features: ScalpRatingRow["features"] = {
  er12: 0.62, costRatio: 0.2, natr5: 0.55, rvolTod1h: 2.4, rvolSource: "tod", beta: 1.1, rs: 0.8, chop: 40, spreadBps: 1.2,
  quoteVol24h: 300_000_000, oiChg15m: 1, oiChg1h: 3, cvd1h: 1000, funding8h: 0.01, hourReturnPct: 1.5,
};
const ratingRow = (symbol: string, rank: number, over: Partial<ScalpRatingRow> = {}): ScalpRatingRow => ({
  rank, symbol, sr: 80 - rank, srRaw: 80 - rank, side: "long", sideSince: null, sideFlips: 0, dSource: "hourReturn", signal: null,
  components: { eff: 1, cost: 0.75, liq: 0.8 }, points: { eff: 30, cost: 22.5, liq: 16 },
  penalties: [], features, reasons: ["ER 0.62", "спред 1.2 bps", "оборот 300M"], expectancyR: null, hitRate: null, calibrated: false, ...over,
});
const rating = (rows: ScalpRatingRow[], warmup = { ready: 10, total: 10 }, gaps: RatingEvent["gaps"] = []): RatingEvent => ({
  ts: 1, rows, scores: Object.fromEntries(rows.map((r) => [r.symbol, { sr: r.sr, side: r.side }])), betas: {}, warmup, calibrated: false, gaps,
});

test("Breakout tabs sort by the symbol's SR and show it; a row without SR goes last with «—»", () => {
  const scores = { SOLUSDT: { sr: 81.4, side: "long" as const }, ETHUSDT: { sr: 55, side: "long" as const }, DOGEUSDT: { sr: 99, side: "short" as const } };
  render(
    <RecommendedPanel
      impulses={[]}
      breakouts={[breakout("ETHUSDT", { strength: 95 }), breakout("DOGEUSDT", { strength: 99 }), breakout("SOLUSDT", { strength: 60 })]}
      rating={{ ...rating([]), scores }}
      initialTab="breakoutLong" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const rows = screen.getAllByTestId("breakout-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["SOLUSDT", "ETHUSDT", "DOGEUSDT"]);
  expect(screen.getAllByTestId("signal-sr").map((c) => c.textContent)).toEqual(["81", "55", "—"]);
});

test("the Impulse tab shows the SR column, the order stays by signal time", () => {
  const now = Date.now();
  render(
    <RecommendedPanel
      impulses={[row("SOLUSDT", { since: now - 5000 }), row("PEPEUSDT", { since: now - 1000 })]}
      rating={{ ...rating([]), scores: { SOLUSDT: { sr: 90.2, side: "long" } } }}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.getAllByTestId("impulse-row").map((r) => r.dataset.symbol)).toEqual(["PEPEUSDT", "SOLUSDT"]);
  expect(screen.getAllByTestId("signal-sr").map((c) => c.textContent)).toEqual(["—", "90"]);
});

test("«Топ для скальпа» opens by default: rank, symbol, SR with bar, direction, signal badge, reasons, NATR, spread, «—» expectancy", () => {
  localStorage.setItem("scalp.view.topOrder", "sr");
  const onSelect = vi.fn();
  render(
    <RecommendedPanel
      impulses={[]}
      rating={rating([
        ratingRow("SOLUSDT", 1, { sr: 72.4, side: "short", dSource: "signal", signal: { kind: "breakout15m", state: "breaking", strength: 78 } }),
        ratingRow("ETHUSDT", 2),
      ])}
      activeSymbol="BTCUSDT" onSelect={onSelect} onClose={() => {}}
    />,
  );
  expect(screen.getByTestId("recommended-tab-top").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByTestId("sr-uncalibrated").textContent).toBe("не откалиброван");
  const rows = screen.getAllByTestId("top-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["SOLUSDT", "ETHUSDT"]);
  expect(rows[0].textContent).toContain("SOL");
  expect(screen.getAllByTestId("top-sr")[0].textContent).toBe("72");
  expect(screen.getAllByTestId("top-side")[0].textContent).toBe("▼");
  expect(screen.getAllByTestId("top-signal")[0].textContent).toBe("Пробой78");
  expect(screen.getAllByTestId("top-signal")[1].textContent).toBe("—");
  expect(screen.getAllByTestId("top-reasons")[0].textContent).toBe("ER 0.62спред 1.2 bpsоборот 300M");
  expect(rows[0].textContent).toContain("0.55");
  expect(rows[0].textContent).toContain("1.2");
  expect(screen.getAllByTestId("top-expectancy")[0].textContent).toBe("—");
  fireEvent.click(rows[1]);
  expect(onSelect).toHaveBeenCalledWith("ETHUSDT");
});

const withCost = (symbol: string, rank: number, costRatio: number | null, over: Partial<ScalpRatingRow> = {}) =>
  ratingRow(symbol, rank, { ...over, features: { ...features, costRatio } });
const topPanel = (rows: ScalpRatingRow[], ts = 1) => (
  <RecommendedPanel impulses={[]} rating={{ ...rating(rows), ts }} activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />
);
const shownTop = () => screen.getAllByTestId("top-row").map((r) => r.dataset.symbol);

test("«Топ для скальпа» puts the coins that go furthest for the costs first; by SR on a click, and it remembers that", () => {
  const rows = [withCost("QUIETUSDT", 1, 0.8), withCost("WIDEUSDT", 2, 0.2), withCost("BLINDUSDT", 3, null)];
  const { unmount } = render(topPanel(rows));
  expect(shownTop()).toEqual(["WIDEUSDT", "QUIETUSDT", "BLINDUSDT"]);
  expect(screen.getAllByTestId("top-move").map((c) => c.textContent)).toEqual(["5.0×", "1.3×", "—"]);
  fireEvent.click(screen.getByTestId("top-order-sr"));
  expect(shownTop()).toEqual(["QUIETUSDT", "WIDEUSDT", "BLINDUSDT"]);
  unmount();
  render(topPanel(rows));
  expect(shownTop()[0]).toBe("QUIETUSDT");
});

test("a side younger than half an hour is pale and says how long it has held and how often it changed", () => {
  const ts = 1_800_000_000_000;
  render(topPanel([withCost("NEWUSDT", 1, 0.2, { sideSince: ts - 12 * 60_000, sideFlips: 5 }), withCost("OLDUSDT", 2, 0.3, { sideSince: ts - 90 * 60_000, sideFlips: 1 })], ts));
  const [fresh, old] = screen.getAllByTestId("top-side");
  expect([fresh.dataset.fresh, old.dataset.fresh]).toEqual(["true", "false"]);
  expect(fresh.title).toContain("держится 12 мин, смен за 4 ч: 5");
  expect(old.className).toContain("emerald");
});

test("Breakouts confirmed by one candle are one closed line under the others; a click opens it", () => {
  const t = 2_000_000 * 15 * 60_000;
  const pack = ["AUSDT", "BUSDT", "CUSDT", "DUSDT"].map((s) => breakout(s, { state: "confirmed", stateSince: t + 500 }));
  render(<RecommendedPanel impulses={[]} breakouts={[...pack, breakout("OWNUSDT", { state: "breaking" })]} initialTab="breakoutLong" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  const shown = () => screen.getAllByTestId("breakout-row").map((r) => r.dataset.symbol);
  expect(shown()).toEqual(["OWNUSDT"]);
  expect(screen.getByTestId("breakout-pack").textContent).toMatch(/Ход рынка в \d\d:\d\d: 4 монеты вместе/);
  expect(screen.getByTestId("recommended-tab-breakoutLong").textContent).toContain("5");
  fireEvent.click(screen.getByTestId("breakout-pack"));
  expect(shown()).toHaveLength(5);
});

test("a calibrated rating has no mark, and every row the R and the share of takes of its decile", () => {
  const rows = [ratingRow("SOLUSDT", 1, { expectancyR: 0.124, hitRate: 0.613, calibrated: true }), ratingRow("ETHUSDT", 2, { expectancyR: -0.2, hitRate: 0.4, calibrated: true })];
  render(<RecommendedPanel impulses={[]} rating={{ ...rating(rows), calibrated: true }} activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.queryByTestId("sr-uncalibrated")).toBeNull();
  expect(screen.getAllByTestId("top-expectancy").map((cell) => cell.textContent)).toEqual(["+0.1261%", "-0.2040%"]);
});

test("hovering SR shows every component (missing ones say so) and the penalties", () => {
  render(
    <RecommendedPanel
      impulses={[]}
      rating={rating([ratingRow("SOLUSDT", 1, { penalties: [{ code: "chop", points: 10 }] })])}
      activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.queryByTestId("sr-breakdown")).toBeNull();
  fireEvent.mouseEnter(screen.getByTestId("top-sr"));
  const box = screen.getByTestId("sr-breakdown");
  expect(screen.getByTestId("sr-component-eff").textContent).toContain("1.00 → +30.0");
  expect(screen.getByTestId("sr-component-act").textContent).toContain("нет данных");
  expect(screen.getByTestId("sr-penalty-chop").textContent).toContain("−10");
  expect(box.textContent).toContain("по движению за час");
  fireEvent.mouseLeave(screen.getByTestId("top-sr"));
  expect(screen.queryByTestId("sr-breakdown")).toBeNull();
});

test("«Топ для скальпа» while warming up says how many symbols are ready", () => {
  render(<RecommendedPanel impulses={[]} rating={rating([], { ready: 3, total: 80 })} activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.getByTestId("top-warmup").textContent).toContain("3 из 80");
  expect(screen.getByTestId("top-empty")).toBeTruthy();
});

test("the breakdown opens from the keyboard too, and a feed with no data at all is named above the table", () => {
  render(
    <RecommendedPanel
      impulses={[]} rating={rating([ratingRow("SOLUSDT", 1)], undefined, ["spread"])}
      activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.getByTestId("top-gaps").textContent).toContain("спред");
  const sr = screen.getByTestId("top-sr");
  fireEvent.focus(sr);
  expect(screen.getByTestId("sr-breakdown")).toBeTruthy();
  expect(sr.getAttribute("aria-describedby")).toBe("sr-breakdown");
  fireEvent.blur(sr);
  expect(screen.queryByTestId("sr-breakdown")).toBeNull();
});

test("the Impulse tab shows the state of the Reversal Setup and its E; the reasons are in the tooltip", () => {
  const reversal = (symbol: string, over: Partial<ReversalRow>): ReversalRow => ({
    id: symbol, ts: 1, symbol, state: "exhaustion", e: 78.6, components: {}, reasons: ["у PDH"], calibrated: false, side: "short",
    a: { t: 0, price: 99 }, b: { t: 1, price: 106 }, level: null, oneMinute: "ok", noData: [], since: 1, tp1At: null, history: null, ...over,
  });
  const symbols = ["AUSDT", "BUSDT", "CUSDT", "DUSDT", "EUSDT"];
  render(
    <RecommendedPanel
      impulses={symbols.map((s, i) => row(s, { since: 1000 - i }))}
      reversals={[
        reversal("AUSDT", { state: "trendAlive", e: 21.4 }), reversal("BUSDT", { oneMinute: "none" }), reversal("CUSDT", { state: "trigger" }),
        reversal("DUSDT", { state: "cancelled" }),
      ]}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const cells = screen.getAllByTestId("impulse-reversal");
  expect(cells.map((c) => c.textContent)).toEqual(["Тренд жив 21", "Истощение 79", "Триггер 79", "Отмена", "—"]);
  expect(cells[1].title).toBe("Истощение: ждите слом структуры, потом шорт; нет 1m данных. Оценка истощения E 79 из 100: у PDH");
  expect(cells[2].title).not.toContain("нет 1m данных");
});

test("«Монеты в игре»: range, low and high, turnover and funding, no side in text or colour; a row click opens the symbol", () => {
  const onSelect = vi.fn();
  const rows: InPlayRow[] = [
    { symbol: "EVAAUSDT", rangePct: 63.456, low24h: 0.000012, high24h: 0.0000196, quoteVolume24h: 120_000_000, funding8hPct: -0.4321 },
    { symbol: "INITUSDT", rangePct: 41, low24h: 1, high24h: 1.41, quoteVolume24h: 7_500_000, funding8hPct: null },
  ];
  const panel = (inPlay: { ts: number; rows: InPlayRow[] } | null) => (
    <RecommendedPanel impulses={[]} inPlay={inPlay} initialTab="inPlay" activeSymbol="INITUSDT" onSelect={onSelect} onClose={() => {}} />
  );
  const { rerender } = render(panel({ ts: 1, rows }));
  const shown = screen.getAllByTestId("in-play-row");
  expect(shown.map((r) => r.textContent)).toEqual(["1EVAA63.5%0.000012 – 0.0000196120M-0.4321%", "2INIT41.0%1 – 1.417.5M—"]);
  expect(shown[1].getAttribute("aria-current")).toBe("true");
  expect(screen.getByTestId("in-play-note").textContent).toContain(
    "за следующие 4 часа уходила на 12% и больше вверх или вниз в 32% случаев, у любой монеты с оборотом от 5M в 3,7%",
  );
  for (const r of shown) expect(r.outerHTML).not.toMatch(/emerald|green|red-|rose|▲|▼|↑|↓|лонг|шорт|вверх|вниз/i);
  fireEvent.click(shown[0]);
  expect(onSelect).toHaveBeenCalledWith("EVAAUSDT");
  rerender(panel(null));
  expect(screen.getByTestId("in-play-empty").textContent).toContain("Список появится");
  rerender(panel({ ts: 2, rows: [] }));
  expect(screen.getByTestId("in-play-empty").textContent).toContain("от 5M USDT");
});

test("«Просыпаются»: turnover to the usual, pumps a year and the mark of pump-prone coins, no side in text or colour; a row click opens the symbol", () => {
  const onSelect = vi.fn();
  const row = (over: Partial<WakingRow>): WakingRow => ({
    symbol: "PIPPINUSDT", times: 27.4, hourTurnover: 1_415_000, rangePct: 11.64, change24hPct: 9.8, oiChg15mPct: 7.01, pumps: 26, strong: true, since: new Date(2026, 11, 27, 12, 32).getTime(), sincePct: 2.4, ...over,
  });
  const panel = (waking: { ts: number; rows: WakingRow[]; known?: number } | null) => (
    <RecommendedPanel impulses={[]} waking={waking && { known: 510, total: 511, ...waking }} initialTab="waking" activeSymbol="INITUSDT" onSelect={onSelect} onClose={() => {}} />
  );
  const { rerender } = render(panel({ ts: 1, rows: [row({}), row({ symbol: "INITUSDT", times: 40, change24hPct: -3, oiChg15mPct: null, pumps: null, strong: false })] }));
  const shown = screen.getAllByTestId("waking-row");
  expect(shown.map((r) => r.textContent)).toEqual(["PIPPIN★×271.42M+9.80%11.6%+7.01%2612:32 +2.40%", "INIT×401.42M-3.00%11.6%——12:32 +2.40%"]);
  expect(screen.getByLabelText("склонна к пампам").title).toBe("Склонна к пампам: 26 пампов за год");
  expect(screen.getByTestId("recommended-tab-waking").textContent).toBe("Просыпаются 2");
  expect(screen.getByTestId("waking-note").textContent).toContain("вверх или вниз в 23% случаев, монеты с обычным оборотом и таким же размахом в 21%. Склонные к пампам (★) ходят сильнее всегда: 31% и 32%");
  for (const r of shown) expect(r.outerHTML).not.toMatch(/emerald|green|red-|rose|▲|▼|↑|↓|лонг|шорт|вверх|вниз/i);
  fireEvent.click(shown[0]);
  expect(onSelect).toHaveBeenCalledWith("PIPPINUSDT");
  rerender(panel(null));
  expect(screen.getByTestId("waking-empty").textContent).toContain("Список появится");
  rerender(panel({ ts: 2, rows: [] }));
  expect(screen.getByTestId("waking-empty").textContent).toContain("Сейчас ни одна монета");
  rerender(panel({ ts: 3, rows: [], known: 40 }));
  expect(screen.getByTestId("waking-empty").textContent).toBe("Загружаются обороты за последний час: готово 40 из 511 монет");
});

test("the Impulse and Breakout tabs say what such Signals gave on history; the other tabs and an unanswered request say nothing", () => {
  const history = (n: number, avgR: number) => ({ n, avgR, seR: 0.03, coins: 30, from: Date.UTC(2026, 7, 23), to: Date.UTC(2026, 11, 21) });
  const props = { impulses: [], activeSymbol: "BTCUSDT", onSelect: () => {}, onClose: () => {}, initialTab: "impulse" as const };
  const { rerender } = render(<RecommendedPanel {...props} />);
  expect(screen.queryByTestId("signal-history")).toBeNull();
  rerender(<RecommendedPanel {...props} history={{ impulse5m: history(1200, -0.15), breakout15m: history(3000, -0.5) }} />);
  const line = () => screen.getByTestId("signal-history").textContent;
  expect(line()).toContain("На истории: −0,15 ± 0,06 R");
  expect(line()).toContain("сигнал убыточен");
  for (const tab of ["breakoutLong", "breakoutShort"]) {
    fireEvent.click(screen.getByTestId(`recommended-tab-${tab}`));
    expect(line()).toContain("Подтверждённый Пробой на истории: −0,50 ± 0,06 R");
  }
  fireEvent.click(screen.getByTestId("recommended-tab-top"));
  expect(screen.queryByTestId("signal-history")).toBeNull();
  rerender(<RecommendedPanel {...props} history={{ impulse5m: null, breakout15m: null }} />);
  fireEvent.click(screen.getByTestId("recommended-tab-impulse"));
  expect(line()).toBe("На истории: нет данных");
});

test("a move of 10% within an hour stands among the Impulses under «1ч», with its own move; a click opens the coin without a plan", () => {
  const now = Date.now();
  const onSelect = vi.fn();
  const onOpenImpulse = vi.fn();
  render(
    <RecommendedPanel
      impulses={[row("SOLUSDT", { since: now - 60_000 })]}
      hourMoves={[{ id: "m", symbol: "MEUSDT", side: "long", state: "active", m60Pct: 10.4, since: now - 1000, tailSince: null, oiChg15mPct: 3.2 }]}
      initialTab="impulse" activeSymbol="BTCUSDT" onSelect={onSelect} onOpenImpulse={onOpenImpulse} onClose={() => {}}
    />,
  );
  expect(screen.getByTestId("recommended-tab-impulse").textContent).toContain("2");
  const hour = screen.getByTestId("hour-move-row");
  expect(hour.compareDocumentPosition(screen.getByTestId("impulse-row")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // newer first
  expect(hour.textContent).toContain("1ч ME");
  expect(screen.getByText("1ч").title).toContain("45 из 100"); // the side is where it went, no advice: `.scratch/arena-hour-move/RESULTS.md`
  expect(hour.textContent).toContain("+10.40%");
  expect(hour.textContent).toContain("+3.20%");
  fireEvent.click(hour);
  expect(onSelect).toHaveBeenCalledWith("MEUSDT");
  expect(onOpenImpulse).not.toHaveBeenCalled();
});
