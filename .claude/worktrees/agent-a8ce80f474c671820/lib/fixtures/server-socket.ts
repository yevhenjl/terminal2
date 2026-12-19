import type { WsSocket } from "@/lib/ws/ws-manager";
import { FixtureSocket, type StreamOpener } from "./fixture-socket";
import { Player, resolveSpeed } from "./player";
import { loadRecording } from "./server";

/** Plays one recorded stream inside the server process (no HTTP hop). */
const inProcessOpener: StreamOpener = (stream, speed, { onMessage }) => {
  const entries = loadRecording().ws.filter((e) => e.stream === stream);
  const player = new Player(entries, { speed, onMessage: (entry) => onMessage(JSON.stringify(entry.data)) });
  player.start();
  return { close: () => player.stop() };
};

/** The server's WebSocket in FIXTURES mode (screener engine): the recording instead of Binance. */
export function createServerSocket(): WsSocket {
  return new FixtureSocket({ speed: resolveSpeed(process.env.FIXTURES_SPEED), openStream: inProcessOpener });
}
