import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const reactVendor = /[\\/]node_modules[\\/](?:react|react-dom|react-router|scheduler)[\\/]/;
const uiVendor = /[\\/]node_modules[\\/](?:radix-ui|@tanstack[\\/]react-query|lucide-react)[\\/]/;

// Dev/private helper only: the proxy injects the operator key server-side; never deploy the panel publicly.
const apiProxy = () => {
  const operatorKey = process.env.OPERATOR_KEY;
  if (!operatorKey) {
    throw new Error('OPERATOR_KEY is required: the panel dev proxy authenticates as the operator.');
  }
  return {
    '/v1': {
      target: process.env.VITE_API_URL ?? 'http://localhost:3100',
      headers: { Authorization: `Bearer ${operatorKey}` },
    },
  };
};

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.PANEL_PORT ?? 8080),
    strictPort: true,
    proxy: command === 'serve' ? apiProxy() : undefined,
  },
  preview: { proxy: command === 'serve' ? apiProxy() : undefined },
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
}));
