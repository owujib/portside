import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { loadBranding, hexToRgb } from '../scripts/branding.js';

const target = `http://127.0.0.1:${process.env.PORT || 4000}`;
const brand = loadBranding();

/** Applies branding.json to index.html (title, favicon, accent colour) and writes the web app manifest. */
function branding() {
  const manifest = JSON.stringify(
    {
      name: brand.productName,
      short_name: brand.productName,
      description: brand.description,
      start_url: '/',
      display: 'standalone',
      background_color: '#212121',
      theme_color: '#1c1c1c',
      icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }],
    },
    null,
    2
  );
  const [r, g, b] = hexToRgb(brand.accentColor);
  // !important: beats the theme blocks in styles.css whatever order the stylesheets load in
  const css = `:root{--base-color-brand:${brand.accentColor}!important;--highlight-color-brand:${brand.accentHoverColor}!important;--accent-soft:rgba(${r},${g},${b},0.12)!important}:root[data-theme='light']{--accent-soft:rgba(${r},${g},${b},0.1)!important}`;
  return {
    name: 'dispatch-branding',
    transformIndexHtml: (html) =>
      html
        .replace('<title>Dispatch</title>', `<title>${brand.productName.replace(/</g, '&lt;')}</title>`)
        .replace("fill='%23ff6c37'", `fill='%23${brand.accentColor.slice(1)}'`)
        .replace('</head>', `<style id="brand">${css}</style></head>`),
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifest });
    },
    configureServer(server) {
      server.middlewares.use('/manifest.webmanifest', (req, res) => (res.setHeader('content-type', 'application/manifest+json'), res.end(manifest)));
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  plugins: [react(), branding()],
  define: { __BRAND__: JSON.stringify({ productName: brand.productName, accentColor: brand.accentColor, accentHoverColor: brand.accentHoverColor }) },
  resolve: { alias: { '@shared': path.resolve(import.meta.dirname, '../shared') } },
  server: {
    port: 5173,
    fs: { allow: [path.resolve(import.meta.dirname, '..')] },
    proxy: {
      '/api': { target, ws: true },
      '/mock': { target },
      '/oauth': { target },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
});
