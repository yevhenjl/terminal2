import { resolveSpeed } from "@/lib/fixtures/player";
import { fixturesEnabled, loadRecording } from "@/lib/fixtures/server";
import { replayStream } from "@/lib/fixtures/stream";

// FIXTURES=1 only: replays one recorded WebSocket stream as server-sent events (T05)
export async function GET(request: Request) {
  if (!fixturesEnabled()) return Response.json({ error: "fixtures mode is off" }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const stream = params.get("stream");
  if (!stream) return Response.json({ error: "stream is required" }, { status: 400 });
  const speed = resolveSpeed(params.get("speed"), process.env.FIXTURES_SPEED);

  let recording;
  try {
    recording = loadRecording();
  } catch (error) {
    return Response.json({ error: `cannot read the recording: ${String(error)}` }, { status: 500 });
  }
  // A stream that was not recorded stays open and silent: an error would make the browser's
  // manager reconnect in a loop. The header and the log say what is missing.
  const recorded = recording.ws.some((e) => e.stream === stream);
  if (!recorded) console.warn(`fixtures: stream ${stream} is not in the recording, it will stay silent`);

  return new Response(replayStream(recording, stream, speed), {
    headers: {
      "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
      ...(!recorded && { "X-Fixture-Stream": "missing" }),
    },
  });
}
