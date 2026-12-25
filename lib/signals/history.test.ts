import { expect, test } from "vitest";
import { hintSignal, signalHistoryText, type SignalHistory } from "./history";

const of = (over: Partial<SignalHistory> = {}): SignalHistory =>
  ({ n: 1200, avgR: -0.15, seR: 0.03, coins: 30, from: Date.UTC(2026, 7, 23), to: Date.UTC(2026, 11, 21), ...over });
const verdict = (over: Partial<SignalHistory>) => signalHistoryText(of(over)).verdict;

test("the numbers, what they mean, and what they were counted on", () => {
  const { text, verdict: what, title } = signalHistoryText(of());
  expect(`${text}${what}`.replace(/\s/g, " ")).toBe("−0,15 ± 0,06 R после издержек (n = 1 200), сигнал убыточен");
  expect(title).toContain("монет 30, 23.08.2026 – 20.12.2026"); // `to` is the end of the last day
});

test("the verdict turns at 200 trades and at two standard errors", () => {
  expect(verdict({ n: 199 })).toBe("сделок мало");
  expect(verdict({ n: 200 })).toBe("сигнал убыточен");
  expect(verdict({ avgR: -0.06 })).toBe("преимущество не подтверждено");
  expect(verdict({ avgR: -0.061 })).toBe("сигнал убыточен");
  expect(verdict({ avgR: 0.06 })).toBe("преимущество не подтверждено");
  expect(verdict({ avgR: 0.061 })).toBe("прибыль больше ошибки");
});

test("without an error nothing is claimed; without a run it says so and never looks good", () => {
  const unknown = signalHistoryText(of({ avgR: 0.5, seR: null }));
  expect(unknown.verdict).toBe("преимущество не подтверждено");
  expect(unknown.text).not.toContain("±");
  expect(signalHistoryText(null)).toMatchObject({ text: "", verdict: "нет данных", tone: "" });
});

test("H05 speaks of the Impulse, H03 of the confirmed Breakout, the others of neither", () => {
  expect(["H05", "H03", "H01", "H04", "H28"].map(hintSignal)).toEqual(["impulse5m", "breakout15m", null, null, null]);
});
