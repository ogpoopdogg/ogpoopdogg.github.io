package com.eandc.voicenotes;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Writes out voice notes in the background. It is a "foreground service": Android keeps it running
 * after the app is closed or swiped away, and shows a small notice while it works.
 */
public class TranscribeService extends Service {
    static final String TAG = "VoiceNotes";
    static final String CHANNEL = "vn_working";
    static final int NOTICE_ID = 1900000001;
    static final String MODEL = "models/ggml-base.en-q5_1.bin";

    interface Listener { void onDone(JSONObject result); }
    static volatile Listener listener;

    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private volatile boolean busy = false;

    static void start(Context c) {
        ContextCompat.startForegroundService(c, new Intent(c, TranscribeService.class));
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        showNotice("Writing out your note…");
        synchronized (this) {
            if (!busy) { busy = true; exec.execute(this::work); }
        }
        return START_NOT_STICKY; // if Android ever stops it, the app picks up the rest when it opens
    }

    private void showNotice(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Writing out notes", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shows while a voice note is being written out");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_note).setContentTitle("Voice Notes").setContentText(text)
            .setOngoing(true).setSilent(true).setContentIntent(pi).setPriority(NotificationCompat.PRIORITY_LOW).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTICE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(NOTICE_ID, n);
    }

    private void work() {
        PowerManager.WakeLock wl = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "VoiceNotes:transcribe");
        long ctx = 0;
        try {
            while (true) {
                List<File> jobs = Jobs.list(this, "pending");
                if (jobs.isEmpty()) break;
                File jf = jobs.get(0);
                JSONObject job;
                try { job = Jobs.read(jf); } catch (Exception e) { jf.delete(); continue; }
                String id = job.optString("id");
                if (jobs.size() > 1) showNotice("Writing out your notes… (" + jobs.size() + " left)");
                wl.acquire(15 * 60 * 1000L);
                JSONObject res = new JSONObject();
                res.put("id", id);
                long t0 = System.currentTimeMillis();
                try {
                    if (ctx == 0) ctx = Whisper.initFromAsset(getAssets(), MODEL);
                    if (ctx == 0) throw new Exception("The speech model could not be loaded");
                    float[] pcm = AudioDecoder.decode16k(job.getString("path"));
                    int threads = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
                    String text = Whisper.transcribe(ctx, pcm, threads);
                    if (text == null) throw new Exception("The speech engine stopped");
                    text = text.replaceAll("\\s+", " ").trim();
                    res.put("text", text);
                    res.put("seconds", pcm.length / 16000.0);
                    TimeFinder.Found f = TimeFinder.find(text, job.optLong("created", System.currentTimeMillis()));
                    if (f != null && f.at > System.currentTimeMillis()) {
                        res.put("remindAt", f.at);
                        res.put("whenWords", f.words);
                        Reminders.schedule(this, id, f.at, text);
                    }
                } catch (Exception e) {
                    Log.e(TAG, "transcribe failed", e);
                    res.put("error", String.valueOf(e.getMessage()));
                } finally {
                    if (wl.isHeld()) wl.release();
                }
                res.put("ms", System.currentTimeMillis() - t0);
                Jobs.write(Jobs.done(this, id), res);
                jf.delete();
                Listener l = listener;
                if (l != null) { try { l.onDone(res); } catch (Exception ignored) {} }
            }
        } catch (Exception e) {
            Log.e(TAG, "background work stopped", e);
        } finally {
            if (ctx != 0) Whisper.free(ctx);
            if (wl.isHeld()) wl.release();
            synchronized (this) { busy = false; }
            if (!Jobs.list(this, "pending").isEmpty()) { synchronized (this) { busy = true; } exec.execute(this::work); }
            else { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); }
        }
    }

    // Android 15+: called if this ever runs too long in a day; stop cleanly (the app finishes the rest when opened).
    @Override public void onTimeout(int startId, int fgsType) { stopSelf(); }

    @Override public void onDestroy() { exec.shutdown(); super.onDestroy(); }
}
