import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const envDir = resolve(import.meta.dirname, "../..");
  const port = process.env.PORT ?? loadEnv(mode, envDir, "").PORT ?? "8080";
  const proxy = { "/ws": { target: `ws://127.0.0.1:${port}`, ws: true } };
  return {
    plugins: [react()],
    envDir,
    server: {
      port: 5173,
      strictPort: true,
      proxy,
    },
    preview: {
      headers: {
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws://localhost:4173 ws://127.0.0.1:4173; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy":
          "camera=(), microphone=(), geolocation=(), screen-wake-lock=(self)",
        "Cross-Origin-Opener-Policy": "same-origin",
      },
      port: 4173,
      strictPort: true,
      proxy,
    },
  };
});
