/**
 * Vite builds the SPA (`web/`) and, through the Cloudflare plugin, the Worker
 * (`src/`). In development the Worker runs inside workerd next to the Vite dev
 * server; in production the SPA is deployed as static assets of the same Worker.
 */
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { linkPublicDir } from "./vite/link-public";

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare(), linkPublicDir()],
  build: {
    // `public/` is exposed by linkPublicDir (hard links), not copied.
    copyPublicDir: false,
  },
});
