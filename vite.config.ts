import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Keep local browser requests same-origin; Vite forwards API, image files,
    // and health checks to Express to avoid separate CORS setup in development.
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/files": "http://127.0.0.1:3000",
      "/health": "http://127.0.0.1:3000",
    },
  },
});
