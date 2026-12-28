// Canonical domain types: PRD Appendix A, copied verbatim. Do not edit shapes here
// without changing the PRD. Times are UTC milliseconds.

export type TF = '1m' | '5m' | '15m' | '1h' | '4h';
export type HtfTF = '4h' | '1d' | '1w';            // уровни старшего ТФ (раздел 5)
export type Side = 'long' | 'short';
export type Severity = 'info' | 'warning' | 'critical';

export interface Candle { t: number; o: number; h: number; l: number; c: number;
  v: number; qv: number; takerBuyQv: number; trades: number; closed: boolean; }

export interface BookLevel { price: number; qty: number; usdt: number; }
export interface BookBin { from: number; to: number; bidUsdt: number; askUsdt: number;
  isWall: boolean; wallAgeSec?: number; absorbSec?: number; rpiUsdt?: number;
  /** The RPI layer of the bin by side (Binance `@rpiDepth`, PRD §2), USDT. */
  rpiBidUsdt?: number; rpiAskUsdt?: number; }
export type BookSource = 'bybit' | 'binance' | 'sum';

export interface OIPoint { t: number; oi: number; oiUsdt: number; }

export interface Ticker { symbol: string; last: number; changePct24h: number;
  quoteVolume24h: number; fundingRate: number; fundingIntervalH: number;
  funding8h: number; nextFundingTime: number;
  bid: number; ask: number; spreadBps: number; }

export interface VwapPoint { t: number; vwap: number; upper1: number; lower1: number;
  upper2: number; lower2: number; upper25: number; lower25: number; }

export interface BigTrade { ts: number; symbol: string; price: number; qtyUsdt: number;
  side: 'buy' | 'sell'; }

export type SignalKind = 'breakout15m' | 'impulse5m';
export type BreakoutState = 'preparing' | 'breaking' | 'confirmed' | 'failed';
export interface Signal { id: string; ts: number; symbol: string; kind: SignalKind;
  side: Side; state?: BreakoutState; level?: number;
  strength?: number; // сила пробоя 0..100, только у breakout15m
  movePct?: number; rvol?: number;
  sr?: number; } // скальп-рейтинг монеты в момент сигнала (без сглаживания); нет — рейтинг её не оценил

// Раздел 10.7: Reversal Setup (считается только на сервере, ADR-0002)
export type ReversalState = 'trendAlive' | 'exhaustion' | 'trigger' | 'cancelled';
export interface ReversalComponents { vwap: number; ema: number; climax: number;
  flow: number; oiFunding: number; liq: number; level: number;
  candle: number; btc: number; } // каждый 0..1; без данных — исключается; стакана в E нет
export interface PlanCosts { feeBps: number; // комиссия тейкера за вход и выход вместе
  spreadBps: number | null; slippageBps: number; } // null — спред неизвестен
export interface ReversalPlan { side: Side; entry: number; sl: number;
  tp: [number, number, number]; rrNet: [number, number, number];
  sizeQty: number; sizeUsdt: number; riskUsdt: number; timeStopBars: number;
  wideStop: boolean; anchorA: { t: number; price: number };
  anchorB: { t: number; price: number };
  entryT: number; // момент входа: закрытие свечи-триггера
  atr: number;    // ATR₅ в момент входа: от него «широкий стоп» и «лимитом»
  atr1m?: number | null; // средняя 1m-свеча перед входом для «Проверки»; null или нет поля — неизвестна
  exit?: 'single'; // весь объём на одном тейке: тогда три цены tp равны; нет поля — частями
  costs: PlanCosts; }
export interface Reversal { id: string; ts: number; symbol: string; state: ReversalState;
  e: number; components: Partial<ReversalComponents>; plan?: ReversalPlan;
  reasons: string[]; calibrated: boolean; }

export interface Hint { id: string; ts: number; symbol: string;
  tf?: TF;           // родной ТФ правила; у правил без ТФ (funding) отсутствует
  ruleId: string; severity: Severity; text: string; candleTime?: number;
  eventId?: string;  // у производных подсказок — id породившего события
  payload: Record<string, number | string>; }

export interface PriceAlert { id: string; symbol: string;
  kind: 'crossUp' | 'crossDown' | 'cross';   // cross — пересечение в любую сторону
  trigger: 'tick' | 'close'; tf?: TF;        // tf обязателен при trigger = 'close'
  repeat: boolean;                           // повторяющийся: не чаще раза в 5 минут
  price: number; note?: string;
  createdTs: number; firedTs?: number; active: boolean; }

export interface RatingFeatures { er12: number; costRatio: number; natr5: number;
  rvolTod1h: number; beta: number; rs: number; chop: number; spreadBps: number;
  quoteVol24h: number; oiChg15m: number; funding8h: number; }
