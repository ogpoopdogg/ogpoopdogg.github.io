// Builds the app's pages into www/ (what goes inside the Android app).
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

const OUT = 'www';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT + '/ort', { recursive: true });
cpSync('web', OUT, { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', target: 'chrome100', outfile: OUT + '/app.js', minify: true });
await build({ entryPoints: ['src/whisper-worker.js'], bundle: true, format: 'esm', target: 'chrome100', outfile: OUT + '/whisper-worker.js', minify: true, conditions: ['browser'], platform: 'browser' });
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) cpSync('node_modules/onnxruntime-web/dist/' + f, `${OUT}/ort/${f}`);
if (existsSync('models/whisper-base.en/config.json')) cpSync('models', OUT + '/models', { recursive: true });
else console.warn('WARNING: models/whisper-base.en is missing (run scripts/get-model.sh). The app will not be able to write out words.');
console.log('Built www/');
