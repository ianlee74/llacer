import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` serves the app with hot reload and forwards the API to `brain serve`
// (default http://127.0.0.1:4823, or LLACER_SERVER). Sign in once through the dev server
// (http://localhost:5173/signin?t=<code>) so the cookie lands on its origin.
const target = process.env.LLACER_SERVER ?? "http://127.0.0.1:4823";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // changeOrigin: the server only answers to its own host name (DNS-rebinding check).
      "/api": { target, changeOrigin: true },
      "/signin": { target, changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
