// Builds the app's pages into www/ (what goes inside the Android app).
// The speech engine is native (android/app/src/main/cpp), not part of the pages.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const OUT = 'www';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync('web', OUT, { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', target: 'chrome100', outfile: OUT + '/app.js', minify: true });
console.log('Built www/');
