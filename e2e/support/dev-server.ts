import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A second dev server next to Playwright's own, on its own port, build folder, tsconfig copy and
// database file: for the tests that restart the server or replay a recording of their own.

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

export interface DevServerSetup {
  port: number;
  origin: string;
  /** Temporary folder of this server: its database lives here, and so may a recording. */
  dir: string;
  dbPath: string;
  /** stdout and stderr of the server, for a test that wants to attach it on failure. */
  logPath: string;
  distDir: string;
  tsconfig: string;
  /** Removes the temporary folder, the build folder and the tsconfig copy. */
  cleanup: () => void;
}

/** Port, folders and files for one extra dev server; nothing is started yet. */
export async function prepareDevServer(): Promise<DevServerSetup> {
  const dir = mkdtempSync(join(tmpdir(), "terminal-e2e-"));
  const tag = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const distDir = `.next-e2e-${tag}`;
  // `next dev` adds its build folder to the tsconfig it reads; give it a copy so the real file does not change
  // (a change would make Playwright's own dev server restart in the middle of the other tests)
  const tsconfig = `tsconfig.e2e-${tag}.json`;
  copyFileSync("tsconfig.json", tsconfig);
  const port = await freePort();
  return {
    port, origin: `http://localhost:${port}`, dir, dbPath: join(dir, "terminal.db"), logPath: join(dir, "server.log"), distDir, tsconfig,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(distDir, { recursive: true, force: true });
      rmSync(tsconfig, { force: true });
    },
  };
}

/** Starts `bun run dev` with FIXTURES=1 (it must not reach Binance either) and waits until it answers. */
export async function startDevServer(setup: DevServerSetup, env: Record<string, string> = {}): Promise<ChildProcess> {
  const child = spawn("bun", ["run", "dev", "--port", String(setup.port)], {
    env: {
      ...process.env, DB_PATH: setup.dbPath, NEXT_DIST_DIR: setup.distDir, NEXT_TSCONFIG: setup.tsconfig,
      FIXTURES: "1", FIXTURES_SPEED: "20", BINANCE_REST: "http://127.0.0.1:9", BINANCE_WS: "ws://127.0.0.1:9",
      BYBIT_REST: "http://127.0.0.1:9", BYBIT_WS: "ws://127.0.0.1:9", BINANCE_ARCHIVE: "http://127.0.0.1:9",
      ...env,
    },
    stdio: ["ignore", openSync(setup.logPath, "a"), openSync(setup.logPath, "a")],
    detached: true, // its own process group, so the whole tree can be stopped
  });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${setup.origin}/api/settings`)).ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  await stopDevServer(child);
  let log = "";
  try { log = readFileSync(setup.logPath, "utf8").slice(-4000); } catch { /* no log */ }
  throw new Error(`dev server did not start; the end of its log:\n${log}`);
}

export async function stopDevServer(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
}
