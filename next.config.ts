import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // FIXTURES=1 (server) is mirrored for the browser bundle, which only sees NEXT_PUBLIC_* values
  env: {
    NEXT_PUBLIC_FIXTURES: process.env.FIXTURES === "1" ? "1" : "",
    NEXT_PUBLIC_FIXTURES_SPEED: process.env.FIXTURES_SPEED ?? "",
  },
  // The links in Telegram messages lead to 127.0.0.1 (Telegram drops links to `localhost`): `next dev` must serve it too
  // and the address the trader gave for them
  allowedDevOrigins: ["127.0.0.1", ...(URL.canParse(process.env.TERMINAL_URL ?? "") ? [new URL(process.env.TERMINAL_URL!).hostname] : [])],
  // The restart e2e test runs a second dev server next to Playwright's own; each needs its own build folder
  distDir: process.env.NEXT_DIST_DIR || ".next",
  typescript: { tsconfigPath: process.env.NEXT_TSCONFIG || "tsconfig.json" },
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // Pin the root: a stray lockfile in a parent folder would otherwise be considered
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