export interface RatingRow { symbol: string; sr: number; srRaw: number; side: Side;
  dSource: 'signal' | 'reversalSetup' | 'hourReturn';
  components: Record<'eff'|'cost'|'act'|'setup'|'liq'|'vol'|'flow'|'ind', number>;
  penalties: { code: string; points: number }[]; features: RatingFeatures;
  reasons: string[]; expectancyR?: number; hitRate?: number; calibrated: boolean; }

export interface BacktestParams { symbols: string[] | 'top50'; from: number; to: number;
  events: ('breakout15m'|'impulse5m'|'hint'|'ratingTop'|'reversal')[]; kTp: number; kSl: number;
  horizonBars: number; feeBps: number; // комиссия тейкера за одну сторону сделки
  makerFeeBps: number;                 // комиссия входа лимитом
  slippageBps: number;                 // проскальзывание на всю сделку: издержки c = комиссия входа + feeBps + slippageBps
  topN: number;                        // ratingTop: сколько первых монет по SR берётся каждые 5 минут
  rating: { weights: Settings['srWeights']; thresholds: Settings['srThresholds']; directionMode: Settings['directionMode'] };
  reversalWeights: ReversalComponents; // веса E, с которыми искались развороты
  impulseMode: Settings['impulseMode'];
  execution: 'takerTaker' | 'makerEntry'; // исполнение сделок отчёта; в сетке всегда оба
  baseline: boolean;
  calibrate: boolean; } // подбор весов SR и E (12.4), вместе с ratingTop или reversal
/** event: 'impulse5m', 'breakout15m:<состояние>', 'hint:<правило>', 'ratingTop' или 'reversal:<сторона>'. signalTs — момент события, exitTs — закрытие
 *  1m-свечи выхода, r — после издержек, в долях расстояния до стопа: k_sl·ATR₅, у разворота |SL − вход| его плана. */
export interface BacktestTrade { runId: string; symbol: string; event: string; side: Side; signalTs: number;
  entryTs: number; entry: number; exitTs: number; exit: number; atr: number; outcome: 1 | 0 | -1; r: number;
  strength: number | null; } // сила пробоя в момент сигнала, у ratingTop — SR, у reversal — E, у остальных null
/** Базовая линия (12.3): те же входы, но на случайной монете вселенной в тот же момент с тем же d. */
export interface BacktestBaseline { n: number; // сделок, для которых в тот момент была другая монета вселенной
  avgR: number;                 // средний R случайной монеты
  edgeR: number;                // средний R этих сделок минус avgR
  edgeSeR: number | null; }     // стандартная ошибка edgeR
export interface BacktestMetrics { n: number; hitRate: number;
  breakEvenHitRate: number;     // p*: доля +1, при которой издержки окупаются (12.3)
  avgR: number; expectancy: number;
  costR?: number;               // издержки в среднем на сделку, в R; уже вычтены из avgR
  seR?: number | null;          // стандартная ошибка avgR, сделки одного дня считаются зависимыми; null — мало дней
  baseline?: BacktestBaseline | null; // нет у прогонов до задачи 43
  profitFactor: number | null;  // null — убыточных сделок не было
  maxDdR: number; avgMinutes: number; }
/** Ячейка сетки (12.3): все события типа с этими барьерами и исполнением. */
export interface BacktestGridCell extends Pick<BacktestParams, 'execution' | 'kTp' | 'kSl' | 'horizonBars'> {
  event: string; n: number; hitRate: number; avgR: number; seR: number | null; baseline: BacktestBaseline | null; }
/** Дни подряд (UTC, включительно) без данных или с неполными данными. */
export interface BacktestGap { symbol: string; series: '1m' | '1h' | '1d' | 'metrics'; from: string; to: string;
  reason: 'absent' | 'rejected' | 'partial'; }
/** Дециль оценки (12.4). R — после издержек, `grossR` — до них. `from`…`to` — границы SR в нём. */
export interface BacktestDecile { decile: number; n: number; hitRate: number; expectancyR: number; seR: number | null;
  grossR: number; grossSeR: number | null; from: number; to: number; }
/** Средний R входов после издержек (`avgR`) и до них (`grossR`) со стандартными ошибками. */
export interface RatingCalibrationStats { n: number; hitRate: number; avgR: number; seR: number | null;
  grossR: number; grossSeR: number | null; }
/** Подбор весов SR (12.4). Кроме `inSampleR`, всё посчитано на неделях проверки, которых веса не видели; режим направления
 *  выбран по этим же неделям. Сами `weights` предложения подобраны на последних 30 днях: проверен способ, а не они. */
