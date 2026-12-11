package com.eandc.voicenotes;

import android.content.Context;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.JSONObject;

/**
 * Notes waiting to be written out (vn/pending) and finished ones (vn/done), kept as small files in the
 * app's private storage, so nothing is lost if the phone or app stops halfway.
 */
final class Jobs {
    private Jobs() {}

    static File dir(Context c, String name) {
        File d = new File(c.getFilesDir(), "vn/" + name);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static String safe(String id) { return id.replaceAll("[^A-Za-z0-9_-]", ""); }

    static void write(File f, JSONObject o) throws Exception {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) { out.write(o.toString().getBytes(StandardCharsets.UTF_8)); out.getFD().sync(); }
        if (!tmp.renameTo(f)) throw new Exception("Could not save " + f.getName());
    }

    static JSONObject read(File f) throws Exception {
        byte[] b = new byte[(int) f.length()];
        try (FileInputStream in = new FileInputStream(f)) { int off = 0, n; while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n; }
        return new JSONObject(new String(b, StandardCharsets.UTF_8));
    }

    static List<File> list(Context c, String name) {
        File[] fs = dir(c, name).listFiles((d, n) -> n.endsWith(".json"));
        List<File> out = new ArrayList<>(fs == null ? new ArrayList<File>() : Arrays.asList(fs));
        out.sort((a, b) -> a.getName().compareTo(b.getName()));
        return out;
    }

    static File pending(Context c, String id) { return new File(dir(c, "pending"), safe(id) + ".json"); }
    static File done(Context c, String id) { return new File(dir(c, "done"), safe(id) + ".json"); }
}
