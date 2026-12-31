import { expect, test } from "vitest";
import { fire } from "@/lib/alerts/crossing";
import { alertHint } from "@/lib/hints/derived";
import { makeHint } from "@/lib/hints/rules";
import type { ReversalRow } from "@/lib/reversal/events";
import type { EngineEvent } from "@/lib/screener/engine";
import type { Retest } from "@/lib/screener/retest";
import { defaultSettings } from "@/lib/settings/schema";
import type { WakingRow } from "@/lib/waking/events";
import type { PriceAlert, Settings } from "@/lib/types";
import type { TelegramMessage } from "./sender";
import { TelegramNotifier } from "./notifier";

const ts = 1_800_000_000_000;
const URL_BASE = "http://127.0.0.1:3000";
/** Breakouts and Impulses are warnings: they go to a chat that asks for those. */
const fromWarning = { telegram: { ...defaultSettings().telegram, minSeverity: "warning" as const } };

function setup(over: Partial<Settings> = {}) {
  const sent: TelegramMessage[] = [];
  const settings = { ...defaultSettings(), ...over };
  const notifier = new TelegramNotifier({ sender: { send: (m) => sent.push(m) }, settings: () => settings, baseUrl: URL_BASE });
  const hint = (...hints: ReturnType<typeof makeHint>[]) => notifier.handle({ type: "hint", data: { ts, hints, ended: [] } });
  const rating = (scores: Record<string, number>) => notifier.handle({
    type: "rating", data: { scores: Object.fromEntries(Object.entries(scores).map(([s, sr]) => [s, { sr, side: "long" }])) },
  } as unknown as EngineEvent);
  const confirmedSignal = (symbol: string, sr?: number) => notifier.handle({
    type: "signal", data: { ts, signal: { id: `b-${symbol}`, ts, symbol, kind: "breakout15m", side: "long", state: "confirmed", ...(sr !== undefined && { sr }) } },
  });
  return { notifier, sent, hint, rating, confirmedSignal, texts: () => sent.map((m) => m.text(0)) };
}
const confirmed = (symbol: string, strength = 60) => makeHint({
  ruleId: "H03", ts, symbol, tf: "15m", eventId: `b-${symbol}:confirmed`, payload: { side: "long", level: 100, rvol: 2.4, strength },
});
const impulse = (symbol: string) => makeHint({ ruleId: "H05", ts, symbol, tf: "5m", eventId: `i-${symbol}`, payload: { side: "long", pct: 6.2 } });
const cascade = (symbol: string) => makeHint({ ruleId: "H11", ts, symbol, payload: { liquidated: "long", usdt: 2_000_000 } });

test("a confirmed Breakout reads as in PRD §13.2, with the SR of its own Signal and a link to the chart", () => {
  const { hint, rating, confirmedSignal, texts } = setup(fromWarning);
  rating({ BTCUSDT: 60 });
  confirmedSignal("BTCUSDT", 82.3);
  hint(confirmed("BTCUSDT"));
  expect(texts()).toEqual([
    `⚠️ <b>BTCUSDT</b> 15m · Пробой вверх подтверждён · SR 82 · объём ×2.4\n<a href="${URL_BASE}/?symbol=BTCUSDT&amp;tf=15m">Открыть график</a>`,
  ]);
});

test("from warning: a Breakout needs SR ≥ 75, or Strength without an SR; an Impulse goes with any SR", () => {
  const { hint, rating, texts } = setup(fromWarning);
  rating({ AUSDT: 74.9, BUSDT: 75, CUSDT: 20 });
  hint(confirmed("AUSDT", 99), confirmed("BUSDT"), impulse("CUSDT"), confirmed("DUSDT", 80), confirmed("EUSDT", 70));
  expect(texts().map((t) => t.split("\n")[0])).toEqual([
    "⚠️ <b>BUSDT</b> 15m · Пробой вверх подтверждён · SR 75 · объём ×2.4",
    "⚠️ <b>CUSDT</b> 5m · Импульс +6.2% за 5 мин, риск отката · SR 20",
    "⚠️ <b>DUSDT</b> 15m · Пробой вверх подтверждён · сила 80 · объём ×2.4",
  ]);
});

