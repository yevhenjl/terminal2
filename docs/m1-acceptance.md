# Приёмка M1: скринер и график

Тикет 15 (`.scratch/scalp-terminal-v1/issues/15-m1-acceptance.md`), ADR-0003. Здесь каждый критерий приёмки разделов PRD, которые входят в M1, сопоставлен с тем, чем он проверен. «Авто» — проверка в CI (Vitest или Playwright на фикстурах). «Живой» — проверка на реальном рынке на локальной машине.

Как проверять самому: `bun run test`, `bun run test:e2e` (смоук M1 — `e2e/m1-smoke.spec.ts`), 24-часовой прогон — `bun run soak` (README).

## Смоук M1 на фикстурах

`e2e/m1-smoke.spec.ts` поднимает отдельный dev-сервер на записи `fixtures/recording.jsonl` с искусственным ростом SOLUSDT (лесенка по 3%) и без единой заглушки нашего API: график BTCUSDT с историей и живой репликой, панели объёма и OI, переключение таймфрейма, список активов, поиск с исправлением раскладки, звезда избранного в серверных настройках, настоящий Импульс от скринера (⚡ в списке, счётчик, браузерное уведомление и звук), панель «Рекомендуемые» по `R`, переход по строке, `M`, перезагрузка с сохранением избранного, символа и выключенного звука, `/api/health`.

## §5. График свечей

| Критерий | Чем проверен | |
| --- | --- | --- |
| Переключение таймфрейма < 1 с | `e2e/full-chart.spec.ts` «hotkeys 1-4 … in under a second» | Авто ✅ |
| Повторное переключение из кэша < 200 мс | `e2e/full-chart.spec.ts` «switching back within 60 s … under 200 ms» | Авто ✅ |
| OHLC последних 100 закрытых свечей совпадает с Binance | сравнение `/api/klines` с `fapi.binance.com/fapi/v1/klines` на локальной машине | Живой ⏳ |
| Сеть отключена на 60 с: график восстанавливается без дыр | `lib/chart/candle-feed.test.ts` «network off for 60 s across a candle close», `e2e/chart.spec.ts` «a dropped connection …» | Авто ✅ |

## §8. Объём и Open Interest

| Критерий | Чем проверен | |
| --- | --- | --- |
| Столбики объёма совпадают с Binance | сравнение `quoteAssetVolume` последних 100 свечей `/api/klines` с Binance, вместе с OHLC из §5 | Живой ⏳ |
| Объём в USDT с переключением на монеты, SMA20, выделение > 2×SMA20, прогноз объёма к закрытию | `e2e/panes.spec.ts`, `lib/chart/volume-series.test.ts`, `lib/indicators/volume.test.ts` | Авто ✅ |
| OI: привязка точки к свече по концу периода, на живой точке биржи | `lib/exchange/binance/open-interest.test.ts` на фикстуре `oi-alignment-BTCUSDT.json`, `lib/chart/oi-series.test.ts` | Авто ✅ |
| OI: догрузка влево по `endTime`, «нет данных» старше 30 дней, 1m показывает 5m-ряд | `e2e/panes.spec.ts` | Авто ✅ |
| OI: живая точка раз в 10 с, сумма Binance + Bybit по умолчанию, Bybit недоступен / символа нет на Bybit | `e2e/panes.spec.ts`, `app/api/oi/sum.test.ts`, `lib/server/bybit-oi.test.ts` | Авто ✅ |
| Легенда: OI и изменение за 1, 3 и 12 свечей | `e2e/panes.spec.ts` | Авто ✅ |

## §9. Список активов

| Критерий | Чем проверен | |
| --- | --- | --- |
| Поиск отвечает < 50 мс | `lib/assets/search.test.ts` (600 символов) | Авто ✅ |
| Избранное переживает перезагрузку страницы и сервера | `e2e/favorites.spec.ts`, `e2e/settings-persistence.spec.ts`, смоук M1 | Авто ✅ |
| 500 строк: в DOM только видимые, прокрутка до конца при живых обновлениях | `e2e/asset-list.spec.ts` «500 symbols …» | Авто ✅; плавность на глаз — живой ⏳ |
| Поиск с началом слова первым, исправление раскладки, Enter, сортировки, фильтр ликвидности, подсветка 300 мс, бейджи | `e2e/asset-list.spec.ts`, `lib/assets/*.test.ts` | Авто ✅ |

## §10.1–10.5. Скринер

