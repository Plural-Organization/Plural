import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Hooks start and stop real Python hosts (`uv run`), which is slow on a loaded machine.
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
