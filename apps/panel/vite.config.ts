import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const reactVendor = /[\\/]node_modules[\\/](?:react|react-dom|react-router|scheduler)[\\/]/;
const uiVendor = /[\\/]node_modules[\\/](?:radix-ui|@tanstack[\\/]react-query|lucide-react)[\\/]/;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: Number(process.env.PANEL_PORT ?? 8080), strictPort: true },
  build: {
    rollupOptions: {
      output: {
        // Vite 8 (Rolldown) takes a function here; the Rollup object form is unsupported.
        manualChunks(id) {
          if (reactVendor.test(id)) return 'react';
          if (uiVendor.test(id)) return 'ui';
        },
      },
    },
  },
});
