import { Player } from "./player";
import type { Recording } from "./recording";

/**
 * One recorded WebSocket stream as a server-sent-events body: `data: <raw message>` per
 * message, paced by the Player. It stays open after the last message, because a closed
 * EventSource would reconnect and restart the replay.
 */
export function replayStream(recording: Recording, stream: string, speed: number): ReadableStream<Uint8Array> {
  const entries = recording.ws.filter((e) => e.stream === stream);
  const encoder = new TextEncoder();
  let player: Player<(typeof entries)[number]> | null = null;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      player = new Player(entries, {
        speed,
        onMessage: (entry) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(entry.data)}\n\n`)),
      });
      player.start();
    },
    cancel() {
      player?.stop();
    },
  });
}
