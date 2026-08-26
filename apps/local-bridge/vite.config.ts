import { defineConfig } from "vite";

export default defineConfig({
  root: ".",
  build: {
    outDir: "dist/client",
    emptyOutDir: false,
  },
  server: {
    port: 3211,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:3210",
      "/artifacts": "http://127.0.0.1:3210",
    },
  },
});