test("another critical Hint is judged by the last rating; a coin without an SR is left out", () => {
  const { hint, rating, texts } = setup();
  rating({ AUSDT: 80 });
  hint(cascade("AUSDT"), cascade("BUSDT"));
  expect(texts()).toHaveLength(1);
  expect(texts()[0]).toContain("Каскад ликвидаций лонгов");
});

test("only critical by default, so no Breakout and no Impulse; the severity, favorites and a rule's switch are respected", () => {
  const pump = makeHint({ ruleId: "H28", ts, symbol: "SOLUSDT", tf: "5m", payload: { symbol: "SOLUSDT", level: "PH", from: 100, to: 100, beyond: 0, tf: "4h" } });
  const told = (over: Partial<Settings>) => {
    const { hint, rating, texts } = setup(over);
    rating({ BTCUSDT: 90, ETHUSDT: 90, SOLUSDT: 90 });
    hint(pump, impulse("ETHUSDT"), confirmed("ETHUSDT"), cascade("BTCUSDT"));
    return texts().map((t) => /Памп|Импульс|Пробой|Каскад/.exec(t)?.[0]);
  };
  expect(told({})).toEqual(["Каскад"]);
  expect(told(fromWarning)).toEqual(["Памп", "Импульс", "Пробой", "Каскад"]);
  expect(told({ telegram: { ...fromWarning.telegram, favoritesOnly: true }, favorites: ["SOLUSDT"] })).toEqual(["Памп"]);
  expect(told({ ...fromWarning, hints: { H05: { enabled: false, sound: false, minSeverity: "info" } } })).toEqual(["Памп", "Пробой", "Каскад"]);
  expect(told({ telegram: { ...fromWarning.telegram, enabled: false } })).toEqual([]);
  // the browser's own «только избранное» is another setting
  expect(told({ notify: { ...defaultSettings().notify, favoritesOnly: true } })).toEqual(["Каскад"]);
});

test("10% within an hour (H33) goes only to a chat set to warnings, whatever the SR of its coin, and names the coin once", () => {
  const move = makeHint({ ruleId: "H33", ts, symbol: "MEUSDT", tf: "5m", payload: { symbol: "MEUSDT", side: "long", pct: 10.2 } });
  const told = (over: Partial<Settings>) => {
    const { hint, texts } = setup(over);
    hint(move);
    return texts();
  };
  expect(told({})).toEqual([]);
  const [text] = told(fromWarning);
  expect(text).toContain("<b>MEUSDT</b>: +10.2% за час");
  expect(text.split("\n")[0].match(/MEUSDT/g)).toHaveLength(1);
});

test("a plan's cancellation goes when its Trigger did; a plan that does not pay its costs is left out", () => {
  const plan = (ruleId: "H24" | "H25", id: string, extra: object = {}) => makeHint({
    ruleId, ts, symbol: "BTCUSDT", tf: "1m", eventId: `${id}:${ruleId === "H24" ? "trigger" : "cancelled"}`, ...(ruleId === "H24" && { severity: "critical" }),
    payload: { side: "short", price: 100, entry: 100, sl: 101, tp1: 98, rr: 2, e: 70, ...extra },
  });
  const { hint, sent } = setup();
  hint(plan("H24", "r:1"), plan("H24", "r:2", { unpaid: 1 }));
  expect(sent).toHaveLength(1);
  hint(plan("H25", "r:2", { unpaid: 1 }), plan("H25", "r:3"));
  expect(sent).toHaveLength(1);
  hint(plan("H25", "r:1"));
  expect(sent).toHaveLength(2);
  expect(sent[1].text(0)).toContain("отменён");
});

test("a Price Alert goes once, ahead of the others and past every filter, with its note as plain text", () => {
  const { notifier, sent, hint } = setup({ telegram: { ...defaultSettings().telegram, minSr: 100, favoritesOnly: true } });
  const alert: PriceAlert = { id: "a", symbol: "龙虾USDT", kind: "cross", trigger: "close", tf: "1h", repeat: false, price: 0.5, note: "<b>шорт</b> & стоп", createdTs: 0, active: true };
  const firing = fire(alert, ts, "short", 0.49);
  notifier.handle({ type: "alert", data: firing });
  hint(alertHint(firing));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ urgent: true, severity: "critical" });
  expect(sent[0].text(3)).toBe(
    `🔔 Алерт <b>龙虾USDT</b>: закрытие 1h ниже 0.5 · &lt;b&gt;шорт&lt;/b&gt; &amp; стоп · 3 мин назад\n`
    + `<a href="${URL_BASE}/?symbol=${encodeURIComponent("龙虾")}USDT&amp;tf=1h">Открыть график</a>`,
  );
});

