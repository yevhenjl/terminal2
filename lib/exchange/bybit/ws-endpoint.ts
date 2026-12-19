// Browser Bybit WebSocket base for the book strip (PRD §2: the browser opens `orderbook.full` directly); only
// NEXT_PUBLIC_* variables reach client code. The route `/v5/public/linear` is added by BYBIT_PROTOCOL
export const BYBIT_BROWSER_WS = process.env.NEXT_PUBLIC_BYBIT_WS ?? "wss://stream.bybit.com";
