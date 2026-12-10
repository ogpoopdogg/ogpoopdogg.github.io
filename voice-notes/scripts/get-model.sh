#!/usr/bin/env bash
# Downloads the free Whisper "base.en" speech model (about 77 MB) into models/, to be packed inside the app.
# From https://huggingface.co/onnx-community/whisper-base.en (MIT licence, like OpenAI's Whisper).
set -euo pipefail
M=models/whisper-base.en
BASE=https://huggingface.co/onnx-community/whisper-base.en/resolve/main
mkdir -p "$M/onnx"
for f in config.json generation_config.json preprocessor_config.json tokenizer.json tokenizer_config.json \
         onnx/encoder_model_quantized.onnx onnx/decoder_model_merged_quantized.onnx; do
  [ -s "$M/$f" ] || curl -fsSL --retry 4 -o "$M/$f" "$BASE/$f"
done
du -sh "$M"