const likely = (symbol: string, strength: number, ruleId: "H01" | "H02" = "H01") => makeHint({
  ruleId, ts, symbol, tf: "15m", eventId: `b-${symbol}:preparing`, payload: { side: ruleId === "H01" ? "long" : "short", level: 100, dist: 0.1, strength },
});

test("a likely breakout (strength 60 and more) goes once, past the severity and SR chosen, and says its strength", () => {
  const { hint, rating, texts } = setup();
  rating({ AUSDT: 20 });
  hint(likely("AUSDT", 60), likely("BUSDT", 59, "H02"), likely("CUSDT", 75, "H02"));
  expect(texts().map((t) => t.split("\n")[0])).toEqual([
    "⚠️ <b>AUSDT</b> 15m · Внимание! Возможен пробой вверх (100, 0.1%) · SR 20 · сила 60",
    "⚠️ <b>CUSDT</b> 15m · Внимание! Возможен пробой вниз (100, 0.1%) · сила 75",
  ]);
});

test("a weaker one is asked like any other Hint, and a strong one that passes anyway goes once", () => {
  const { hint, rating, sent } = setup(fromWarning);
  rating({ AUSDT: 90, BUSDT: 90 });
  hint(likely("AUSDT", 40), likely("BUSDT", 80));
  expect(sent).toHaveLength(2);
});

test("likely breakouts off: no H01 or H02 at all; the rule's switch, favorites and the Telegram switch still apply", () => {
  const count = (over: Partial<Settings>) => {
    const { hint, rating, sent } = setup(over);
    rating({ AUSDT: 99 });
    hint(likely("AUSDT", 90), likely("AUSDT", 40, "H02"));
    return sent.length;
  };
  expect(count({ telegram: { ...fromWarning.telegram, likelyBreakout: false } })).toBe(0);
  expect(count(fromWarning)).toBe(2);
  expect(count({ hints: { H01: { enabled: false, sound: false, minSeverity: "info" } } })).toBe(0);
  expect(count({ telegram: { ...defaultSettings().telegram, favoritesOnly: true } })).toBe(0);
  expect(count({ telegram: { ...defaultSettings().telegram, enabled: false } })).toBe(0);
});

test("the retests go past the severity and SR, each by its own switch and «только избранное»", () => {
  const retests: Retest[] = [
    { kind: "level", symbol: "AUSDT", side: "long", price: 0.00000123 },
    { kind: "sloping", symbol: "BUSDT", side: "short", price: 101.5, touches: 3 },
  ];
  const told = (over: Partial<Settings["telegram"]>, favorites: string[] = []) => {
    const { notifier, texts } = setup({ telegram: { ...defaultSettings().telegram, minSr: 100, ...over }, favorites });
    notifier.handle({ type: "retest", data: { ts, retests } });
    return texts();
  };
  expect(told({})).toEqual([
    `↩️ <b>AUSDT</b> 15m · Ретест пробитого уровня 0.00000123 · пробой был вверх\n<a href="${URL_BASE}/?symbol=AUSDT&amp;tf=15m">Открыть график</a>`,
    `↩️ <b>BUSDT</b> 4h · Ретест пробитой 4ч наклонной 101.5 (3 касания) · пробой был вниз\n<a href="${URL_BASE}/?symbol=BUSDT">Открыть график</a>`,
  ]);
  expect(told({ levelRetest: false })).toHaveLength(1);
  expect(told({ slopingRetest: false })[0]).toContain("AUSDT");
  expect(told({ favoritesOnly: true }, ["BUSDT"])[0]).toContain("BUSDT");
  expect(told({ favoritesOnly: true })).toEqual([]);
  expect(told({ enabled: false })).toEqual([]);
});

