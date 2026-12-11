// Small bridge between the app (Java) and whisper.cpp. Everything runs on the phone.
#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include "whisper.h"

#ifdef __ANDROID__
#include <android/asset_manager.h>
#include <android/asset_manager_jni.h>
#include <android/log.h>
#define LOG(...) __android_log_print(ANDROID_LOG_INFO, "VoiceNotes", __VA_ARGS__)

static size_t asset_read(void *ctx, void *out, size_t n) { return (size_t) AAsset_read((AAsset *) ctx, out, n); }
static bool asset_eof(void *ctx) { return AAsset_getRemainingLength64((AAsset *) ctx) <= 0; }
static void asset_close(void *ctx) { AAsset_close((AAsset *) ctx); }

// Loads the model straight from the app's assets (no copy needed).
JNIEXPORT jlong JNICALL
Java_com_eandc_voicenotes_Whisper_initFromAsset(JNIEnv *env, jclass cls, jobject asset_manager, jstring path) {
    (void) cls;
    const char *p = (*env)->GetStringUTFChars(env, path, NULL);
    AAssetManager *am = AAssetManager_fromJava(env, asset_manager);
    AAsset *asset = AAssetManager_open(am, p, AASSET_MODE_STREAMING);
    (*env)->ReleaseStringUTFChars(env, path, p);
    if (!asset) { LOG("model asset not found"); return 0; }
    struct whisper_model_loader loader = { .context = asset, .read = asset_read, .eof = asset_eof, .close = asset_close };
    struct whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = false;
    return (jlong) (intptr_t) whisper_init_with_params(&loader, cp);
}
#else
#define LOG(...)
#endif

// Loads the model from a file path (used by tests on a computer).
JNIEXPORT jlong JNICALL
Java_com_eandc_voicenotes_Whisper_initFromFile(JNIEnv *env, jclass cls, jstring path) {
    (void) cls;
    const char *p = (*env)->GetStringUTFChars(env, path, NULL);
    struct whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = false;
    struct whisper_context *ctx = whisper_init_from_file_with_params(p, cp);
    (*env)->ReleaseStringUTFChars(env, path, p);
    return (jlong) (intptr_t) ctx;
}

// Turns 16 kHz mono audio into text. Returns null if it failed.
JNIEXPORT jstring JNICALL
Java_com_eandc_voicenotes_Whisper_transcribe(JNIEnv *env, jclass cls, jlong handle, jfloatArray samples, jint threads) {
    (void) cls;
    struct whisper_context *ctx = (struct whisper_context *) (intptr_t) handle;
    if (!ctx) return NULL;
    jsize n = (*env)->GetArrayLength(env, samples);
    jfloat *pcm = (*env)->GetFloatArrayElements(env, samples, NULL);

    struct whisper_full_params wp = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    wp.n_threads = threads > 0 ? threads : 2;
    wp.language = "en";
    wp.translate = false;
    wp.no_context = true;
    wp.single_segment = false;
    wp.print_progress = false;
    wp.print_realtime = false;
    wp.print_special = false;
    wp.print_timestamps = false;
    wp.suppress_blank = true;
    wp.suppress_nst = true; // no "[MUSIC]" style tags

    int rc = whisper_full(ctx, wp, pcm, n);
    (*env)->ReleaseFloatArrayElements(env, samples, pcm, JNI_ABORT);
    if (rc != 0) { LOG("whisper_full failed: %d", rc); return NULL; }

    size_t cap = 256, len = 0;
    char *out = malloc(cap);
    if (!out) return NULL;
    out[0] = 0;
    int segs = whisper_full_n_segments(ctx);
    for (int i = 0; i < segs; i++) {
        const char *t = whisper_full_get_segment_text(ctx, i);
        size_t tl = strlen(t);
        if (len + tl + 1 > cap) {
            while (len + tl + 1 > cap) cap *= 2;
            char *grown = realloc(out, cap);
            if (!grown) { free(out); return NULL; }
            out = grown;
        }
        memcpy(out + len, t, tl + 1);
        len += tl;
    }
    jstring s = (*env)->NewStringUTF(env, out);
    free(out);
    return s;
}

JNIEXPORT void JNICALL
Java_com_eandc_voicenotes_Whisper_free(JNIEnv *env, jclass cls, jlong handle) {
    (void) env; (void) cls;
    if (handle) whisper_free((struct whisper_context *) (intptr_t) handle);
}
