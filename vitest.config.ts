import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      exclude: ["src/cli.ts", "src/index.ts"],
      thresholds: {
        lines: 70,
      },
    },
    // Disable real home env loading in all tests
    env: {
      MULTIX_DISABLE_HOME_ENV: "1",
      // Never write the real run ledger (~/.multix/history.jsonl) from tests.
      MULTIX_HISTORY: "0",
      // `catalog models|show` would read OpenRouter for its price fallback; tests that
      // exercise it turn it on with a pre-written cache or an injected fetch.
      MULTIX_OPENROUTER_FALLBACK: "off",
      MULTIX_PRICE_FEED: "off",
    },
  },
});
