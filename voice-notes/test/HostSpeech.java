// Speech check on the build computer: the same engine bridge as the phone (vnwhisper.c + Whisper.java)
// and the same model file, on a recording. Usage: java -Djava.library.path=DIR HostSpeech model.bin audio.f32 [words...]
import com.eandc.voicenotes.Whisper;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Paths;

public class HostSpeech {
    public static void main(String[] a) throws Exception {
        byte[] raw = Files.readAllBytes(Paths.get(a[1]));
        float[] pcm = new float[raw.length / 4];
        ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(pcm);
        long t0 = System.currentTimeMillis();
        long ctx = Whisper.initFromFile(a[0]);
        if (ctx == 0) { System.err.println("FAILED: model did not load"); System.exit(1); }
        long t1 = System.currentTimeMillis();
        String text = Whisper.transcribe(ctx, pcm, 2);
        long t2 = System.currentTimeMillis();
        Whisper.free(ctx);
        System.out.printf("Heard (%.1f s of audio; model load %.1f s, writing out %.1f s, 2 threads): \"%s\"%n", pcm.length / 16000.0, (t1 - t0) / 1000.0, (t2 - t1) / 1000.0, text == null ? null : text.trim());
        if (text == null || text.isBlank()) { System.err.println("FAILED: no words"); System.exit(1); }
        String low = text.toLowerCase();
        for (int i = 2; i < a.length; i++) if (!low.contains(a[i].toLowerCase())) { System.err.println("FAILED: missing word " + a[i]); System.exit(1); }
        System.out.println("Speech check passed.");
    }
}
