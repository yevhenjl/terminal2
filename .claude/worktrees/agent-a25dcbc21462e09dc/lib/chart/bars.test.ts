import { expect, test } from "vitest";
import rest from "@/fixtures/binance/klines-BTCUSDT-5m-120.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { toBar } from "./bars";
import { CandleFeed } from "./candle-feed";

// [openTime, open, high, low, close, volume, closeTime, ...]: the JSON import widens the tuple to a union array
const rows = rest.rows as unknown as [number, string, string, string, string, string, number][];

// Acceptance (PRD §5): OHLC of the last 100 closed candles equals Binance Futures. The fixture is a
// REST response recorded from fapi.binance.com exactly as sent (prices are decimal strings).
test("the last 100 closed candles on the chart carry exactly the OHLC Binance sent", async () => {
  const server = new FakeWsServer();
  const manager = new WsManager({
    baseUrl: "wss://fake.test", createSocket: server.createSocket, log: { info() {}, warn() {} },
  });
  let snapshot: ReturnType<typeof toBar>[] = [];
  const feed = new CandleFeed({
    symbol: "BTCUSDT", tf: "5m", stream: manager, log: { info() {}, warn() {} },
    fetchHistory: async () => parseKlineRows(rest.rows, rest.fetchedAt),
    onSnapshot: (candles) => { snapshot = candles.map(toBar); },
    onRepair: () => {}, onOlder: () => {}, onUpdate: () => {}, onStatus: () => {},
  });
  feed.start();
  await new Promise((r) => setTimeout(r, 20));
  feed.stop();
  manager.close();

  expect(snapshot).toHaveLength(rows.length);
  // Closed rows are those whose closeTime has passed when Binance answered
  const closedRows = rows.filter((row) => row[6] <= rest.fetchedAt).slice(-100);
  expect(closedRows).toHaveLength(100);
  const chartBars = snapshot.filter((bar) => closedRows.some((row) => row[0] / 1000 === bar.time)).slice(-100);
  expect(chartBars).toHaveLength(100);

  closedRows.forEach((row, i) => {
    expect(chartBars[i]).toEqual({
      time: row[0] / 1000, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]),
    });
  });
});

test("a recorded candle keeps its exact price digits", () => {
  // Spot check against literals copied from the Binance response, not computed by the code under test
  const [first] = parseKlineRows([[1797459000000, "43999.90", "44105.60", "43970.40", "44081.90", "1558.837", 1797459299999, "1", 1, "1", "1", "0"]], 1797500000000);
  expect(toBar(first)).toEqual({ time: 1797459000, open: 43999.9, high: 44105.6, low: 43970.4, close: 44081.9 });
});
