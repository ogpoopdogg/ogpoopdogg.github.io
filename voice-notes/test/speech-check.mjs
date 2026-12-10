// Checks, in a real Chromium browser (the same engine as the Android app's WebView), that the speech
// model packed in www/ writes out words from a recording. Used by the GitHub build.
// Usage: node test/speech-check.mjs <file.wav> [words that must appear...]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const [wav, ...want] = process.argv.slice(2);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream' };
const server = createServer(async (req, res) => {
  const path = join('www', normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\.])+/, '') || 'index.html');
  try { const body = await readFile(path.endsWith('/') || path === 'www' ? join(path, 'index.html') : path); res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => m.type() === 'error' && console.log('browser:', m.text()));
await page.goto(`http://localhost:${port}/index.html`);
await page.waitForFunction(() => window.__vn);
const audio = (await readFile(wav)).toString('base64');
const out = await page.evaluate(async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const samples = await window.__vn.toSamples(new Blob([bytes], { type: 'audio/wav' }));
  const seconds = samples.length / 16000; // read before ask(): sending the samples to the worker empties this array
  const t0 = performance.now();
  const r = await window.__vn.ask('check', samples);
  return { text: r.text, seconds, ms: Math.round(performance.now() - t0) };
}, audio);
await browser.close(); server.close();
console.log(`Heard (${out.seconds.toFixed(1)} s of audio, took ${(out.ms / 1000).toFixed(1)} s incl. loading the model, 1 thread): "${out.text}"`);
const missing = want.filter((w) => !out.text.toLowerCase().includes(w.toLowerCase()));
if (!out.text.trim() || missing.length) { console.error('FAILED. Missing words: ' + (missing.join(', ') || '(no words at all)')); process.exit(1); }
console.log('Speech check passed.');
