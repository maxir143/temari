import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  // astro dev uses this port; the mode switch frees it before dev starts.
  server: { port: 8081 },
});
