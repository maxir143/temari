import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  // astro dev uses this port; the mode switch frees it before dev starts.
  server: { port: Number(process.env.LANDING_PORT ?? 8081) },
});
