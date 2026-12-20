/**
 * Dedicated test config: without it Vitest would load vite.config.ts and start
 * the Cloudflare plugin (workerd) for tests that need neither.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"] },
});
