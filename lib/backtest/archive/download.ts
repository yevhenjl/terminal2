import { createHash } from "node:crypto";
import { DEFAULTS } from "@/config/defaults";
import { BINANCE_ARCHIVE } from "@/lib/exchange/binance/endpoints";
import { fixturesEnabled } from "@/lib/fixtures/server";
import { archiveName, archivePath, type ArchiveSeries } from "./files";
import { unzipSingle } from "./zip";

const CFG = DEFAULTS.backtest.archive;

/** The site does not answer as it should. Not the same as a file that is not there. */
export class ArchiveUnavailableError extends Error {}

/** A file that came but must not be used: wrong checksum, damaged, or not the expected format. */
export class ArchiveRejectedError extends Error {}

export interface DownloadOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface ArchiveFile {
  csv: Buffer;
  zipBytes: number;
  sha256: string;
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * One file of the archive, its SHA-256 checked against the `.CHECKSUM` next to it (PRD §12.1) before anything reads it;
 * null when the site has no such file. `period` is `YYYY-MM-DD` or `YYYY-MM`.
 */
export async function downloadArchive(
  symbol: string, series: ArchiveSeries, period: string, options: DownloadOptions = {},
): Promise<ArchiveFile | null> {
  // a slash too many would make every file a 404
  const url = `${(options.baseUrl ?? BINANCE_ARCHIVE).replace(/\/+$/, "")}/${archivePath(symbol, series, period)}`;
  const name = `${archiveName(symbol, series, period)}.zip`;
  for (let attempt = 1; ; attempt++) {
    const [zip, checksum] = await Promise.all([get(url, options), get(`${url}.CHECKSUM`, options)]);
    if (!zip) return null;
    if (!checksum) throw new ArchiveRejectedError(`${name} has no CHECKSUM file`);
    const expected = expectedSha256(checksum.toString("utf8"), name);
    const sha256 = createHash("sha256").update(zip).digest("hex");
    if (sha256 === expected) {
      try {
        return { csv: unzipSingle(zip), zipBytes: zip.length, sha256 };
      } catch (error) {
        throw new ArchiveRejectedError(`${name}: ${error instanceof Error ? error.message : error}`);
      }
    }
    // Binance replaces files now and then: the two requests may have met different versions
    if (attempt >= CFG.checksumAttempts) throw new ArchiveRejectedError(`${name}: SHA-256 is ${sha256}, CHECKSUM says ${expected}`);
  }
}

/** The hash of a `.CHECKSUM` file, `<sha256>  <file name>`. */
function expectedSha256(text: string, name: string): string {
  const [hash, file] = text.trim().split(/\s+/);
  if (!/^[0-9a-f]{64}$/i.test(hash) || file !== name) throw new ArchiveRejectedError(`${name}: the CHECKSUM file is about something else`);
  return hash.toLowerCase();
}

/** GET with retries; null on 404. */
async function get(url: string, options: DownloadOptions): Promise<Buffer | null> {
  if (!options.fetch && fixturesEnabled()) throw new ArchiveUnavailableError(`FIXTURES mode does not go to the network: ${url}`);
  const request = options.fetch ?? fetch;
  let problem = "";
  for (let attempt = 0; attempt < CFG.attempts; attempt++) {
    if (attempt > 0) await (options.sleep ?? pause)(CFG.retrySec * 1000 * 2 ** (attempt - 1));
    try {
      const response = await request(url, { cache: "no-store", signal: AbortSignal.timeout(CFG.timeoutSec * 1000) });
      if (response.status === 404) return null;
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = `HTTP ${response.status}`;
      if (response.status < 500 && response.status !== 429) break; // 403, 451: asking again changes nothing
    } catch (error) {
      problem = String(error);
    }
  }
  throw new ArchiveUnavailableError(`${url}: ${problem}`);
}
