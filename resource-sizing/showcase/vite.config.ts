import { defineConfig } from "vite";

export default defineConfig({
  build: { target: "es2022" },
  server: {
    host: true,
    // Step 0 (kubernetes-under-the-hood) uses 5174, so both can run at the same time.
    port: 5175,
    // File change events do not reach WSL from Windows drives (/mnt/c); poll instead.
    watch: { usePolling: true },
  },
});
