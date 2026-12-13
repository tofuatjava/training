import { defineConfig } from "vite";

export default defineConfig({
  build: { target: "es2022" },
  server: {
    host: true,
    port: 5174,
    // File change events do not reach WSL from Windows drives (/mnt/c); poll instead.
    watch: { usePolling: true },
  },
});
