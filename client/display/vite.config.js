import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const certsDir  = path.resolve(__dirname, '../../certs');
// Server certGen writes server.pem/server-key.pem; keep localhost.pem as a
// backwards-compatible fallback for existing checkouts.
const certFile  = fs.existsSync(path.join(certsDir, 'server.pem'))
  ? path.join(certsDir, 'server.pem')
  : path.join(certsDir, 'localhost.pem');
const keyFile   = fs.existsSync(path.join(certsDir, 'server-key.pem'))
  ? path.join(certsDir, 'server-key.pem')
  : path.join(certsDir, 'localhost-key.pem');
const hasCerts  = fs.existsSync(certFile) && fs.existsSync(keyFile);
const httpsOpts = hasCerts ? { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) } : undefined;
const httpsTarget = `https://localhost:${process.env.HTTPS_PORT || 3443}`;

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'autoUpdate',
      injectManifest: {
        globPatterns: ['**/*.{js,css,html}'],
      },
      manifest: false, // No mobile manifest needed for display
    }),
  ],
  base: '/display/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: 3001,
    https: httpsOpts,
    proxy: {
      '/api':    { target: httpsTarget, secure: false, changeOrigin: true },
      '/peerjs': { target: httpsTarget, secure: false, changeOrigin: true },
      '/songs':  { target: httpsTarget, secure: false, changeOrigin: true },
      '/socket.io': {
        target:       httpsTarget,
        ws:           true,
        secure:       false,
        changeOrigin: true,
      },
    },
  },
});
