import { connection } from "next/server";
import { startScreener } from "@/lib/server/runtime";
import { createStreamResponse } from "@/lib/server/stream";

// The one SSE endpoint of the server contour (PRD §3, §10.5). Cache Components does not allow the
// `runtime` / `dynamic` exports of the PRD: Node.js is the default and `connection()` makes it dynamic.
export async function GET(request: Request) {
  await connection();
  // instrumentation.ts started the engine already; this is the same instance (and a no-op) unless it did not run
  const engine = startScreener();
  return createStreamResponse({ engine, signal: request.signal });
}