const awake = (symbol: string, over: Partial<WakingRow> = {}): WakingRow => ({
  symbol, times: 27.4, hourTurnover: 1_415_000, rangePct: 11.6, change24hPct: 9.8, oiChg15mPct: 7, pumps: 26, strong: true, since: ts, sincePct: null, ...over,
});

test("waking coins go past the severity and SR, the pump-prone and the others each by its own switch, off at first", () => {
  const rows = [awake("PIPPINUSDT"), awake("CALMUSDT", { times: 41, change24hPct: -1.2, oiChg15mPct: null, pumps: null, strong: false })];
  const told = (over: Partial<Settings["telegram"]>, favorites: string[] = []) => {
    const { notifier, texts } = setup({ telegram: { ...defaultSettings().telegram, minSr: 100, ...over }, favorites });
    notifier.handle({ type: "wokeUp", data: { ts, rows } });
    return texts();
  };
  expect(told({})).toEqual([]);
  expect(told({ wakingStrong: true })).toEqual([
    `🌅 <b>PIPPINUSDT</b> просыпается · оборот за час ×27 от обычного (1.42M) · цена за 24ч +9.80% · OI за 15 мин +7.00% · склонна к пампам: 26 пампов за год\n<a href="${URL_BASE}/?symbol=PIPPINUSDT&amp;tf=5m">Открыть график</a>`,
  ]);
  expect(told({ waking: true })).toEqual([
    `🌅 <b>CALMUSDT</b> просыпается · оборот за час ×41 от обычного (1.42M) · цена за 24ч -1.20%\n<a href="${URL_BASE}/?symbol=CALMUSDT&amp;tf=5m">Открыть график</a>`,
  ]);
  const both = { wakingStrong: true, waking: true };
  expect(told(both)).toHaveLength(2);
  expect(told({ ...both, favoritesOnly: true }, ["CALMUSDT"])[0]).toContain("CALMUSDT");
  expect(told({ ...both, enabled: false })).toEqual([]);
});

const fallen = (symbol: string, pct: number, coins = 1) => makeHint({
  ruleId: "H34", ts, symbol, tf: "5m", eventId: `f-${symbol}`, payload: { symbol, side: "long", pct, price: 67.1, take: 68.9, stop: 61.2, coins },
});

test("coins that fell with BTC go as one message, at any severity and SR, ahead of the others and for a minute only", () => {
  const { hint, sent, texts } = setup({ telegram: { ...defaultSettings().telegram, btcFall: true } });
  hint(fallen("SOLUSDT", -2.6, 7), fallen("HYPEUSDT", -1.83, 7));
  expect(sent).toMatchObject([{ severity: "critical", urgent: true, staleMin: 1 }]);
  expect(texts()[0].split("\n")).toEqual([
    "📉 Упали за минуту вместе с BTC: 7 монет, самые глубокие",
    `<a href="${URL_BASE}/?symbol=SOLUSDT&amp;tf=5m"><b>SOLUSDT</b></a> -2.6% · вход 67.1 · тейк 68.9 · стоп 61.2`,
    `<a href="${URL_BASE}/?symbol=HYPEUSDT&amp;tf=5m"><b>HYPEUSDT</b></a> -1.8% · вход 67.1 · тейк 68.9 · стоп 61.2`,
    "Лонг по рынку сейчас, выход на тейке или через 10 мин. Через минуту входить поздно",
    "На истории в среднем +0.5% после издержек, в плюсе 7 из 10, худший -54% (558 случаев)",
  ]);
  const one = setup({ telegram: { ...defaultSettings().telegram, btcFall: true } });
  one.hint(fallen("SOLUSDT", -2.6));
  expect(one.texts()[0].split("\n")[0]).toBe("📉 Упала за минуту вместе с BTC");
});

