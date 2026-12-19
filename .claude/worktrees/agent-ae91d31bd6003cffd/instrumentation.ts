// Runs once when the Next.js server starts: begin measuring the exchange clock offset (PRD §2)
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { serverClock } = await import("@/lib/server/runtime");
  serverClock();
}
