package com.eandc.voicenotes;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;

/** Turns a recording (webm/ogg opus or m4a) into 16 kHz mono samples for the speech engine, with Android's own decoder. */
final class AudioDecoder {
    private AudioDecoder() {}

    static float[] decode16k(String path) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        MediaCodec codec = null;
        try {
            ex.setDataSource(path);
            int track = -1;
            MediaFormat fmt = null;
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) { track = i; fmt = f; break; }
            }
            if (track < 0) throw new Exception("No sound found in the recording");
            ex.selectTrack(track);
            codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
            codec.configure(fmt, null, null, 0);
            codec.start();

            int rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
            int channels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
            ByteArrayOutputStream pcm = new ByteArrayOutputStream();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inDone = false, outDone = false;
            while (!outDone) {
                if (!inDone) {
                    int ii = codec.dequeueInputBuffer(10000);
                    if (ii >= 0) {
                        ByteBuffer buf = codec.getInputBuffer(ii);
                        int n = ex.readSampleData(buf, 0);
                        if (n < 0) { codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                        else { codec.queueInputBuffer(ii, 0, n, ex.getSampleTime(), 0); ex.advance(); }
                    }
                }
                int oi = codec.dequeueOutputBuffer(info, 10000);
                if (oi >= 0) {
                    ByteBuffer out = codec.getOutputBuffer(oi);
                    if (out != null && info.size > 0) {
                        byte[] b = new byte[info.size];
                        out.position(info.offset); out.get(b);
                        pcm.write(b);
                    }
                    codec.releaseOutputBuffer(oi, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
                } else if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                }
            }
            ShortBuffer sb = ByteBuffer.wrap(pcm.toByteArray()).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer();
            int frames = sb.remaining() / Math.max(1, channels);
            float[] mono = new float[frames];
            for (int i = 0; i < frames; i++) {
                float s = 0;
                for (int c = 0; c < channels; c++) s += sb.get(i * channels + c);
                mono[i] = s / channels / 32768f;
            }
            return resample(mono, rate, 16000);
        } finally {
            if (codec != null) { try { codec.stop(); } catch (Exception ignored) {} codec.release(); }
            ex.release();
        }
    }

    /** Averages each output sample over its input window (a simple low-pass), good enough for speech. */
    static float[] resample(float[] in, int from, int to) {
        if (from == to) return in;
        int n = (int) ((long) in.length * to / from);
        float[] out = new float[n];
        double step = (double) from / to;
        for (int i = 0; i < n; i++) {
            int a = (int) (i * step), b = Math.min(in.length, Math.max(a + 1, (int) ((i + 1) * step)));
            float s = 0;
            for (int j = a; j < b; j++) s += in[j];
            out[i] = s / (b - a);
        }
        return out;
    }
}
