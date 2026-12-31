// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { defaultSettings } from "@/lib/settings/schema";
import { SettingsPanel } from "./settings-panel";

// `/api/telegram`: not set up, unless a test says otherwise
const telegram = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  telegram.mockImplementation(async () => Response.json({ configured: false, queued: 0, lastError: null }));
  vi.stubGlobal("fetch", telegram);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const setup = (over: Partial<Parameters<typeof SettingsPanel>[0]> = {}) => {
  const onChange = vi.fn();
  const onClose = vi.fn();
  render(<SettingsPanel settings={defaultSettings()} saveError={null} onChange={onChange} onClose={onClose} {...over} />);
  return { onChange, onClose };
};

test("shows the current values of the settings", () => {
  setup();
  expect((screen.getByLabelText("Риск на сделку, USDT") as HTMLInputElement).value).toBe("10");
  expect((screen.getByLabelText("Фибоначчи: ориентация") as HTMLSelectElement).value).toBe("extension");
});

test("a changed risk is saved when the field loses focus", () => {
  const { onChange } = setup();
  const input = screen.getByLabelText("Риск на сделку, USDT");
  fireEvent.change(input, { target: { value: "25" } });
  expect(onChange).not.toHaveBeenCalled(); // typing "2" on the way to "25" must not save
  fireEvent.blur(input);
  expect(onChange).toHaveBeenCalledWith({ riskUsdt: 25 });
});

test("a risk that is not a positive number is not saved and the field returns to the stored value", () => {
  const { onChange } = setup();
  const input = screen.getByLabelText("Риск на сделку, USDT") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "-3" } });
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe("10");
});

test("the deposit takes 0, which is «not set»", () => {
  const { onChange } = setup({ settings: { ...defaultSettings(), depositUsdt: 200 } });
  const input = screen.getByLabelText(/^Депозит, USDT/);
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.blur(input);
  expect(onChange).toHaveBeenCalledWith({ depositUsdt: 0 });
});

test("choosing an option in a list saves it at once", () => {
  const { onChange } = setup();
  fireEvent.change(screen.getByLabelText("Фибоначчи: ориентация"), { target: { value: "retracement" } });
  expect(onChange).toHaveBeenCalledWith({ fibOrientation: "retracement" });
});

