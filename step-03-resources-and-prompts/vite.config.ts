import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Vite bundles our TypeScript files into the code we upload. Cloudflare's
// plugin makes it build and run that code the way Cloudflare's servers do.
// The plugin reads the Worker's settings from cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflare()],
});
