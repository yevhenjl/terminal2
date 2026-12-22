# Scalp Terminal

Однопользовательский крипто-терминал для скальпинга на Binance USD-M Futures: график свечей 1m/5m/15m/1h с панелями объёма и Open Interest, список активов с поиском и избранным, скринер «Рекомендуемые» (Импульс ≥ 5% за 5 минут и Пробой 15m) с браузерными уведомлениями и звуком. Только открытые API, без ключей.

Требования продукта — [docs/prd.md](docs/prd.md), решения — [docs/adr/](docs/adr/), термины — [GLOSSARY.md](GLOSSARY.md). Сейчас готов этап M1 (ADR-0003); его приёмка — [docs/m1-acceptance.md](docs/m1-acceptance.md).

## Что нужно

- [Bun](https://bun.sh) 1.4+ (менеджер пакетов и запуск скриптов).
- Node.js 24 (`.nvmrc`; `nvm use`). На Node 22 тесты WebSocket падают с «CloseEvent is not defined».
- Доступ к `fapi.binance.com` и `fstream.binance.com` для живых данных. Bybit (`api.bybit.com`, `stream.bybit.com`) нужен для суммарного OI; без него терминал работает на OI Binance. Из облачных датацентров США Binance отвечает 451/403: запускайте локально.

## Запуск

```bash
bun install
cp .env.example .env.local   # необязательно: без файла берутся значения по умолчанию
bun run dev                  # http://localhost:3000
```

`.env.local` (Next.js читает его сам; в git не попадает):

| Переменная | По умолчанию | Зачем |
| --- | --- | --- |
| `BINANCE_REST`, `BINANCE_WS`, `NEXT_PUBLIC_BINANCE_WS` | `https://fapi.binance.com`, `wss://fstream.binance.com` | адреса Binance для сервера и браузера |
| `DB_PATH` | `./data/terminal.db` | SQLite: настройки, избранное, журнал сигналов |
| `FIXTURES`, `FIXTURES_SPEED`, `FIXTURES_FILE` | выключено, ×1, `fixtures/recording.jsonl` | работа на записи без сети (ниже) |

Остальные переменные `.env.example` (Basic Auth, Telegram, `LOG_LEVEL`) пока не используются: они придут в M3.

Для долгой работы используйте сборку, а не dev-сервер (он заметно тяжелее по памяти):

```bash
bun run build && bun run start
```

Сервер — один долгоживущий процесс: скринер стартует вместе с ним и держит WebSocket Binance. Состояние — `GET /api/health` (WebSocket, вес REST, смещение часов, память).

## Без сети: фикстуры

```bash
FIXTURES=1 bun run dev                     # сервер и браузер играют fixtures/recording.jsonl
FIXTURES=1 FIXTURES_SPEED=20 bun run dev   # ×20; в браузере также ?fixtures_speed=N
```

В этом режиме ни один запрос не уходит наружу. Новую запись (30 минут живого рынка) делает `bun run fixtures:record`. Стаканы Binance и Bybit (снимки и потоки за одну минуту) записывает `bun run fixtures:record-books`, а `bun run fixtures:record-books --coverage` показывает, как далеко от цены достаёт снимок Binance из 1000 уровней.

## Горячие клавиши

`1`–`4` — таймфрейм, `/` — поиск, `↑`/`↓` — по списку, `S` — в избранное, `R` — «Рекомендуемые», `M` — звук, `H` — карточки подсказок, `Shift+H` — история подсказок, `A` — алерт на цене под курсором, `Esc` — закрыть панель.

Правый клик по графику предлагает «Алерт здесь». Линию алерта перетаскивают мышью, клик по ней открывает меню: направление, по тику или по закрытию свечи, повтор, удаление. Алерты проверяет сервер, поэтому они работают и при закрытой вкладке.

## Проверки

| Команда | Что делает |
| --- | --- |
| `bun run typecheck` | типы |
| `bun run lint` | ESLint |
| `bun run test` | Vitest (именно `bun run test`, не `bun test`) |
| `bun run test:e2e` | Playwright на фикстурах, без сети; локально через установленный Google Chrome, `PW_BUNDLED_CHROMIUM=1` — через Chromium Playwright |
| `bun run soak` | 24-часовой прогон (ниже) |

CI (`.github/workflows/ci.yml`) гоняет lint, typecheck, test, build и e2e на каждый PR.

## 24-часовой прогон

Цели M1 (PRD §15): память вкладки (JS heap) < 300 MB, память сервера ≤ 300 MB, вес REST Binance ≤ 50% лимита, ни одного бана 418, задержка цены ≤ 1 с от времени события в домашней сети (≤ 300 мс на VPS рядом с Binance: `bun run soak --latency-target 300`).

```bash
bun run build && caffeinate -i bun run start   # терминал 1: живой рынок на :3000
caffeinate -i bun run soak                     # терминал 2: 24 ч; --hours, --interval (с), --url, --churn (мин)
```

`caffeinate -i` (macOS) не даёт ноутбуку уснуть: во сне замирают и сервер, и вкладка, и такой прогон не засчитывается.

Скрипт открывает терминал в отдельном Chrome, раз в 10 минут переключает символ и таймфрейм, раз в минуту пишет JS heap вкладки (после сборки мусора), её задержку цены (p95, она же видна при наведении на индикатор связи) и `/api/health` сервера (RSS, пиковый `X-MBX-USED-WEIGHT-1M`, счётчики 418 и 429). Результат — `data/soak/<время запуска>/report.md` (обновляется каждый час и в конце), сырые замеры — `samples.jsonl`. Прогон не пройден, если вышел за любую цель, длился меньше заказанного, прерывался дольше трёх интервалов, потерял больше 5% замеров или вкладка падала (упавшую вкладку скрипт открывает снова). Ctrl+C останавливает прогон досрочно и всё равно пишет отчёт. Пересчитать отчёт по сохранённым замерам, например с другой целью: `bun run soak:report data/soak/<время запуска> --latency-target 300` (план прогона берётся из его `plan.json`, результат — в `report-recomputed.md`, исходный отчёт не меняется).