export interface RatingCalibration {
  directionMode: 'momentum' | 'meanReversion'; weights: Settings['srWeights']; // предложение: режим и веса по последним 30 дням
  current: { directionMode: 'momentum' | 'meanReversion'; weights: Settings['srWeights'] }; // какими они были в прогоне
  /** Топ-N за все проверочные недели в каждом режиме: веса прогона, подобранные по R после издержек, подобранные по R до
   *  издержек; `random` — все монеты с рейтингом. */
  modes: { directionMode: 'momentum' | 'meanReversion'; current: RatingCalibrationStats; fitted: RatingCalibrationStats;
    grossFitted: RatingCalibrationStats; random: RatingCalibrationStats }[];
  windows: { from: number; to: number; weights: Settings['srWeights']; inSampleR: number; outOfSampleR: number }[]; // from, to — неделя проверки
  inSampleR: number; outOfSampleR: number;    // топ-N подобранных весов на обучении и на проверке
  gainR: number; gainSeR: number | null;      // насколько подобранные лучше весов прогона в те же моменты
  scale: { decile: number; from: number; to: number }[]; // границы децилей SR с предложенными весами на последних 30 днях
  deciles: BacktestDecile[]; currentDeciles: BacktestDecile[]; // подобранных весов и весов прогона
  verdict: { monotonic: boolean; topPositive: boolean; better: boolean; overfit: boolean };
  passed: boolean; }                          // можно применить: monotonic, topPositive и better
/** Разворот (10.7) в бэктесте против случайной монеты: тот же план в тех же долях ATR₅. `gross…` — разница до издержек. */
export interface ReversalStats extends RatingCalibrationStats {
  baseline: (BacktestBaseline & { grossEdgeR: number; grossEdgeSeR: number | null }) | null; }
/** Планы одной стороны с одним способом выхода и входа. exit: 'tp1' — всё на TP1; 'split' — 50/30/20% на трёх тейках, стоп в
 *  безубыток после TP1. paying — только планы, которые окупают издержки (R:R TP1 ≥ 1, TP2 ≥ 1,5). */
export interface ReversalVariant { side: Side; exit: 'tp1' | 'split'; execution: BacktestParams['execution']; paying: boolean;
  stats: ReversalStats; }
/** «В похожих случаях» карточки плана: в долях риска плана, где стоп вместе с издержками равен −1R. */
export interface PlanHistory { n: number; tp1Share: number; expectancyR: number; seR: number | null; }
/** Подбор весов E (12.4). Кроме `inSample…`, всё посчитано на неделях проверки, которых веса не видели; сами `weights` подобраны на
 *  последних 30 днях. Сделка — первый слом структуры у вершины с E ≥ 60. */
export interface ReversalCalibration { weights: ReversalComponents; currentWeights: ReversalComponents;
  inSample: RatingCalibrationStats; fitted: RatingCalibrationStats; grossFitted: RatingCalibrationStats; // grossFitted — подобраны по R до издержек
  current: RatingCalibrationStats; any: RatingCalibrationStats; // с весами прогона; все сломы структуры при любом E
  windows: { from: number; to: number; weights: ReversalComponents; inSampleR: number; outOfSampleR: number }[];
  gainR: number; gainSeR: number | null;                    // насколько подобранные лучше весов прогона
  inSampleDeciles: BacktestDecile[]; deciles: BacktestDecile[]; // децили E с подобранными весами на обучении и на проверке
  verdict: { monotonic: boolean; positive: boolean; better: boolean; overfit: boolean };
  passed: boolean; }                                        // можно применить: monotonic, positive и better
export interface ReversalReport { variants: ReversalVariant[];
  deciles: Record<Side, BacktestDecile[]>;                  // первый слом структуры у каждой вершины по децилям E, при любом E
  history: Record<Side, PlanHistory | null>;                // для карточки: вход по рынку, весь выход на TP1
  tp1BelowCosts: Record<Side, number | null>;               // доля планов по рынку, где до TP1 ближе, чем стоят издержки
  calibration: ReversalCalibration | null; }                // null — не запускали или мало данных
/** Веса E, которые применил трейдер, и дни, по которым они подобраны; без них действуют веса приложения B. */
export interface AppliedReversalWeights { runId: string; weights: ReversalComponents; trainedFrom: number; trainedTo: number; }
export interface BacktestReport { runId: string; params: BacktestParams;
  symbols: string[];            // монеты прогона; у 'top50' — какими они были при запуске
  status: 'queued'|'running'|'done'|'error'; progress: number; error?: string;
  metrics: Record<string, BacktestMetrics>;
  grid: BacktestGridCell[];     // пусто у прогонов до задачи 43
  calibration: BacktestDecile[]; // децили SR вне обучения; пусто, если веса не подбирали
  rating: RatingCalibration | null; // подбор весов SR (12.4); null — не запускали или мало данных
  reversal: ReversalReport | null; // null — развороты не выбраны
  disabled: { component: string; effect: string }[]; // чего нет на истории и что из-за этого не считалось
  gaps: BacktestGap[];
  skipped: { unfinished: number; hole: number; noAtr: number; unfilled: number }; // события без сделки: история кончилась
                                // раньше; нет части минут; монета слишком новая для ATR₅; лимит не исполнился
  warnings: string[]; }
