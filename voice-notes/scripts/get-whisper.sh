#!/usr/bin/env bash
# Gets the free speech-to-text engine and model that are built into the app:
#  - whisper.cpp v1.8.2 source (MIT licence) -> voice-notes/whisper.cpp
#  - the Whisper "base.en" model, 5-bit (about 57 MB) -> android/app/src/main/assets/models/
#    from https://huggingface.co/ggerganov/whisper.cpp (MIT licence, like OpenAI's Whisper)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f whisper.cpp/CMakeLists.txt ] || git clone -q --depth 1 --branch v1.8.2 https://github.com/ggml-org/whisper.cpp whisper.cpp
M=android/app/src/main/assets/models
mkdir -p "$M"
[ -s "$M/ggml-base.en-q5_1.bin" ] || curl -fsSL --retry 4 -o "$M/ggml-base.en-q5_1.bin" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin
ls -la "$M"
