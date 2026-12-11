// Builds the app's pages into www/ (what goes inside the Android app).
// The speech engine is native (android/app/src/main/cpp), not part of the pages.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const OUT = 'www';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync('web', OUT, { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', target: 'chrome100', outfile: OUT + '/app.js', minify: true });
// The build number of these pages, so the app can tell when a newer self-update is out (see "SELF-UPDATE"
// in src/app.js). The GitHub build sets WEB_BUILD to its run number; 0 for a local build.
const webBuild = Number(process.env.WEB_BUILD) || 0;
const html = readFileSync(OUT + '/index.html', 'utf8');
if (!html.includes('<script src="app.js"')) throw new Error('index.html has no app.js script tag');
writeFileSync(OUT + '/index.html', html.replace('<script src="app.js"', `<script>window.VN_WEB_BUILD = ${webBuild};</script><script src="app.js"`));
console.log('Built www/ (web build ' + webBuild + ')');
