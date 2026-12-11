package com.eandc.voicenotes;

import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds a reminder time in a note while the app is closed. A simpler copy of the app's own rules
 * (src/when.js): when the app opens again, the app re-reads the note with its full rules.
 * Rules: "8:32" and "8.32" are both a time; "at 3" with no am/pm = PM for 1 to 7; a day with no time = 8 AM; morning 8, noon 12,
 * afternoon 1 PM, evening 6 PM, tonight 7 PM; a time already gone today = tomorrow;
 * numbers that are addresses, amounts or counts are not times.
 */
public final class TimeFinder {
    public static final class Found {
        public final long at; public final String words;
        Found(long at, String words) { this.at = at; this.words = words; }
    }

    private static final String NUMW = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
    private static final String DAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
    private static final String DAY = "(today|tonight|tomorrow|(?:next\\s+|this\\s+)?(?:" + DAYS + "))";
    private static final String PART = "(morning|afternoon|evening|night)";
    private static final String UNITS = "st|street|ave|avenue|rd|road|dr|drive|blvd|cres|bay|unit|kg|lbs?|km|boxes|pieces|skids|pallets|dollars|bucks|trucks?|cars?|people|guys|drivers|stops|orders|packages|parcels";

    private static final Pattern REL = Pattern.compile(
        "\\bin\\s+(half an hour|an hour and a half|(a|an|one|a couple of|a couple|a few|\\d+(?:\\.\\d+)?|" + NUMW + ")\\s+(minutes?|mins?|hours?|hrs?))\\b");
    private static final Pattern CLOCK = Pattern.compile(
        "\\b(?:" + DAY + "\\s+)?(?:(?:in\\s+the\\s+|this\\s+)?" + PART + "\\s+)?(at|by|around)?\\s*(\\d{1,2}|" + NUMW + ")(?:[:.](\\d{2}))?(?:\\s*(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?|o'?\\s?clock))?(?:\\s+(?:in\\s+the\\s+)?" + PART + ")?(?:\\s+" + DAY + ")?(?![\\d:])");
    private static final Pattern DAYONLY = Pattern.compile(
        "\\b(?:" + DAY + "(?:\\s+(?:in\\s+the\\s+)?" + PART + ")?|this\\s+" + PART + "|(?:at\\s+)?(noon|midday|lunch))\\b");

    private TimeFinder() {}

    private static int num(String s) {
        String[] w = NUMW.split("\\|");
        for (int i = 0; i < w.length; i++) if (w[i].equals(s)) return i + 1;
        return Integer.parseInt(s);
    }

    private static int partHour(String part) {
        if (part == null) return -1;
        switch (part) {
            case "morning": return 8;
            case "afternoon": return 13;
            case "evening": return 18;
            case "night": return 19;
            default: return -1;
        }
    }

    /** Moves cal to the day named (today/tomorrow/a weekday); returns false if no day. */
    private static boolean applyDay(Calendar cal, String day, long now) {
        if (day == null) return false;
        day = day.trim();
        if (day.equals("today") || day.equals("tonight")) return true;
        if (day.equals("tomorrow")) { cal.add(Calendar.DAY_OF_MONTH, 1); return true; }
        boolean next = day.startsWith("next");
        String name = day.replaceFirst("^(next|this)\\s+", "");
        String[] d = DAYS.split("\\|");
        int want = 0;
        for (int i = 0; i < d.length; i++) if (d[i].equals(name)) want = (i + 1) % 7 + 1; // Calendar.MONDAY = 2
        int diff = (want - cal.get(Calendar.DAY_OF_WEEK) + 7) % 7;
        if (diff == 0) diff = next ? 7 : 0;
        cal.add(Calendar.DAY_OF_MONTH, diff);
        return true;
    }

    private static boolean notATime(String text, int end) {
        String after = text.substring(end, Math.min(text.length(), end + 14));
        return after.matches("^\\s*(" + UNITS + ")\\b.*") || after.matches("^[\\d\\s-]{2,}\\d.*");
    }

