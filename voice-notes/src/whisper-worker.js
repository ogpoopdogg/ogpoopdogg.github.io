// Turns speech into text ON THE PHONE with the free Whisper model (OpenAI's open model, run by
// Transformers.js). The model files are inside the app, so the audio never leaves the phone and
// nothing is sent to any company or server.
import { pipeline, env } from '@huggingface/transformers';

const MODEL = 'whisper-base.en';
const base = new URL('./', self.location.href).href;

env.allowRemoteModels = false; // never download anything
env.allowLocalModels = true;
// Must be a path, not a full URL: Transformers.js 4.3 only checks local files for paths.
env.localModelPath = new URL('models/', base).pathname;
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: base + 'ort/ort-wasm-simd-threaded.asyncify.mjs',
  wasm: base + 'ort/ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.numThreads = 1; // threads need a cross-origin-isolated page, which the app isn't

let asr;
function load() {
  if (!asr) {
    asr = pipeline('automatic-speech-recognition', MODEL, {
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      device: 'wasm',
    }).catch((e) => { asr = null; throw e; });
  }
  return asr;
}

self.onmessage = async ({ data }) => {
  const { id, audio } = data;
  try {
    if (id === 'warmup') { await load(); self.postMessage({ id, text: '' }); return; }
    const t0 = Date.now();
    const run = await load();
    const out = await run(audio, { chunk_length_s: 30, stride_length_s: 5 });
    const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).replace(/\s+/g, ' ').trim();
    self.postMessage({ id, text, ms: Date.now() - t0 });
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) });
  }
};