/** Строка списка прогонов: `n` — сделок всего. */
export interface BacktestRunSummary extends Pick<BacktestReport, 'runId' | 'params' | 'status' | 'progress' | 'error'> {
  createdTs: number; n: number; }

/** Калибровка SR, которую применил трейдер: чем посчитан SR и чего ждать от каждого дециля. `feeBps` и `impulseMode` — как в прогоне. */
export interface SrCalibration { runId: string; weights: Settings['srWeights']; thresholds: Settings['srThresholds'];
  directionMode: Settings['directionMode']; feeBps: number; impulseMode: Settings['impulseMode'];
  deciles: Pick<BacktestDecile, 'decile' | 'n' | 'hitRate' | 'expectancyR' | 'from' | 'to'>[]; }

// Хранится в SQLite `settings` на сервере (единственный источник истины)
export interface Settings { defaultTf: TF; lastSymbol: string; favorites: string[];
  fibOrientation: 'extension' | 'retracement'; fibAnchor: 'candle' | 'swingLeg';
  fibShow: boolean; fibForming: boolean; fibLevels: number[]; // 7: F вкл/выкл, формирующаяся свеча, видимые уровни
  impulsePullback: boolean;     // 7: сетка отката последнего Импульса 0.382 / 0.5 / 0.618
  exitMode: 'split' | 'single'; // 10.7: выход калькулятора частями 50/30/20 или одним тейком
  hints: Record<string, { enabled: boolean; sound: boolean; minSeverity: Severity }>;
  srWeights: RatingRow['components'];
  srThresholds: { minQuoteVol24h: number; maxSpreadBps: number; // 10.6: фильтры, трапеция NATR₅, условия и баллы штрафов
    natr5: { zeroBelowPct: number; fullFromPct: number; fullToPct: number; zeroAbovePct: number };
    overheatAtr: number; crowdedFunding8hPct: number; fundingSoonMin: number; chopThreshold: number;
    penalties: { overheat: number; crowdedFunding: number; fundingSoon: number; chop: number } };
  takerFeeBps: number; // 10.6: fee_taker в стоимости входа CR; 10.7: издержки плана
  notify: { browser: boolean; minSr: number; favoritesOnly: boolean; sound: boolean; volume: number };
  telegram: { enabled: boolean; minSeverity: Severity; minSr: number; favoritesOnly: boolean; // 13.2: свои фильтры; работает, только если заданы токен и чат
    likelyBreakout: boolean; levelRetest: boolean; slopingRetest: boolean; // эти три приходят при любых важности и SR
    btcFall: boolean; // 10.2.2: «Падение вместе с BTC», тоже при любых важности и SR
    wakingStrong: boolean; waking: boolean; // 10.11: «Просыпается», склонные к пампам и остальные, тоже при любых важности и SR
    entryAdvice: boolean }; // H24 в виде «Рекомендую войти», тоже при любых важности и SR
  layout: '1x1' | '2x2';
  slopingLines: boolean;        // 5: 4ч наклонные на графике и подсказка H30
  structureLayer: boolean;      // 5: слой «Структура» (EQL, BOS, Order Block, D1/4ч) и подсказки H31, H32
  htfLevels: 'off' | HtfTF;
  vwap: { session: boolean; bands: boolean; anchors: { symbol: string; t: number }[] };
  riskUsdt: number; depositUsdt: number; // 10.7: риск на сделку; депозит для минимального плеча, 0 — не задан
  bookSource: BookSource; rpi: boolean;
  bookShow: boolean; bookScale: 'linear' | 'sqrt' | 'log';
  heatmap: Record<TF, boolean>; // 6: тепловая карта стакана по ТФ, клавиша T
  srCalibration: SrCalibration | null; // 12.4: применённая калибровка; действует, пока веса, пороги, режимы и комиссия те же
  reversalWeights: AppliedReversalWeights | null; // 10.7: подобранные веса E, null — веса по умолчанию
  directionMode: 'momentum' | 'meanReversion' | 'auto'; reversalPlan: boolean; // 10.7: план разворота на графике, клавиша X
  impulseMode: 'move' | 'volatility';
  cvdAnchor: 'firstVisible' | 'utcDay'; }
