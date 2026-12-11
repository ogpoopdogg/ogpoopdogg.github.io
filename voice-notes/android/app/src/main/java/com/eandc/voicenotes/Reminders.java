package com.eandc.voicenotes;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.util.Iterator;
import org.json.JSONObject;

/**
 * Reminders set while the app is closed (from a time found in a voice note). When the app opens it
 * takes them over with its own reminders (which have the Done / In 10 min buttons) and cancels these.
 */
public final class Reminders {
    static final String PREFS = "voicenotes";
    private Reminders() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** Notification id for a note's closed-app reminder (kept apart from the app's own ids). */
    static int notifId(String id) { return 1500000000 + (id.hashCode() & 0x0FFFFFFF) % 400000000; }

    private static PendingIntent intent(Context c, String id, String text) {
        Intent i = new Intent(c, Fire.class).setAction("vn.remind." + Jobs.safe(id)).putExtra("id", id).putExtra("text", text);
        return PendingIntent.getBroadcast(c, notifId(id), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static synchronized void schedule(Context c, String id, long at, String text) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        PendingIntent pi = intent(c, id, text);
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        try {
            JSONObject all = new JSONObject(prefs(c).getString("alarms", "{}"));
            all.put(id, new JSONObject().put("at", at).put("text", text));
            prefs(c).edit().putString("alarms", all.toString()).apply();
        } catch (Exception ignored) {}
    }

    static synchronized void cancel(Context c, String id) {
        c.getSystemService(AlarmManager.class).cancel(intent(c, id, ""));
        c.getSystemService(NotificationManager.class).cancel(notifId(id));
        forget(c, id);
    }

    private static synchronized void forget(Context c, String id) {
        try {
            JSONObject all = new JSONObject(prefs(c).getString("alarms", "{}"));
            all.remove(id);
            prefs(c).edit().putString("alarms", all.toString()).apply();
        } catch (Exception ignored) {}
    }

    /** After a restart of the phone, Android forgets alarms: set them again. */
    static synchronized void restore(Context c) {
        try {
            JSONObject all = new JSONObject(prefs(c).getString("alarms", "{}"));
            for (Iterator<String> it = all.keys(); it.hasNext(); ) {
                String id = it.next();
                JSONObject a = all.getJSONObject(id);
                long at = a.getLong("at");
                if (at > System.currentTimeMillis()) schedule(c, id, at, a.optString("text"));
                else show(c, id, a.optString("text")); // it was due while the phone was off
            }
        } catch (Exception ignored) {}
    }

    static void show(Context c, String id, String text) {
        SharedPreferences p = prefs(c);
        String channel = p.getString("channelId", "rem_default_v");
        String sound = p.getString("sound", "");
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        Uri soundUri = sound.isEmpty() ? null : Uri.parse("android.resource://" + c.getPackageName() + "/raw/" + sound.replaceAll("\\..*$", ""));
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(channel) == null) {
            NotificationChannel ch = new NotificationChannel(channel, "Reminders", NotificationManager.IMPORTANCE_HIGH);
            if (soundUri != null) ch.setSound(soundUri, new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION).build());
            ch.enableVibration(p.getBoolean("vibrate", true));
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("noteId", id);
        PendingIntent pi = PendingIntent.getActivity(c, notifId(id), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String body = text == null || text.isEmpty() ? "Voice note" : text;
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channel)
            .setSmallIcon(R.drawable.ic_stat_note).setContentTitle("Reminder").setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body)).setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(Notification.CATEGORY_REMINDER).setContentIntent(pi);
        if (soundUri != null) b.setSound(soundUri);
        nm.notify(notifId(id), b.build());
        forget(c, id);
    }

    /** Rings the reminder. */
    public static class Fire extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) { show(c, i.getStringExtra("id"), i.getStringExtra("text")); }
    }

    /** Puts reminders back after the phone restarts. */
    public static class Boot extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) { restore(c); }
    }
}
