import { resolveSpeed } from "@/lib/fixtures/player";
import { fixturesEnabled, loadRecording, recordingWithStream } from "@/lib/fixtures/server";
import { replayStream } from "@/lib/fixtures/stream";

// FIXTURES=1 only: replays one recorded WebSocket stream as server-sent events (T05)
export async function GET(request: Request) {
  if (!fixturesEnabled()) return Response.json({ error: "fixtures mode is off" }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const stream = params.get("stream");
  if (!stream) return Response.json({ error: "stream is required" }, { status: 400 });
  const speed = resolveSpeed(params.get("speed"), process.env.FIXTURES_SPEED);

  let recording;
  let recorded;
  try {
    // the main recording, or a Bybit book recording for `orderbook.full.*` (ticket 20)
    const holder = recordingWithStream(stream);
    recorded = holder !== null;
    recording = holder ?? loadRecording();
  } catch (error) {
    return Response.json({ error: `cannot read the recording: ${String(error)}` }, { status: 500 });
  }
  // `check=1`: only whether the stream is recorded, so the browser opens no silent EventSource for it
  if (params.get("check") === "1") return Response.json({ recorded });
  // A stream that was not recorded stays open and silent: an error would make the browser's
  // manager reconnect in a loop. The header and the log say what is missing.
  if (!recorded) console.warn(`fixtures: stream ${stream} is not in the recording, it will stay silent`);

  // `format=json`: every message of the stream at once with its offset, for a client that paces them itself. The Bybit
  // book socket uses it: one more open EventSource would take the browser's last free HTTP/1.1 connection to the
  // dev server (six per host), and the snapshot request behind it would wait forever
  if (params.get("format") === "json") {
    return Response.json({ entries: recording.ws.filter((e) => e.stream === stream).map((e) => ({ t: e.t, data: e.data })) });
  }

  return new Response(replayStream(recording, stream, speed), {
    headers: {
      "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
      ...(!recorded && { "X-Fixture-Stream": "missing" }),
    },
  });
}
