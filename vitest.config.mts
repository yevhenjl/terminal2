import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

// Default environment is node: most tests are pure math. Component tests opt in
// to jsdom with a `// @vitest-environment jsdom` docblock.
export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: "node",
    // A test that reaches the server runtime (screener settings, signal journal) must not touch ./data/terminal.db
    env: { DB_PATH: ":memory:" },
    // The WsManager 23 h test advances fake timers through ~8000 idle probes; 5 s is not enough on a busy machine
    testTimeout: 20_000,
    include: ["**/*.test.{ts,tsx}"],
    // .claude/ holds agent worktrees: full copies of the repo that must not be collected as tests
    exclude: ["node_modules/**", ".next/**", "e2e/**", ".claude/**"],
  },
});
