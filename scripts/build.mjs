// Bundles main (ESM), preload (CommonJS, required by Electron's sandbox) and the renderer.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist/renderer', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'info' };
await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.mjs', platform: 'node', format: 'esm', target: 'node22',
    external: ['electron', 'node-pty', '@anthropic-ai/claude-agent-sdk', 'zod'] }),
  build({ ...common, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/main.ts'], outfile: 'dist/renderer/main.js', platform: 'browser', format: 'iife', target: 'chrome140' }),
]);
copyFileSync('src/renderer/index.html', 'dist/renderer/index.html');
if (watch) console.log('Built. Re-run on change.');
