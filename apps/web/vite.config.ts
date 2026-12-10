import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev server: UI on 5273, API proxied to the Fastify server (default 8080).
const apiTarget = process.env["SENTINELQA_API"] ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5273,
    strictPort: true,
    proxy: {
      "/api": { target: apiTarget },
    },
  },
  build: { outDir: "dist" },
});