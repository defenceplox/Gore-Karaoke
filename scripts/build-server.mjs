/**
 * Bundles the Express server + all JS dependencies into a single file
 * for the Electron production build. Uses node:sqlite (built-in) so there
 * are no native addons to keep external / rebuild.
 */
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['server/src/index.js'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  outfile: 'dist-server/server-bundle.mjs',
  format: 'esm',
  banner: {
    js: [
      '// Gore Karaoke server bundle — built by esbuild',
      "import { createRequire as __gkCreateRequire } from 'node:module';",
      'const require = __gkCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  logLevel: 'info',
});

console.log('✅ Server bundled to dist-server/server-bundle.mjs');
