package com.eandc.voicenotes;

import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import org.json.JSONArray;
import org.json.JSONObject;

/** The app's link to the background note writer (TranscribeService) and closed-app reminders. */
@CapacitorPlugin(name = "Transcriber")
public class TranscriberPlugin extends Plugin {

    @Override
    public void load() {
        TranscribeService.listener = (res) -> {
            try { notifyListeners("transcribed", JSObject.fromJSONObject(res)); } catch (Exception ignored) {}
        };
    }

    @Override
    protected void handleOnDestroy() {
        TranscribeService.listener = null;
    }

    /** Hand a recording to the background writer. Safe to call twice for the same note. */
    @PluginMethod
    public void enqueue(PluginCall call) {
        String id = call.getString("id"), path = call.getString("path");
        if (id == null || path == null) { call.reject("id and path are needed"); return; }
        if (path.startsWith("file://")) path = Uri.parse(path).getPath();
        try {
            if (!Jobs.done(getContext(), id).exists() && !Jobs.pending(getContext(), id).exists()) {
                if (!new File(path).exists()) { call.reject("Recording file not found"); return; }
                JSONObject job = new JSONObject().put("id", id).put("path", path).put("created", call.getLong("created", System.currentTimeMillis()));
                Jobs.write(Jobs.pending(getContext(), id), job);
            }
            if (!Jobs.list(getContext(), "pending").isEmpty()) TranscribeService.start(getContext());
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    /** Start the writer again if anything is still waiting (for example after the phone restarted). */
    @PluginMethod
    public void resume(PluginCall call) {
        try {
            if (!Jobs.list(getContext(), "pending").isEmpty()) TranscribeService.start(getContext());
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    /** Finished notes not yet taken by the app. */
    @PluginMethod
    public void results(PluginCall call) {
        JSONArray arr = new JSONArray();
        for (File f : Jobs.list(getContext(), "done")) { try { arr.put(Jobs.read(f)); } catch (Exception e) { f.delete(); } }
        JSObject out = new JSObject();
        try { out.put("results", new JSArray(arr.toString())); } catch (Exception e) { out.put("results", new JSArray()); }
        out.put("pending", Jobs.list(getContext(), "pending").size());
        call.resolve(out);
    }

    /** The app saved these notes: forget the finished files. */
    @PluginMethod
    public void ack(PluginCall call) {
        try {
            JSONArray ids = call.getArray("ids");
            for (int i = 0; i < ids.length(); i++) Jobs.done(getContext(), ids.getString(i)).delete();
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    @PluginMethod
    public void cancelAlarm(PluginCall call) {
        String id = call.getString("id");
        if (id != null) Reminders.cancel(getContext(), id);
        call.resolve();
    }

    /** The note was deleted (mute) or put back (unmute): deleted notes never ring a closed-app reminder. */
    @PluginMethod
    public void mute(PluginCall call) {
        String id = call.getString("id");
        if (id != null) Reminders.mute(getContext(), id, call.getBoolean("on", true));
        call.resolve();
    }

    /** The reminder channel and sound the app uses now, for closed-app reminders. */
    @PluginMethod
    public void setConfig(PluginCall call) {
        Reminders.prefs(getContext()).edit()
            .putString("channelId", call.getString("channelId", "rem_default_v"))
            .putString("sound", call.getString("sound", ""))
            .putBoolean("vibrate", call.getBoolean("vibrate", true))
            .apply();
        call.resolve();
    }

    /** Buttons pressed on closed-app reminders since the app last looked. */
    @PluginMethod
    public void takeActions(PluginCall call) {
        JSObject out = new JSObject();
        try { out.put("actions", new JSArray(Reminders.takeActions(getContext()).toString())); } catch (Exception e) { out.put("actions", new JSArray()); }
        call.resolve(out);
    }

    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = getContext().getSystemService(PowerManager.class);
        JSObject out = new JSObject();
        out.put("unrestricted", pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(out);
    }

    /** Ask Android not to pause this app to save battery. */
    @PluginMethod
    public void allowBackground(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }
}
