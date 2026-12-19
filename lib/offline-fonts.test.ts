import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Offline guard (ticket 03 follow-up): `next/font/google` downloads the font on the server while
// `next dev` / `next build` start, which `FIXTURES=1` cannot intercept. Everything the UI renders
// with has to come from the repo / node_modules.
const ROOT = resolve(__dirname, "..");
const SOURCE_DIRS = ["app", "components", "lib", "e2e", "scripts"];
const FORBIDDEN = [/next\/font\/google/, /fonts\.googleapis\.com/, /fonts\.gstatic\.com/, /@import\s+url\(["']?https?:/];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css|mjs)$/.test(name) && !name.endsWith("offline-fonts.test.ts") ? [path] : [];
  });
}

describe("fonts work offline", () => {
  it("no source file reaches for Google Fonts", () => {
    const offenders = SOURCE_DIRS.flatMap((d) => sourceFiles(join(ROOT, d))).filter((file) => {
      const text = readFileSync(file, "utf8");
      return FORBIDDEN.some((re) => re.test(text));
    });
    expect(offenders).toEqual([]);
  });

  it("every local font file named in the layout exists", () => {
    const layout = join(ROOT, "app/layout.tsx");
    const src = readFileSync(layout, "utf8");
    const files = [...src.matchAll(/src:\s*["']([^"']+\.woff2?)["']/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThanOrEqual(2); // sans + mono
    for (const file of files) expect(existsSync(resolve(dirname(layout), file)), file).toBe(true);
  });

  it("the layout keeps the CSS variables globals.css reads", () => {
    const src = readFileSync(join(ROOT, "app/layout.tsx"), "utf8");
    expect(src).toContain('variable: "--font-sans"');
    expect(src).toContain('variable: "--font-geist-mono"');
  });
});
