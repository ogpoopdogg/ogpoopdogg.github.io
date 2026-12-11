// Checks the closed-app reminder rules (android/.../TimeFinder.java) against the same cases as src/when.js.
// Run: javac -d /tmp/tf android/app/src/main/java/com/eandc/voicenotes/TimeFinder.java test/TimeFinderCheck.java && java -cp /tmp/tf TimeFinderCheck
import com.eandc.voicenotes.TimeFinder;
import java.text.SimpleDateFormat;
import java.util.*;

public class TimeFinderCheck {
    static int fails = 0;
    static final TimeZone TZ = TimeZone.getTimeZone("America/Winnipeg");
    static long at(int mo, int d, int h, int mi) { Calendar c = Calendar.getInstance(TZ); c.clear(); c.set(2026, mo - 1, d, h, mi); return c.getTimeInMillis(); }
    static void check(String text, long now, String want) {
        TimeFinder.Found f = TimeFinder.find(text, now, TZ);
        SimpleDateFormat fmt = new SimpleDateFormat("M/d HH:mm"); fmt.setTimeZone(TZ);
        String got = f == null ? null : fmt.format(new Date(f.at));
        boolean ok = Objects.equals(got, want);
        if (!ok) fails++;
        System.out.println((ok ? "ok   " : "FAIL ") + text + " -> " + got + (ok ? "" : " (want " + want + ")"));
    }
    public static void main(String[] a) {
        long now = at(12, 10, 10, 30); // Thursday 10:30 AM
        check("Call Mike back at 3", now, "12/10 15:00");
        check("call mike back at 3 pm about the pickup", now, "12/10 15:00");
        check("Call Mike back at 3 p.m.", now, "12/10 15:00");
        check("Call Mike at 3 o'clock about the pickup in Brandon.", now, "12/10 15:00");
        check("remind me in 20 minutes to check on truck 4", now, "12/10 10:50");
        check("in an hour phone the warehouse", now, "12/10 11:30");
        check("in half an hour call Dave", now, "12/10 11:00");
        check("tomorrow morning send the invoice", now, "12/11 08:00");
        check("tomorrow call Dave", now, "12/11 08:00");
        check("Friday at 2 confirm the delivery", now, "12/11 14:00");
        check("at 9 check the Brandon run", now, "12/11 09:00");
        check("at 11 check the Brandon run", now, "12/10 11:00");
        check("at 3:45 call dispatch", now, "12/10 15:45");
        check("this afternoon follow up with Sarah", now, "12/10 13:00");
        check("tonight text the drivers", now, "12/10 19:00");
        check("at noon order lunch", now, "12/10 12:00");
        check("next Monday at 8:30 am safety meeting", now, "12/14 08:30");
        check("call at 3 tomorrow", now, "12/11 15:00");
        check("pickup at 123 Main Street", now, null);
        // Dec 11 bug: "8.32 p.m." (dot, as Whisper writes it) was read as 8 AM the next morning.
        check("Remind me of both the siding at 8.32 p.m. away", at(12, 10, 21, 5), "12/11 20:32");
        check("Remind me of both the siding at 8.32 p.m. away", now, "12/10 20:32");
        check("call the shop at 4.15", now, "12/10 16:15");
        check("he paid 8.50 dollars for gas", now, null);
        check("call 204 555 1234 about the skids", now, null);
        check("load 12 boxes onto truck 5", now, null);
        check("just a note, nothing timed", now, null);
        check("at 9 check trucks", at(12, 10, 21, 30), "12/11 09:00");
        check("call at 3", at(12, 10, 16, 0), "12/11 15:00");
        check("in 5 mins call back", now, "12/10 10:35");
        check("at 4:30 pm", now, "12/10 16:30");
        check("charge him $50 for the rush", now, null);
        System.out.println(fails == 0 ? "All time checks passed." : fails + " time checks FAILED.");
        System.exit(fails == 0 ? 0 : 1);
    }
}