test("Esc and the close button close the panel", () => {
  const { onClose } = setup();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("a save error is shown", () => {
  setup({ saveError: "riskUsdt: too small" });
  expect(screen.getByRole("alert").textContent).toContain("riskUsdt: too small");
});

test("notifications: toggles and threshold save the whole `notify`, permission is asked only by the button", async () => {
  const requestPermission = vi.fn(() => Promise.resolve("granted" as NotificationPermission));
  const Fake = Object.assign(function Notification() {}, { permission: "default", requestPermission });
  vi.stubGlobal("Notification", Fake);
  try {
    const onTestSound = vi.fn();
    const { onChange } = setup({ onTestSound });
    const base = defaultSettings().notify;
    expect(requestPermission).not.toHaveBeenCalled();
    expect(screen.getByTestId("notify-permission").dataset.permission).toBe("default");

    fireEvent.click(screen.getByLabelText("Только избранное"));
    expect(onChange).toHaveBeenLastCalledWith({ notify: { ...base, favoritesOnly: true } });
    fireEvent.click(screen.getByLabelText("Звук (M — вкл/выкл)"));
    expect(onChange).toHaveBeenLastCalledWith({ notify: { ...base, sound: false } });

    const threshold = screen.getByLabelText("Пробой: SR не ниже (0–100)");
    fireEvent.change(threshold, { target: { value: "120" } });
    fireEvent.blur(threshold);
    expect(onChange).toHaveBeenCalledTimes(2); // out of range: not saved
    fireEvent.change(threshold, { target: { value: "0" } });
    fireEvent.blur(threshold);
    expect(onChange).toHaveBeenLastCalledWith({ notify: { ...base, minSr: 0 } });

    const volume = screen.getByLabelText(/Громкость/);
    fireEvent.change(volume, { target: { value: "30" } });
    expect(onChange).toHaveBeenCalledTimes(3); // dragging does not save
    fireEvent.pointerUp(volume);
    expect(onChange).toHaveBeenLastCalledWith({ notify: { ...base, volume: 0.3 } });

    fireEvent.click(screen.getByRole("button", { name: "шорт" }));
    expect(onTestSound).toHaveBeenCalledWith("short", base.volume);

    fireEvent.click(screen.getByRole("button", { name: "Разрешить" }));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await screen.findByText("Уведомления разрешены");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("SR weights: a changed weight saves the whole `srWeights`; all zero is not taken; «По умолчанию» restores", () => {
  const base = defaultSettings().srWeights;
  const { onChange } = setup();
  expect(screen.getByTestId("sr-weights-sum").textContent).toContain("Сумма 100");
  expect((screen.getByRole("button", { name: "По умолчанию" }) as HTMLButtonElement).disabled).toBe(true);
  const eff = screen.getByLabelText("Направленность (ER)");
  fireEvent.change(eff, { target: { value: "40" } });
  fireEvent.blur(eff);
  expect(onChange).toHaveBeenLastCalledWith({ srWeights: { ...base, eff: 40 } });
  cleanup();

  const zero = { eff: 0, cost: 0, act: 0, setup: 0, liq: 0, vol: 0, flow: 0, ind: 5 };
  const second = setup({ settings: { ...defaultSettings(), srWeights: zero } });
  const ind = screen.getByLabelText("Своё движение (RS)");
  fireEvent.change(ind, { target: { value: "0" } });
  fireEvent.blur(ind);
  expect(second.onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "По умолчанию" }));
  expect(second.onChange).toHaveBeenLastCalledWith({ srWeights: base });
});

test("SR thresholds: a change saves the whole `srThresholds`; what is out of order or range is not taken; the defaults come back", () => {
  const base = defaultSettings().srThresholds;
  const type = (label: string, value: string) => {
    const input = screen.getByLabelText(label) as HTMLInputElement;
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    return input;
  };
  const { onChange } = setup();
  expect((screen.getByRole("button", { name: "Пороги рейтинга по умолчанию" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("Комиссия тейкера, %") as HTMLInputElement).value).toBe("0.05");

  // under the Universe's floor nothing would change; the best NATR₅ cannot start above the exclusion
  expect(type("Оборот 24ч от, млн USDT (≥ 20)", "5").value).toBe("20");
  expect(type("Лучший NATR₅ от, %", "4").value).toBe("0.35");
  type("Пила: баллы", "101");
  expect(onChange).not.toHaveBeenCalled();

  type("Оборот 24ч от, млн USDT (≥ 20)", "50");
  expect(onChange).toHaveBeenLastCalledWith({ srThresholds: { ...base, minQuoteVol24h: 50_000_000 } });
  type("NATR₅ не выше, %", "2.5");
  expect(onChange).toHaveBeenLastCalledWith({ srThresholds: { ...base, natr5: { ...base.natr5, zeroAbovePct: 2.5 } } });
  type("Пила: баллы", "0");
  expect(onChange).toHaveBeenLastCalledWith({ srThresholds: { ...base, penalties: { ...base.penalties, chop: 0 } } });
  type("Комиссия тейкера, %", "0.07");
  expect(onChange).toHaveBeenLastCalledWith({ takerFeeBps: 7 });
  cleanup();

  const second = setup({ settings: { ...defaultSettings(), takerFeeBps: 3.6, srThresholds: { ...base, natr5: { ...base.natr5, zeroAbovePct: 2 } } } });
  expect((screen.getByLabelText("Комиссия тейкера, %") as HTMLInputElement).value).toBe("0.036");
  fireEvent.click(screen.getByRole("button", { name: "Пороги рейтинга по умолчанию" }));
  expect(second.onChange).toHaveBeenLastCalledWith({ srThresholds: base, takerFeeBps: 5 });
});

test("hints: a rule starts from its defaults; a change saves the whole `hints` map", () => {
  const h01 = { enabled: false, sound: true, minSeverity: "info" as const };
  const { onChange } = setup({ settings: { ...defaultSettings(), hints: { H01: h01 } } });
  expect((screen.getByLabelText("H01: включена") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText("H03: звук") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByLabelText("H16: звук"));
  expect(onChange).toHaveBeenLastCalledWith({ hints: { H01: h01, H16: { enabled: true, sound: false, minSeverity: "info" } } });
  fireEvent.change(screen.getByLabelText("H04: минимальная важность"), { target: { value: "critical" } });
  expect(onChange).toHaveBeenLastCalledWith({ hints: { H01: h01, H04: { enabled: true, sound: true, minSeverity: "critical" } } });
});

test("weights of E from a backtest can be given back; without them there is nothing to give back", () => {
  setup();
  expect(screen.queryByTestId("reversal-weights")).toBeNull();
  cleanup();
  const { onChange } = setup({ settings: { ...defaultSettings(), reversalWeights: { runId: "r1", weights: { ...DEFAULTS.reversal.weights, candle: 50 }, trainedFrom: 1, trainedTo: 2 } } });
  fireEvent.click(screen.getByRole("button", { name: "Веса оценки истощения E по умолчанию" }));
  expect(onChange).toHaveBeenCalledWith({ reversalWeights: null });
});

test("Telegram: without a token the panel says how to turn it on, and there is nothing to set", async () => {
  setup();
  expect((await screen.findByText(/Не подключено/)).textContent).toContain("TELEGRAM_BOT_TOKEN");
  expect(screen.queryByRole("button", { name: "Тест Telegram" })).toBeNull();
});

test("Telegram: its filters are its own, and «Тест» shows what Telegram answered", async () => {
  telegram.mockImplementation(async (_url, init) => (init?.method === "POST"
    ? Response.json({ error: "Чат не найден" }, { status: 502 })
    : Response.json({ configured: true, queued: 0, lastError: null })));
  const { onChange } = setup();
  const base = defaultSettings().telegram;
  fireEvent.change(await screen.findByLabelText("Подсказки от важности"), { target: { value: "warning" } });
  expect(onChange).toHaveBeenCalledWith({ telegram: { ...base, minSeverity: "warning" } });
  fireEvent.click(screen.getByLabelText("Telegram: только избранное"));
  expect(onChange).toHaveBeenLastCalledWith({ telegram: { ...base, favoritesOnly: true } });

  fireEvent.click(screen.getByRole("button", { name: "Тест Telegram" }));
  expect(await screen.findByText("Чат не найден")).toBeDefined();
  telegram.mockImplementation(async () => Response.json({ ok: true }));
  fireEvent.click(screen.getByRole("button", { name: "Тест Telegram" }));
  expect(await screen.findByText(/Отправлено/)).toBeDefined();
});

test("Telegram: the likely breakout and the two retests are on by default, the fall with BTC is off, and each has a switch", async () => {
  telegram.mockImplementation(async () => Response.json({ configured: true, queued: 0, lastError: null }));
  const { onChange } = setup();
  const base = defaultSettings().telegram;
  for (const [label, key] of [["Высокая вероятность пробоя", "likelyBreakout"], ["Ретест пробитого уровня", "levelRetest"], ["Ретест пробитой 4ч наклонной", "slopingRetest"]] as const) {
    const box = await screen.findByLabelText<HTMLInputElement>(label);
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith({ telegram: { ...base, [key]: false } });
  }
  const fall = await screen.findByLabelText<HTMLInputElement>("Падение вместе с BTC");
  expect(fall.checked).toBe(false);
  fireEvent.click(fall);
  expect(onChange).toHaveBeenLastCalledWith({ telegram: { ...base, btcFall: true } });
});

test("Telegram: «Рекомендации входа» is off until the trader turns it on, and says that history showed no profit", async () => {
  telegram.mockImplementation(async () => Response.json({ configured: true, queued: 0, lastError: null }));
  const { onChange } = setup();
  const box = await screen.findByLabelText<HTMLInputElement>("Рекомендации входа");
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  expect(onChange).toHaveBeenLastCalledWith({ telegram: { ...defaultSettings().telegram, entryAdvice: true } });
  expect(screen.getByTestId("telegram-settings").textContent).toContain("прибыли они не дали");
});

test("Telegram: waking coins have a switch for the pump-prone ones and one for the rest, both off at first", async () => {
  telegram.mockImplementation(async () => Response.json({ configured: true, queued: 0, lastError: null }));
  const { onChange } = setup();
  const base = defaultSettings().telegram;
  for (const [label, key] of [["Просыпаются: склонные к пампам", "wakingStrong"], ["Просыпаются: остальные монеты", "waking"]] as const) {
    const box = await screen.findByLabelText<HTMLInputElement>(label);
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith({ telegram: { ...base, [key]: true } });
  }
});

test("«Откат импульса» is off by default and switched by itself, apart from the Fib settings", () => {
  const { onChange } = setup();
  const box = screen.getByLabelText(/^Откат импульса/) as HTMLInputElement;
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  expect(onChange).toHaveBeenCalledWith({ impulsePullback: true });
});

test("the way out of the calculator's plan: in parts by default, or with one take", () => {
  const { onChange } = setup();
  const select = screen.getByLabelText<HTMLSelectElement>("Калькулятор: выход");
  expect(select.value).toBe("split");
  fireEvent.change(select, { target: { value: "single" } });
  expect(onChange).toHaveBeenCalledWith({ exitMode: "single" });
});
