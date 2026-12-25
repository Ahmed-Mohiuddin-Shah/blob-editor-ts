import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
    // ffmpeg encodes take several seconds each and slow down on a busy machine.
    testTimeout: 30_000,
  },
});
