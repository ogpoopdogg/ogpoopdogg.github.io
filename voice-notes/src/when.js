// Finds a reminder time in a note, with free local rules (chrono-node). Nothing leaves the phone.
// Returns { at: Date, text: 'the words it found' } or null.
// House rules on top of chrono, for a dispatcher's day:
//  - "at 3" with no am/pm: 1 to 7 means PM (work hours), 8 to 12 is taken as said ("at 8" = 8 AM).
//  - A day with no time ("tomorrow", "Friday"): 8 AM.
//  - "morning" 8 AM, "noon" 12, "afternoon" 1 PM, "evening" 6 PM, "tonight" 7 PM, unless a time is said.
//  - A time already past today (and no day said) means tomorrow.
//  - Numbers that look like phone numbers, addresses or money are not times.
import * as chrono from 'chrono-node';

const PART_OF_DAY = [
  [/\bmorning\b/i, 8], [/\bnoon\b|\bmidday\b|\blunch\b/i, 12], [/\bafternoon\b/i, 13],
  [/\bevening\b/i, 18], [/\btonight\b|\bthis night\b/i, 19],
];

function looksLikeNotATime(text, r) {
  const t = r.text.trim();
  // A bare number (no "at", no am/pm, no "in ... minutes") is usually a phone number, unit or address.
  if (/^\d{1,4}$/.test(t)) return true;
  const after = text.slice(r.index + r.text.length, r.index + r.text.length + 12);
  const before = text.slice(Math.max(0, r.index - 2), r.index);
  if (/^\s*(st|street|ave|avenue|rd|road|dr|drive|blvd|cres|bay|unit|kg|lbs?|km|boxes|pieces|skids|pallets|dollars|bucks)\b/i.test(after)) return true;
  if (/\$\s*$/.test(before)) return true;
  if (/^[\d\s-]{2,}\d/.test(after)) return true; // part of a longer number like 204 555 1234
  return false;
}

export function findReminder(text, now = new Date()) {
  if (!text || !text.trim()) return null;
  const results = chrono.parse(text, now, { forwardDate: true });
  for (const r of results) {
    if (looksLikeNotATime(text, r)) continue;
    const s = r.start;
    const d = s.date();
    const hourSaid = s.isCertain('hour');
    const daySaid = s.isCertain('day') || s.isCertain('weekday');
    const relative = /\bin\s+(a|an|\d+|few|couple)/i.test(r.text) || /\b(min|minute|hour|hr)s?\b/i.test(r.text) && !/:\d\d/.test(r.text);
    if (!relative) {
      if (!daySaid) d.setFullYear(now.getFullYear(), now.getMonth(), now.getDate()); // chrono may have rolled it already
      if (!hourSaid) {
        let h = 8;
        for (const [re, hh] of PART_OF_DAY) if (re.test(r.text)) h = hh;
        d.setHours(h, 0, 0, 0);
      } else if (!s.isCertain('meridiem')) {
        const h = s.get('hour');
        if (h >= 1 && h <= 7) d.setHours(h + 12);
        else if (h === 12 && !/midnight/i.test(r.text)) d.setHours(12);
      }
      if (!daySaid && d <= now) d.setDate(d.getDate() + 1);
      if (daySaid && d <= now && !hourSaid) continue; // "today" said late in the day with no time
    }
    if (d <= now) continue;
    return { at: d, text: r.text };
  }
  return null;
}