test("a fall with BTC follows its own switch, the rule's one and «только избранное», and leaves the other hints of the second alone", () => {
  const telegram = { ...defaultSettings().telegram, btcFall: true };
  const lines = (over: Partial<Settings>) => {
    const { hint, texts } = setup(over);
    hint(fallen("SOLUSDT", -2.6, 2), cascade("BTCUSDT"), fallen("HYPEUSDT", -1.8, 2));
    return texts().map((t) => t.split("\n").filter((l) => l.includes("вход 67.1")).map((l) => /<b>(\w+)</.exec(l)![1]));
  };
  expect(lines({})).toEqual([]); // off until the trader turns it on
  expect(lines({ telegram })).toEqual([["SOLUSDT", "HYPEUSDT"]]); // BTC has no SR here
  expect(lines({ telegram: { ...telegram, btcFall: false } })).toEqual([]);
  expect(lines({ telegram: { ...telegram, enabled: false } })).toEqual([]);
  expect(lines({ hints: { H34: { enabled: false, sound: true, minSeverity: "info" } } })).toEqual([]);
  expect(lines({ telegram: { ...telegram, favoritesOnly: true }, favorites: ["HYPEUSDT"] })).toEqual([["HYPEUSDT"]]);
  expect(lines({ telegram: { ...telegram, minSeverity: "info" } })).toEqual([["SOLUSDT", "HYPEUSDT"]]);
});

test("no more than 10 waking coins an hour go to the chat; the ones a switch leaves out do not count", () => {
  const { notifier, texts } = setup({ telegram: { ...defaultSettings().telegram, wakingStrong: true } });
  const many = (strong: boolean, at: number) =>
    notifier.handle({ type: "wokeUp", data: { ts: at, rows: Array.from({ length: 12 }, (_, i) => awake(`C${i}USDT`, { strong })) } });
  many(false, ts);
  many(true, ts);
  expect(texts()).toHaveLength(10);
  many(true, ts + 3_599_000);
  expect(texts()).toHaveLength(10);
  many(true, ts + 3_600_000);
  expect(texts()).toHaveLength(20);
});

const advised = { telegram: { ...defaultSettings().telegram, entryAdvice: true, minSr: 100 } };
/** As `reversalHint` makes it from a row whose history did not confirm a profit: info, so critical-only would leave it out. */
const trigger = (extra: object = {}) => makeHint({
  ruleId: "H24", ts, symbol: "BTCUSDT", tf: "1m", eventId: "r:1:trigger", severity: "info",
  payload: { side: "short", entry: 69.37, sl: 69.7, tp1: 68.9, rr: 1.2, e: 74, ...extra },
});
const row = (over: Partial<ReversalRow> = {}, plan: object = {}): ReversalRow => ({
  id: "r:1", ts, symbol: "BTCUSDT", state: "trigger", side: "short", e: 74, calibrated: false, history: null, level: 69.4, trigger: "break",
  reasons: ["3.1σ от VWAP", "CVD не подтвердил вершину", "OI −2.0% <за> колено", "у PDH"],
  plan: { side: "short", entry: 69.37, sl: 69.7, tp: [68.9, 68.5, 68.1], wideStop: false, costs: { feeBps: 4, spreadBps: 1, slippageBps: 1 }, rrNet: [1.2, 2, 3], ...plan },
  ...over,
}) as unknown as ReversalRow;
const reversal = (notifier: TelegramNotifier, ...rows: ReversalRow[]) => notifier.handle({ type: "reversal", data: { ts, rows, removed: [] } });
const link = `<a href="${URL_BASE}/?symbol=BTCUSDT&amp;tf=1m">Открыть график</a>`;
const NOT_CONFIRMED = "По окупаемым планам прибыль на истории не подтверждена";

test("«Рекомендую войти»: side, entry, stop, takes, why and what history says, past the severity and SR, and once", () => {
  const { notifier, sent, hint } = setup(advised);
  reversal(notifier, row());
  hint(trigger());
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ severity: "warning", staleMin: 3 });
  expect(sent[0].text(2)).toBe([
    "🎯 Рекомендую войти: <b>BTCUSDT</b> · ШОРТ · 2 мин назад",
    "Вход 69.37 · стоп 69.7 (0.48%)",
    "TP1 68.9 · TP2 68.5 · TP3 68.1",
    "Почему: 1m закрылась ниже 69.4, 3.1σ от VWAP, CVD не подтвердил вершину, OI −2.0% &lt;за&gt; колено",
    NOT_CONFIRMED,
    link,
  ].join("\n"));
});