| Критерий | Чем проверен | |
| --- | --- | --- |
| Вселенная: TRADING, ≥ 20M, ≥ 3 дня, без стейблкоинов и TradFi, прогрев 200×15m и 300×5m | `lib/exchange/binance/symbols.test.ts`, `lib/screener/warmup.test.ts`, `lib/screener/breakout-screener.test.ts` | Авто ✅ |
| Импульс: формулы M↑/M↓ и R₅, режим «Волатильность», 10 минут хвоста, повтор через 15 мин или +2,5%, холодный старт по 1m | `lib/screener/impulse.test.ts`, `impulse-fixture.test.ts`, `engine.test.ts`, `minmax-window.test.ts` | Авто ✅ |
| Импульс в интерфейсе ≤ 3 с от события | `lib/server/impulse-latency.test.ts` (сервер ≤ 1 с), `e2e/impulse.spec.ts` (браузер) | Авто ✅ |
| Пробой 15m: состояния, перегрев, сила, ΔOI, OI-фолбэк | `lib/screener/breakout.test.ts`, `breakout-fixture.test.ts`, `lib/server/oi-fallback.test.ts` | Авто ✅ |
| После перезапуска сервера сигналы пробоя через ≤ 60 с | `lib/screener/breakout-screener.test.ts` «after a restart, a Breakout is on the stream ≤ 60 s later»; живой прогон тикета 12: первый пробой через 13 с | Авто ✅ |
| На фикстурах M₅, H\_N, ATR, RVOL, сила пробоя совпадают с эталоном | `lib/screener/impulse-fixture.test.ts`, `lib/screener/breakout-fixture.test.ts` | Авто ✅ |
| Прогрев не выше 50% веса | живой прогон тикета 12: пик 439 из 2400 (18%) | Живой ✅ |
| Клик по пробою — символ на 5m с уровнем пунктиром, двойной клик — 15m | `e2e/breakout.spec.ts` | Авто ✅ |
| Уведомления и разные звуки, «только избранное», сила ≥ 70, только без фокуса, разрешение по кнопке | `e2e/notifications.spec.ts`, смоук M1, `lib/notify/*.test.ts` | Авто ✅ |
| Журнал сигналов в SQLite | `lib/signals/journal.test.ts` | Авто ✅ |
| SSE: `snapshot`, `diff`, `signal`, `tickers`, `: ping` раз в 15 с, поле `ts` | `lib/server/stream.test.ts` | Авто ✅ |

## §15. Нефункциональные требования

| Требование | Чем проверено | |
| --- | --- | --- |
| Задержка цены ≤ 300 мс от `E` | индикатор связи показывает p50/p95 (наведение), `bun run soak` пишет p95 раз в минуту; `lib/chart/latency-stats.test.ts` (см. примечание) | Живой ⏳ |
| Задержка сигнала ≤ 3 с | см. Импульс выше | Авто ✅ |
| Память вкладки < 300 MB (JS heap после сборки мусора), сервера ≤ 300 MB (RSS), вес REST ≤ 50%, нет 418 | `bun run soak`, 24 ч | Живой ⏳ |
| FPS графика ≥ 50 | Chrome Performance на локальной машине (стакан и Фибо придут в M2) | Живой ⏳ |
| Первая отрисовка графика ≤ 1,5 с | Lighthouse / Web Vitals на сборке | Живой ⏳ |
| Восстановление после обрыва без дыр | см. §5 | Авто ✅ |
| WebSocket: бэкофф 1…30 с ±20%, восстановление подписок, переподключение через 23 ч, watchdog 20 с | `lib/ws/ws-manager.test.ts` | Авто ✅ |
| Ограничитель: окно веса, 429 — пауза, 418 — стоп и красный баннер | `lib/exchange/binance/rate-limiter.test.ts`, `e2e/chart.spec.ts` «an IP ban shows the red banner» | Авто ✅ |
| Смещение часов > 1 с — предупреждение | `lib/clock/clock-sync.test.ts`, `e2e/chart.spec.ts` | Авто ✅ |
| zod-валидация, плохое сообщение не роняет поток | `lib/exchange/binance/*.test.ts` | Авто ✅ |
| «Данные устарели» после 5 с тишины | `e2e/chart.spec.ts`, `lib/chart/stale.test.ts` | Авто ✅ |

Примечание о задержке цены. Замер берётся, когда сообщение WebSocket разобрано, а не когда график его нарисовал (отрисовка идёт в том же кадре). Смещение часов браузера измеряется через `/api/time` сервера, поэтому ошибка поправки — порядка половины RTT до Binance, десятки миллисекунд. Вердикт прогона — медиана поминутных p95: одна минута с сетевым сбоем не проваливает цель, а обычная задержка выше 300 мс проваливает. В режиме фикстур задержка не показывается: времена событий в записи старые.

## Результаты живых проверок

Заполняется по итогам прогона на локальной машине.
