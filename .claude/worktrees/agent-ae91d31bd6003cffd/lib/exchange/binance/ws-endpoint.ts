// Browser WebSocket base: only NEXT_PUBLIC_* variables reach client code, so this lives apart from
// the server-only REST base (PRD App. C)
export const BINANCE_WS = process.env.NEXT_PUBLIC_BINANCE_WS ?? "wss://fstream.binance.com";
