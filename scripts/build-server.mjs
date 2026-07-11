/**
 * Bundles the Express server + all JS dependencies into a single file
 * for the Electron production build. Only native modules (better-sqlite3)
 * remain external — they're handled by electron-rebuild.
 */
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['server/src/index.js'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  outfile: 'dist-server/server-bundle.mjs',
  external: ['better-sqlite3'],
  format: 'esm',
  banner: {
    js: '// Gore Karaoke server bundle — built by esbuild\n',
  },
  logLevel: 'info',
});

console.log('✅ Server bundled to dist-server/server-bundle.mjs');
