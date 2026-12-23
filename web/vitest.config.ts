// The web app's component tests (`npm test` here, or `npm run web:test` at the root). Kept apart
// from vite.config.ts so the build and its service-worker plugin stay as they are. Tests mock
// src/api.ts and never reach the network, the server or Claude.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    // Each vi.fn()'s calls are forgotten between tests; files set their stubs' answers in beforeEach.
    clearMocks: true,
  },
});
