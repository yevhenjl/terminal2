"use client";

import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import type { SoundKind } from "@/lib/notify/filter";
import { notificationPermission, requestNotificationPermission, type Permission } from "@/lib/notify/notifier";
import { useTelegram } from "@/lib/notify/telegram/use-telegram";
import { DEFAULTS } from "@/config/defaults";
import { HINT_CATALOG, HINT_RULE_IDS, hintRuleSettings } from "@/lib/hints/rules";
import { SEVERITY_STYLE } from "@/lib/hints/style";
import { btcFallHistory } from "@/lib/hints/texts";
import { defaultSrThresholds, natrInOrder } from "@/lib/settings/schema";
import type { Settings, Severity } from "@/lib/types";

export interface SettingsPanelProps {
  settings: Settings;
  /** Reason the last save was refused, or null. */
  saveError: string | null;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
  /** Plays a signal sound at the given volume (the «Проверить» buttons); absent where there is no player. */
  onTestSound?: (kind: SoundKind, volume: number) => void;
}

// PRD §4 gear: the panel grows with the tickets that introduce settings. First ones: risk, Fibo, direction mode.
export function SettingsPanel({ settings, saveError, onChange, onClose, onTestSound }: SettingsPanelProps) {
  // Esc closes the panel (PRD §4 hotkey table)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <section
      className="absolute inset-y-0 right-0 z-20 flex w-80 flex-col gap-4 overflow-y-auto border-l border-border bg-background p-4 shadow-lg"
      data-testid="settings-panel"
      aria-label="Настройки"
    >
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Настройки</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground" aria-label="Закрыть">
          Esc
        </button>
      </header>

      <NumberField label="Риск на сделку, USDT" value={settings.riskUsdt} onCommit={(riskUsdt) => onChange({ riskUsdt })} />
      <NumberField label="Депозит, USDT (для минимального плеча; 0 — не задан)" value={settings.depositUsdt} min={0} onCommit={(depositUsdt) => onChange({ depositUsdt })} />
      <SelectField
        label="Калькулятор: выход" value={settings.exitMode}
        options={[["split", "Частями 50/30/20"], ["single", "Одним тейком"]]}
        onChange={(exitMode) => onChange({ exitMode })}
      />
      <SelectField
        label="Фибоначчи: ориентация" value={settings.fibOrientation}
        options={[["extension", "Продолжение"], ["retracement", "Откат"]]}
        onChange={(fibOrientation) => onChange({ fibOrientation })}
      />
      <SelectField
        label="Фибоначчи: якорь" value={settings.fibAnchor}
        options={[["candle", "Свеча"], ["swingLeg", "Колено"]]}
        onChange={(fibAnchor) => onChange({ fibAnchor })}
      />
      <SelectField
        label="Фибоначчи: свеча" value={settings.fibForming ? "forming" : "closed"}
        options={[["closed", "Последняя закрытая"], ["forming", "Текущая (формирующаяся)"]]}
        onChange={(v) => onChange({ fibForming: v === "forming" })}
      />
      <FibLevelsField levels={settings.fibLevels} onChange={(fibLevels) => onChange({ fibLevels })} />
      <CheckboxField label="Откат импульса: 0.382 / 0.5 / 0.618" checked={settings.impulsePullback} onChange={(impulsePullback) => onChange({ impulsePullback })} />
      <p className="text-xs text-muted-foreground">
        Своя сетка на последнем Импульсе от 5% за 5 минут, 4 часа или пока цена не вернётся к его началу. На истории преимущества у этих уровней нет.
      </p>
      <SelectField
        label="Направление рейтинга" value={settings.directionMode}
        options={[["auto", "Авто"], ["momentum", "Импульс"], ["meanReversion", "Возврат к среднему"]]}
        onChange={(directionMode) => onChange({ directionMode })}
      />
      <SrWeightsField weights={settings.srWeights} onChange={(srWeights) => onChange({ srWeights })} />
      <SrThresholdsField
        thresholds={settings.srThresholds} takerFeeBps={settings.takerFeeBps}
        onChange={(srThresholds) => onChange({ srThresholds })} onFeeChange={(takerFeeBps) => onChange({ takerFeeBps })}
        onReset={() => onChange({ srThresholds: defaultSrThresholds(), takerFeeBps: DEFAULTS.fee.takerBps })}
      />
      {settings.reversalWeights && (
        <div className="flex items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground" data-testid="reversal-weights">
          <span>Веса оценки истощения E взяты из бэктеста</span>
          <button
            type="button" onClick={() => onChange({ reversalWeights: null })} aria-label="Веса оценки истощения E по умолчанию"
            className="rounded-md border border-input px-2 py-1 text-foreground"
          >
            По умолчанию
          </button>
        </div>
      )}
      <SelectField
        label="Импульс ≥5%/5m: считать" value={settings.impulseMode}
        options={[["move", "Движение от экстремума"], ["volatility", "Волатильность (размах)"]]}
        onChange={(impulseMode) => onChange({ impulseMode })}
      />

      <SelectField
        label="CVD: начало отсчёта" value={settings.cvdAnchor}
        options={[["firstVisible", "Первая видимая свеча"], ["utcDay", "00:00 UTC"]]}
        onChange={(cvdAnchor) => onChange({ cvdAnchor })}
      />
      <SelectField
        label="Стакан: ширина полосы" value={settings.bookScale}
        options={[["sqrt", "Корень (по умолчанию)"], ["linear", "Линейная"], ["log", "Логарифм"]]}
        onChange={(bookScale) => onChange({ bookScale })}
      />
      <CheckboxField
        label="Стакан: показывать RPI (Binance)" checked={settings.rpi}
        onChange={(rpi) => onChange({ rpi })}
      />
      <CheckboxField
        label="VWAP сессии: полосы ±1σ, ±2σ, ±2,5σ" checked={settings.vwap.bands}
        onChange={(bands) => onChange({ vwap: { ...settings.vwap, bands } })}
      />

      <NotifySettings notify={settings.notify} onChange={(notify) => onChange({ notify })} onTestSound={onTestSound} />
      <TelegramSettings telegram={settings.telegram} onChange={(telegram) => onChange({ telegram })} />
      <HintSettings hints={settings.hints} onChange={(hints) => onChange({ hints })} />

      {saveError && (
        <p role="alert" className="text-xs text-red-500">Не сохранено: {saveError}</p>
      )}
    </section>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

const CONTROL = "h-8 rounded-md border border-input bg-transparent px-2 text-sm";

// Saves on blur or Enter, not per keystroke, so "2" on the way to "25" is never stored. Without `min` only a
// positive number is taken; with `min` / `max` the number must lie within them.
function NumberField({ label, value, onCommit, min, max }: {
  label: string; value: number; onCommit: (value: number) => void; min?: number; max?: number;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const inRange = (n: number) => (min === undefined ? n > 0 : n >= min) && (max === undefined || n <= max);
  const commit = () => {
    const parsed = Number(draft);
    if (draft !== null && draft.trim() !== "" && Number.isFinite(parsed) && inRange(parsed) && parsed !== value) onCommit(parsed);
    setDraft(null); // show the stored value again (the new one, or the old one when the input was refused)
  };
  return (
    <Field label={label} id={id}>
      <input
        id={id} type="number" min={min ?? 0} max={max} step="any" className={CONTROL}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      />
    </Field>
  );
}

function SelectField<T extends string>({
  label, value, options, onChange,
}: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  const id = useId();
  return (
    <Field label={label} id={id}>
      <select id={id} className={CONTROL} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </Field>
  );
}

const PERMISSION_TEXT: Record<Permission, string> = {
  granted: "разрешены",
  denied: "запрещены в браузере",
  default: "не разрешены",
  unsupported: "браузер не поддерживает",
};

/**
 * «Уведомления» (PRD §13.1, ticket 14): browser notifications on/off and the permission button (the permission is
 * asked only from here, never on load), favorites only, the Breakout Strength threshold, sound on/off and volume.
 */
function NotifySettings({ notify, onChange, onTestSound }: {
  notify: Settings["notify"];
  onChange: (notify: Settings["notify"]) => void;
  onTestSound?: (kind: SoundKind, volume: number) => void;
}) {
  const [permission, setPermission] = useState<Permission>(notificationPermission);
  // the slider position while it is dragged, so «Проверить» plays at the volume being chosen
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const set = (patch: Partial<Settings["notify"]>) => onChange({ ...notify, ...patch });
  const ask = () => { void requestNotificationPermission().then(setPermission, () => setPermission(notificationPermission())); };
  return (
    <fieldset className="flex flex-col gap-3 border-t border-border pt-3" data-testid="notify-settings">
      <legend className="text-xs font-semibold">Уведомления о сигналах</legend>
      <CheckboxField label="В браузере, когда вкладка не в фокусе" checked={notify.browser} onChange={(browser) => set({ browser })} />
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span data-testid="notify-permission" data-permission={permission}>Уведомления {PERMISSION_TEXT[permission]}</span>
        {(permission === "default" || permission === "denied") && (
          <button
            type="button" onClick={ask} disabled={permission === "denied"}
            className="rounded-md border border-input px-2 py-1 text-foreground disabled:opacity-50"
            title={permission === "denied" ? "Разрешите уведомления для сайта в настройках браузера" : undefined}
          >
            Разрешить
          </button>
        )}
      </div>
      <CheckboxField label="Только избранное" checked={notify.favoritesOnly} onChange={(favoritesOnly) => set({ favoritesOnly })} />
      <NumberField label="Пробой: SR не ниже (0–100)" value={notify.minSr} min={0} max={100} onCommit={(minSr) => set({ minSr })} />
      <CheckboxField label="Звук (M — вкл/выкл)" checked={notify.sound} onChange={(sound) => set({ sound })} />
      <VolumeField
        value={notify.volume} disabled={!notify.sound} draft={volumeDraft} onDraft={setVolumeDraft}
        onCommit={(volume) => set({ volume })}
      />
      {onTestSound && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          Проверить:
          {([["long", "лонг"], ["short", "шорт"], ["impulse", "импульс"], ["alert", "алерт"], ["hintWarning", "подсказка"], ["hintCritical", "критичная"]] as [SoundKind, string][]).map(([kind, text]) => (
            <button
              key={kind} type="button" onClick={() => onTestSound(kind, volumeDraft === null ? notify.volume : volumeDraft / 100)}
              className="rounded-md border border-input px-2 py-1 text-foreground"
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </fieldset>
  );
}

const SEVERITIES: Severity[] = ["info", "warning", "critical"];

/**
 * «Telegram» (PRD §13.2, ticket 46): the filters of the messages the server sends, apart from the browser's, and a test
 * message. Without the token and the chat in the server's environment there is nothing to set, only how to turn it on.
 */
function TelegramSettings({ telegram, onChange }: {
  telegram: Settings["telegram"]; onChange: (telegram: Settings["telegram"]) => void;
}) {
  const { status, test, testing, result } = useTelegram();
  const set = (patch: Partial<Settings["telegram"]>) => onChange({ ...telegram, ...patch });
  const known = typeof status === "object" ? status : null;
  return (
    <fieldset className="flex flex-col gap-3 border-t border-border pt-3 text-xs" data-testid="telegram-settings">
      <legend className="font-semibold">Уведомления в Telegram</legend>
      {status === "unknown" && <p className="text-muted-foreground">Сервер терминала не отвечает</p>}
      {known && !known.configured && (
        <p className="text-muted-foreground">
          Не подключено. Задайте <code>TELEGRAM_BOT_TOKEN</code> и <code>TELEGRAM_CHAT_ID</code> в <code>.env.local</code> и
          перезапустите сервер, шаги описаны в README.
        </p>
      )}
      {known?.configured && (
        <>
          <CheckboxField label="Присылать, и при закрытой вкладке" checked={telegram.enabled} onChange={(enabled) => set({ enabled })} />
          <SelectField
            label="Подсказки от важности" value={telegram.minSeverity}
            options={SEVERITIES.map((s) => [s, SEVERITY_STYLE[s].label])}
            onChange={(minSeverity) => set({ minSeverity })}
          />
          <NumberField label="Telegram: SR не ниже (0–100)" value={telegram.minSr} min={0} max={100} onCommit={(minSr) => set({ minSr })} />
          <CheckboxField label="Telegram: только избранное" checked={telegram.favoritesOnly} onChange={(favoritesOnly) => set({ favoritesOnly })} />
          <CheckboxField label="Высокая вероятность пробоя" checked={telegram.likelyBreakout} onChange={(likelyBreakout) => set({ likelyBreakout })} />
          <CheckboxField label="Ретест пробитого уровня" checked={telegram.levelRetest} onChange={(levelRetest) => set({ levelRetest })} />
          <CheckboxField label="Ретест пробитой 4ч наклонной" checked={telegram.slopingRetest} onChange={(slopingRetest) => set({ slopingRetest })} />
          <CheckboxField label="Падение вместе с BTC" checked={telegram.btcFall} onChange={(btcFall) => set({ btcFall })} />
          <CheckboxField label="Просыпаются: склонные к пампам" checked={telegram.wakingStrong} onChange={(wakingStrong) => set({ wakingStrong })} />
          <CheckboxField label="Просыпаются: остальные монеты" checked={telegram.waking} onChange={(waking) => set({ waking })} />
          <CheckboxField label="Рекомендации входа" checked={telegram.entryAdvice} onChange={(entryAdvice) => set({ entryAdvice })} />
          <p className="text-muted-foreground">
            Ценовые алерты приходят при любых фильтрах. Порог SR не касается импульсов, пампов у 4ч уровня и разворотов: после сильного
            движения SR почти всегда низкий. Отмена плана приходит, если пришёл его триггер. Правила, выключенные ниже, и подсказки по графику и стакану не приходят.
          </p>
          <p className="text-muted-foreground">
            Высокая вероятность пробоя (сила от {DEFAULTS.notify.telegram.likelyBreakoutMinStrength}) и оба ретеста приходят при любых важности и SR;
            «только избранное» действует и на них. Без первой галочки H01 и H02 не приходят совсем. Ретест уровня ждут 4 часа после
            подтверждения пробоя, ретест наклонной ищут у монет вселенной.
          </p>
          <p className="text-muted-foreground">
            Падение вместе с BTC (H34) — монета резко упала за минуту вместе с BTC и закрыла минуту у дна. Одно сообщение на минуту, до{" "}
            {DEFAULTS.screener.btcFall.showTop} монет, при любых важности и SR; «только избранное» действует. {btcFallHistory()}.
            Перевес живёт около минуты, поэтому не ушедшее за это время не отправляется.
          </p>
          <p className="text-muted-foreground">
            Просыпаются — монеты с необычно большим оборотом, вкладка «Просыпаются». Склонные к пампам (★) приходят от ×{DEFAULTS.waking.telegram.strongMinTimes} к
            обычному часу, на истории около 12 в сутки; остальные от ×{DEFAULTS.waking.telegram.minTimes}, около 17. Важность и SR не спрашиваются, «только избранное»
            действует. Одна монета не чаще раза в {DEFAULTS.waking.telegram.repeatHours} часа, всего не больше {DEFAULTS.waking.telegram.maxPerHour} в час. Сторону движения такие сообщения не подсказывают.
          </p>
          <p className="text-muted-foreground">
            «Рекомендации входа»: на триггер разворота (H24) приходит «Рекомендую войти» с направлением, входом, стопом, тейками и
            причинами вместо обычной подсказки, при любых важности и SR. Только планы, которые окупают издержки и со стопом не
            шире обычного, поэтому это редко. Не ушедшая за {DEFAULTS.notify.telegram.adviceStaleMin} минуты не отправляется.
            На истории прибыли они не дали.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button" onClick={test} disabled={testing} aria-label="Тест Telegram"
              className="rounded-md border border-input px-2 py-1 text-foreground disabled:opacity-50"
            >
              Тест
            </button>
            <span role="status" data-testid="telegram-test-result" className={result && !result.ok ? "text-red-500" : "text-muted-foreground"}>
              {testing ? "Отправляю…" : result ? (result.ok ? "Отправлено, проверьте чат" : result.error) : known.lastError && `Последняя ошибка: ${known.lastError}`}
            </span>
          </div>
        </>
      )}
    </fieldset>
  );
}

/**
 * «Подсказки» (PRD §11.1), a row per rule: on / off, its sound, and the least severity that gets a card and a sound (a
 * lesser one only goes to the bell and the marker). A rule the trader never touched keeps following its defaults.
 */
function HintSettings({ hints, onChange }: { hints: Settings["hints"]; onChange: (hints: Settings["hints"]) => void }) {
  return (
    <fieldset className="flex flex-col gap-2 border-t border-border pt-3 text-xs" data-testid="hint-settings">
      <legend className="font-semibold">Подсказки на графике</legend>
      <div className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-2 gap-y-1.5">
        <span aria-hidden />
        <span className="text-muted-foreground">Вкл</span>
        <span className="text-muted-foreground">Звук</span>
        <span className="text-muted-foreground">Карточка от</span>
        {HINT_RULE_IDS.map((id) => {
          const rule = hintRuleSettings(hints, id);
          const set = (patch: Partial<typeof rule>) => onChange({ ...hints, [id]: { ...rule, ...patch } });
          return (
            <Fragment key={id}>
              <span><span className="font-mono text-muted-foreground">{id}</span> {HINT_CATALOG[id].title}</span>
              <input
                type="checkbox" checked={rule.enabled} onChange={(e) => set({ enabled: e.target.checked })}
                className="justify-self-center" aria-label={`${id}: включена`}
              />
              <input
                type="checkbox" checked={rule.sound} disabled={!rule.enabled} onChange={(e) => set({ sound: e.target.checked })}
                className="justify-self-center" aria-label={`${id}: звук`}
              />
              <select
                value={rule.minSeverity} disabled={!rule.enabled} onChange={(e) => set({ minSeverity: e.target.value as Severity })}
                className="h-6 rounded-md border border-input bg-transparent px-1" aria-label={`${id}: минимальная важность`}
              >
                {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_STYLE[s].label}</option>)}
              </select>
            </Fragment>
          );
        })}
      </div>
    </fieldset>
  );
}

const WEIGHT_LABELS: [keyof Settings["srWeights"], string][] = [
  ["eff", "Направленность (ER)"], ["cost", "Стоимость входа"], ["act", "Активность (RVOL)"], ["setup", "Сигнал"],
  ["liq", "Ликвидность"], ["vol", "Волатильность"], ["flow", "Поток (OI, CVD)"], ["ind", "Своё движение (RS)"],
];

/**
 * Weights of the Scalp Rating (PRD §10.6 step 3). The server reads them at every recalculation (5 s), so a change
 * shows on the next one, no restart. Only the proportions matter: the weights of the known components are scaled to
 * 100. A change that would leave every weight at 0 is not taken.
 */
function SrWeightsField({ weights, onChange }: { weights: Settings["srWeights"]; onChange: (weights: Settings["srWeights"]) => void }) {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  const isDefault = WEIGHT_LABELS.every(([k]) => weights[k] === DEFAULTS.rating.weights[k]);
  const set = (key: keyof Settings["srWeights"], value: number) => {
    const next = { ...weights, [key]: value };
    if (Object.values(next).some((x) => x > 0)) onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-2 border-t border-border pt-3" data-testid="sr-weights">
      <legend className="text-xs font-semibold">Скальп-рейтинг: веса</legend>
      <div className="grid grid-cols-2 gap-2">
        {WEIGHT_LABELS.map(([key, label]) => (
          <NumberField key={key} label={label} value={weights[key]} min={0} onCommit={(value) => set(key, value)} />
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span data-testid="sr-weights-sum">Сумма {Number(sum.toFixed(2))}, приводится к 100</span>
        <button
          type="button" disabled={isDefault} onClick={() => onChange({ ...DEFAULTS.rating.weights })}
          className="rounded-md border border-input px-2 py-1 text-foreground disabled:opacity-50"
        >
          По умолчанию
        </button>
      </div>
    </fieldset>
  );
}

const USDT_PER_MILLION = 1_000_000;
// Percent in the field, basis points in the settings; rounded, because 0.07 × 100 is 7.000000000000001 and 3.6 / 100 is
// 0.036000000000000004
const pctToBps = (pct: number) => Number((pct * 100).toFixed(6));
const bpsToPct = (bps: number) => Number((bps / 100).toFixed(8));

/**
 * Thresholds of the Scalp Rating (PRD §10.6: the filters, the NATR₅ range, the penalties and their points) and the taker
 * fee its cost of entry is counted with. Like the weights they apply at the next recalculation. NATR₅ values that would
 * no longer grow from left to right are not taken.
 */
function SrThresholdsField({ thresholds: t, takerFeeBps, onChange, onFeeChange, onReset }: {
  thresholds: Settings["srThresholds"]; takerFeeBps: number;
  onChange: (thresholds: Settings["srThresholds"]) => void; onFeeChange: (takerFeeBps: number) => void; onReset: () => void;
}) {
  const isDefault = takerFeeBps === DEFAULTS.fee.takerBps && sameThresholds(t, defaultSrThresholds());
  const set = (patch: Partial<Settings["srThresholds"]>) => onChange({ ...t, ...patch });
  const setPoints = (patch: Partial<typeof t.penalties>) => set({ penalties: { ...t.penalties, ...patch } });
  const setNatr = (patch: Partial<typeof t.natr5>) => {
    const natr5 = { ...t.natr5, ...patch };
    if (natrInOrder(natr5)) set({ natr5 });
  };
  const floorM = DEFAULTS.screener.universe.minQuoteVol24h / USDT_PER_MILLION;
  return (
    <fieldset className="flex flex-col gap-2 border-t border-border pt-3" data-testid="sr-thresholds">
      <legend className="text-xs font-semibold">Скальп-рейтинг: пороги</legend>
      <div className="grid grid-cols-2 items-end gap-2">
        <NumberField
          label={`Оборот 24ч от, млн USDT (≥ ${floorM})`} value={t.minQuoteVol24h / USDT_PER_MILLION} min={floorM}
          onCommit={(m) => set({ minQuoteVol24h: Math.round(m * USDT_PER_MILLION) })}
        />
        <NumberField label="Спред не выше, bps" value={t.maxSpreadBps} onCommit={(maxSpreadBps) => set({ maxSpreadBps })} />
        <NumberField label="NATR₅ не ниже, %" value={t.natr5.zeroBelowPct} min={0} onCommit={(zeroBelowPct) => setNatr({ zeroBelowPct })} />
        <NumberField label="NATR₅ не выше, %" value={t.natr5.zeroAbovePct} onCommit={(zeroAbovePct) => setNatr({ zeroAbovePct })} />
        <NumberField label="Лучший NATR₅ от, %" value={t.natr5.fullFromPct} onCommit={(fullFromPct) => setNatr({ fullFromPct })} />
        <NumberField label="Лучший NATR₅ до, %" value={t.natr5.fullToPct} onCommit={(fullToPct) => setNatr({ fullToPct })} />
      </div>
      <p className="text-xs text-muted-foreground">Пороги NATR₅ идут по возрастанию: не ниже, лучший от, лучший до, не выше. Иначе значение не сохранится</p>
      <p className="text-xs text-muted-foreground">Штрафы: условие и сколько баллов снять (0 — выключен)</p>
      <div className="grid grid-cols-2 items-end gap-2">
        <NumberField label="Перегрев: от EMA20 дальше, ATR" value={t.overheatAtr} onCommit={(overheatAtr) => set({ overheatAtr })} />
        <NumberField label="Перегрев: баллы" value={t.penalties.overheat} min={0} max={100} onCommit={(overheat) => setPoints({ overheat })} />
        <NumberField label="Толпа: funding за 8 ч от, %" value={t.crowdedFunding8hPct} onCommit={(crowdedFunding8hPct) => set({ crowdedFunding8hPct })} />
        <NumberField label="Толпа: баллы" value={t.penalties.crowdedFunding} min={0} max={100} onCommit={(crowdedFunding) => setPoints({ crowdedFunding })} />
        <NumberField label="До списания funding меньше, мин" value={t.fundingSoonMin} min={0} onCommit={(fundingSoonMin) => set({ fundingSoonMin })} />
        <NumberField label="Списание funding: баллы" value={t.penalties.fundingSoon} min={0} max={100} onCommit={(fundingSoon) => setPoints({ fundingSoon })} />
        <NumberField label="Пила: CHOP выше (и для H17)" value={t.chopThreshold} min={0} max={100} onCommit={(chopThreshold) => set({ chopThreshold })} />
        <NumberField label="Пила: баллы" value={t.penalties.chop} min={0} max={100} onCommit={(chop) => setPoints({ chop })} />
        <NumberField label="Комиссия тейкера, %" value={bpsToPct(takerFeeBps)} min={0} max={1} onCommit={(pct) => onFeeChange(pctToBps(pct))} />
        <button
          type="button" disabled={isDefault} onClick={onReset} aria-label="Пороги рейтинга по умолчанию"
          className="h-8 rounded-md border border-input px-2 text-xs text-foreground disabled:opacity-50"
        >
          По умолчанию
        </button>
      </div>
    </fieldset>
  );
}

function sameThresholds(a: Settings["srThresholds"], b: Settings["srThresholds"]): boolean {
  const flat = ({ natr5, penalties, ...rest }: Settings["srThresholds"]) => ({ ...rest, ...natr5, ...penalties });
  const [x, y] = [flat(a), flat(b)];
  return (Object.keys(y) as (keyof typeof y)[]).every((key) => x[key] === y[key]);
}

/** Visible Fib levels (PRD §7); 1.414 and 1.618 are the zone and always shown. */
function FibLevelsField({ levels, onChange }: { levels: number[]; onChange: (levels: number[]) => void }) {
  const zone: readonly number[] = DEFAULTS.fib.zones.highlight;
  const toggle = (k: number, on: boolean) =>
    onChange(DEFAULTS.fib.levels.filter((x) => (x === k ? on : levels.includes(x))));
  return (
    <fieldset className="flex flex-col gap-1" data-testid="fib-levels">
      <legend className="text-xs text-muted-foreground">Фибоначчи: видимые уровни</legend>
      <div className="grid grid-cols-4 gap-x-2 gap-y-1">
        {DEFAULTS.fib.levels.map((k) => (
          <label key={k} className="flex items-center gap-1 text-xs">
            <input
              type="checkbox" checked={zone.includes(k) || levels.includes(k)} disabled={zone.includes(k)}
              onChange={(e) => toggle(k, e.target.checked)}
            />
            {k}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function CheckboxField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id} className="text-xs">{label}</label>
    </div>
  );
}

// Volume 0–100% in the field, 0..1 in the settings. The slider moves freely and is saved when let go
// (pointer up, a key released, or focus leaving), not on every step of a drag.
function VolumeField({ value, disabled, draft, onDraft: setDraft, onCommit }: {
  value: number; disabled: boolean; draft: number | null; onDraft: (draft: number | null) => void; onCommit: (value: number) => void;
}) {
  const id = useId();
  const shown = draft ?? Math.round(value * 100);
  const commit = () => {
    if (draft !== null && draft / 100 !== value) onCommit(draft / 100);
    setDraft(null);
  };
  return (
    <Field label={`Громкость: ${shown}%`} id={id}>
      <input
        id={id} type="range" min="0" max="100" step="5" value={shown} disabled={disabled}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit} onKeyUp={commit} onBlur={commit}
      />
    </Field>
  );
}