    public static Found find(String text, long now) { return find(text, now, TimeZone.getDefault()); }

    public static Found find(String text, long now, TimeZone tz) {
        if (text == null) return null;
        String t = text.toLowerCase(Locale.ROOT).replace('’', '\'');
        Found best = null; int bestAt = Integer.MAX_VALUE;

        Matcher m = REL.matcher(t);
        if (m.find()) {
            double mins;
            if (m.group(1).equals("half an hour")) mins = 30;
            else if (m.group(1).equals("an hour and a half")) mins = 90;
            else {
                String q = m.group(2);
                double n = q.equals("a") || q.equals("an") || q.equals("one") ? 1 : q.startsWith("a couple") ? 2 : q.equals("a few") ? 3
                    : q.matches("\\d+(\\.\\d+)?") ? Double.parseDouble(q) : num(q);
                mins = m.group(3).startsWith("h") ? n * 60 : n;
            }
            best = new Found(now + Math.round(mins * 60000), text.substring(m.start(), m.end()).trim());
            bestAt = m.start();
        }

        m = CLOCK.matcher(t);
        while (m.find()) {
            if (m.start() >= bestAt) break;
            String day = m.group(1) != null ? m.group(1) : m.group(8), part = m.group(2) != null ? m.group(2) : m.group(7);
            String at = m.group(3), hs = m.group(4), mm = m.group(5), mer = m.group(6);
            boolean strong = at != null || mm != null || mer != null || day != null || part != null;
            if (!strong) continue;
            if (mer == null && notATime(t, m.end())) continue;
            int h = num(hs), min = mm == null ? 0 : Integer.parseInt(mm);
            if (h > 23 || min > 59 || (mm == null && h > 12)) continue;
            boolean meridiemSaid = mer != null && !mer.contains("clock");
            if (meridiemSaid) {
                boolean pm = mer.startsWith("p");
                if (h > 12) continue;
                if (pm && h < 12) h += 12;
                if (!pm && h == 12) h = 0;
            } else if (h <= 12) {
                int ph = partHour(part != null ? part : (day != null && day.trim().equals("tonight") ? "night" : null));
                if (ph >= 13 && h < 12) h += 12;              // "3 in the afternoon", "tonight at 8"
                else if (ph < 0 && h >= 1 && h <= 7) h += 12; // work hours
            }
            Calendar cal = Calendar.getInstance(tz);
            cal.setTimeInMillis(now);
            cal.set(Calendar.HOUR_OF_DAY, h); cal.set(Calendar.MINUTE, min); cal.set(Calendar.SECOND, 0); cal.set(Calendar.MILLISECOND, 0);
            boolean daySaid = applyDay(cal, day, now);
            if (!daySaid && cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_MONTH, 1);
            if (cal.getTimeInMillis() <= now) continue;
            best = new Found(cal.getTimeInMillis(), text.substring(m.start(), m.end()).trim());
            bestAt = m.start();
            break;
        }

        m = DAYONLY.matcher(t);
        while (m.find()) {
            if (m.start() >= bestAt) break;
            Calendar cal = Calendar.getInstance(tz);
            cal.setTimeInMillis(now);
            String day = m.group(1), part = m.group(2) != null ? m.group(2) : m.group(3), noon = m.group(4);
            int h = noon != null ? 12 : partHour(part);
            if (h < 0) h = day != null && day.trim().equals("tonight") ? 19 : 8;
            cal.set(Calendar.HOUR_OF_DAY, h); cal.set(Calendar.MINUTE, 0); cal.set(Calendar.SECOND, 0); cal.set(Calendar.MILLISECOND, 0);
            boolean daySaid = applyDay(cal, day, now);
            if (!daySaid && cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_MONTH, 1);
            if (cal.getTimeInMillis() <= now) continue;
            best = new Found(cal.getTimeInMillis(), text.substring(m.start(), m.end()).trim());
            break;
        }
        return best;
    }
}
