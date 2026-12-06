import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/helpers/no-network.ts"],
    env: { TZ: "UTC" },
  },
});
