package com.eandc.voicenotes;

/** The speech-to-text engine (whisper.cpp, built into the app as libvnwhisper.so). Runs on the phone only. */
public final class Whisper {
    static { System.loadLibrary("vnwhisper"); }
    private Whisper() {}

    /** @param assetManager an android.content.res.AssetManager (Object, so this class also builds on a computer for tests) */
    public static native long initFromAsset(Object assetManager, String path);
    public static native long initFromFile(String path);
    /** 16 kHz mono samples in, text out (null if it failed). */
    public static native String transcribe(long ctx, float[] samples, int threads);
    public static native void free(long ctx);
}
