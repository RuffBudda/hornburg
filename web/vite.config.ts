import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const apiOrigin = 'http://localhost:8799';
const pdfResources = ['cmaps', 'iccs', 'standard_fonts', 'wasm'];

export default defineConfig({
  server: {
    proxy: {
      '/api': {
        target: apiOrigin,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (forwarded, request) => {
            const origin = request.headers.origin;
            const host = request.headers.host;
            // Wrangler sees its own host on forwarded requests. Keep other
            // origins untouched so the Worker's same-origin check still rejects them.
            if (host && (origin === 'http://' + host || origin === 'https://' + host)) {
              forwarded.setHeader('Origin', apiOrigin);
            }
          });
        },
      },
    },
  },
  plugins: [{
    name: 'hornburg-pdf-resources',
    apply: 'build',
    generateBundle() {
      for (const folder of pdfResources) {
        const directory = new URL('./node_modules/pdfjs-dist/' + folder + '/', import.meta.url);
        for (const filename of readdirSync(directory)) {
          this.emitFile({
            type: 'asset',
            fileName: 'pdfjs/' + folder + '/' + filename,
            source: readFileSync(new URL(filename, directory)),
          });
        }
      }
    },
  }],
});
