package com.eandc.voicenotes;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

/** Home screen widget: a big Record button (and a Type button) that open the app straight into it. */
public class RecordWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        for (int id : ids) {
            RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_record);
            v.setOnClickPendingIntent(R.id.widget_record, open(c, "record", 1));
            v.setOnClickPendingIntent(R.id.widget_type, open(c, "type", 2));
            m.updateAppWidget(id, v);
        }
    }

    private static PendingIntent open(Context c, String what, int code) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("com.eandc.voicenotes://" + what), c, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