test("the history line names what it counted and never says that a profit is confirmed", () => {
  for (const calibrated of [false, true]) {
    const { notifier, hint, texts } = setup(advised);
    reversal(notifier, row({ calibrated, history: { n: 3104, tp1Share: 0.4, expectancyR: calibrated ? 0.3 : -0.24, seR: 0.02 } }));
    hint({ ...trigger(), ...(calibrated && { severity: "critical" as const }) });
    expect(texts()[0]).toContain(`\nНа истории все триггеры шорта: ${calibrated ? "+0,30" : "−0,24"} R после издержек, сделок 3\u00a0104; по окупаемым планам отдельно прибыль не подтверждена\n`);
    expect(texts()[0]).not.toMatch(/подтвердил прибыль|убыточны/);
  }
});

test("«Почему» begins with what set the Trigger off", () => {
  const why = (over: Partial<ReversalRow>) => {
    const { notifier, hint, texts } = setup(advised);
    reversal(notifier, row({ reasons: [], ...over }));
    hint(trigger());
    return /Почему: (.*)/.exec(texts()[0])![1];
  };
  expect(why({ side: "long" })).toBe("1m закрылась выше 69.4");
  expect(why({ trigger: "sweep" })).toBe("5m сняла ликвидность и вернулась за уровень");
});

test("a critical Trigger keeps its place in the queue", () => {
  const { hint, sent } = setup(advised);
  hint({ ...trigger(), severity: "critical" });
  expect(sent[0].severity).toBe("critical");
});

test("a stop too wide is not advised: the Hint goes, with its cancellation, only as the ordinary filters let it", () => {
  const told = (over: Partial<Settings>) => {
    const { notifier, hint, texts } = setup(over);
    reversal(notifier, row({}, { wideStop: true }));
    hint(trigger());
    hint(makeHint({ ruleId: "H25", ts, symbol: "BTCUSDT", tf: "1m", eventId: "r:1:cancelled", payload: { side: "short", price: 70 } }));
    return texts();
  };
  expect(told(advised)).toEqual([]);
  const ordinary = told({ telegram: { ...advised.telegram, minSeverity: "info", minSr: 0 } });
  expect(ordinary).toHaveLength(2);
  expect(ordinary[0]).toContain("Триггер шорта");
  expect(ordinary[0]).not.toContain("Рекомендую");
});

test("without its row the advice still goes, from the Hint alone; the rows of an earlier second are forgotten", () => {
  const { notifier, hint, texts } = setup(advised);
  reversal(notifier, row());
  notifier.handle({ type: "tickers", data: { ts, tickers: [] } });
  hint(trigger());
  expect(texts()).toEqual([[
    "🎯 Рекомендую войти: <b>BTCUSDT</b> · ШОРТ",
    "Вход 69.37 · стоп 69.7 (0.48%)",
    "TP1 68.9",
    "Почему: триггер разворота",
    NOT_CONFIRMED,
    link,
  ].join("\n")]);
});

test("advice off is as before; on, an unpaid plan, another coin, the rule's switch and Telegram's still silence it", () => {
  const told = (over: Partial<Settings>, extra: object = {}) => {
    const { hint, texts } = setup(over);
    hint(trigger(extra));
    return texts();
  };
  expect(told({ telegram: { ...advised.telegram, entryAdvice: false } })).toEqual([]);
  expect(told({ telegram: { ...advised.telegram, entryAdvice: false, minSeverity: "info" } })[0]).toContain("Триггер шорта");
  expect(told(advised, { unpaid: 1 })).toEqual([]);
  expect(told({ telegram: { ...advised.telegram, favoritesOnly: true } })).toEqual([]);
  expect(told({ telegram: { ...advised.telegram, favoritesOnly: true }, favorites: ["BTCUSDT"] })).toHaveLength(1);
  expect(told({ ...advised, hints: { H24: { enabled: false, sound: false, minSeverity: "info" } } })).toEqual([]);
  expect(told({ telegram: { ...advised.telegram, enabled: false } })).toEqual([]);
});

test("a plan sent as advice has its cancellation sent too", () => {
  const { hint, sent } = setup(advised);
  hint(trigger());
  hint(makeHint({ ruleId: "H25", ts, symbol: "BTCUSDT", tf: "1m", eventId: "r:1:cancelled", payload: { side: "short", price: 70 } }));
  expect(sent).toHaveLength(2);
  expect(sent[1].text(0)).toContain("отменён");
});
