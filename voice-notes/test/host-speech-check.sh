#!/usr/bin/env bash
# Builds the speech engine for this computer and checks it writes out a spoken sentence.
# Needs: cmake, a C/C++ compiler, a JDK, espeak-ng, ffmpeg, and scripts/get-whisper.sh run first.
set -euo pipefail
cd "$(dirname "$0")/.."
B=${RUNNER_TEMP:-/tmp}/vn-host
mkdir -p "$B"
cmake -S whisper.cpp -B "$B/w" -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_EXAMPLES=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
  -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DCMAKE_BUILD_TYPE=Release > "$B/cmake.log"
cmake --build "$B/w" -j"$(nproc)" --target whisper > "$B/build.log"
JH=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")
LIBS=$(find "$B/w" -name 'libwhisper.a' -o -name 'libggml*.a' | sort -r | tr '\n' ' ')
g++ -shared -fPIC -O2 -o "$B/libvnwhisper.so" -x c android/app/src/main/cpp/vnwhisper.c -x none \
  -Iwhisper.cpp/include -Iwhisper.cpp/ggml/include -I"$JH/include" -I"$JH/include/linux" \
  -Wl,--start-group $LIBS -Wl,--end-group -lpthread -lm
javac -d "$B/classes" android/app/src/main/java/com/eandc/voicenotes/Whisper.java test/HostSpeech.java
espeak-ng -s 140 -w "$B/say.wav" "Call Mike back at three o'clock about the pickup in Brandon."
ffmpeg -loglevel error -y -i "$B/say.wav" -ar 16000 -ac 1 -f f32le "$B/say.f32"
java -Djava.library.path="$B" -cp "$B/classes" HostSpeech android/app/src/main/assets/models/ggml-base.en-q5_1.bin "$B/say.f32" mike brandon
