// Finds a reminder time in a note, with free local rules (chrono-node). Nothing leaves the phone.
// Returns { at: Date, text: 'the words it found' } or null.
// House rules on top of chrono, for a dispatcher's day:
//  - "at 3" with no am/pm: 1 to 7 means PM (work hours), 8 to 12 is taken as said ("at 8" = 8 AM).
//  - A day with no time ("tomorrow", "Friday"): 8 AM.
//  - "morning" 8 AM, "noon" 12, "afternoon" 1 PM, "evening" 6 PM, "tonight" 7 PM, unless a time is said.
//  - A time already past today (and no day said) means tomorrow.
//  - Said between midnight and 4 AM, "tomorrow" means later the same calendar day.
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
  // Late night (midnight to 4 AM) "tomorrow" means after he sleeps, the same calendar day ("tomorrow at 5"
  // said at 12:30 AM on Tuesday = Tuesday 5 PM). Same length, so word positions don't move.
  const said = now.getHours() < 4 ? text.replace(/\btomorrow\b/gi, 'today   ') : text;
  const results = chrono.parse(said, now, { forwardDate: true });
  for (const r of results) {
    if (looksLikeNotATime(said, r)) continue;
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
    return { at: d, text: text.substr(r.index, r.text.length).trim() };
  }
  return null;
}

// ---------- repeat reminders ----------
// "every day at 8", "every weekday at 8:30", "every Monday at 9", "every morning", "daily at 7",
// "every Monday and Thursday at 2". Returns { days: [0..6 (Sunday = 0)], h, m, text } or null.
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export function findRepeat(text) {
  if (!text) return null;
  const t = text.toLowerCase();
  const m = t.match(/\b(every|each)\s+((?:(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|weekday|week day|weekend|day|morning|afternoon|evening|night)s?(?:\s*(?:,|and|&)\s*)?)+)|\b(daily)\b/);
  if (!m) return null;
  const what = m[2] || 'day';
  let days = [];
  if (/week ?days?/.test(what)) days = [1, 2, 3, 4, 5];
  else if (/weekends?/.test(what)) days = [0, 6];
  else DAY_NAMES.forEach((d, i) => { if (what.includes(d)) days.push(i); });
  if (!days.length) days = [0, 1, 2, 3, 4, 5, 6];
  let h = /morning/.test(what) ? 8 : /afternoon/.test(what) ? 13 : /evening/.test(what) ? 18 : /night/.test(what) ? 19 : 8, mi = 0;
  const tm = t.slice(m.index).match(/\b(?:at|@)\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?/) || t.slice(m.index).match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)/);
  if (tm) {
    h = Number(tm[1]); mi = Number(tm[2] || 0);
    if (tm[3]) { const pm = tm[3].startsWith('p'); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    else if (h >= 1 && h <= 7) h += 12;
    if (h > 23 || mi > 59) return null;
  }
  return { days, h, m: mi, text: (tm ? t.slice(m.index, m.index + Math.max(m[0].length, t.slice(m.index).indexOf(tm[0]) + tm[0].length)) : m[0]).trim() };
}

// The next time a repeat rings, after `from`.
export function nextRepeat(rep, from = new Date()) {
  if (!rep || !rep.days?.length) return null;
  for (let i = 0; i < 8; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i); d.setHours(rep.h, rep.m, 0, 0);
    if (d > from && rep.days.includes(d.getDay())) return d;
  }
  return null;
}

export function repeatLabel(rep) {
  if (!rep) return '';
  const time = new Date(2000, 0, 1, rep.h, rep.m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const k = [...rep.days].sort().join('');
  const days = k === '0123456' ? 'Every day' : k === '12345' ? 'Weekdays' : k === '06' ? 'Weekends'
    : rep.days.map((d) => DAY_NAMES[d].slice(0, 3).replace(/^./, (c) => c.toUpperCase())).join(', ');
  return `${days} ${time}`;
}

// ---------- tags suggested from the words ----------
export const TAGS = [
  ['Urgent', /\b(urgent|asap|right away|immediately|emergency|rush)\b/i],
  ['Driver', /\b(drivers?|run|route|shift|dispatch(?:ed)? (?:him|her|them))\b/i],
  ['Customer', /\b(customer|client|call back|callback|complain|account|quote)\b/i],
  ['Pickup', /\b(pick ?ups?|pick up|collect)\b/i],
  ['Delivery', /\b(deliver|delivery|deliveries|drop ?off|drop off)\b/i],
  ['Truck', /\b(truck|van|vehicle|tire|tyre|fuel|gas|oil|mechanic|repair|plates?)\b/i],
  ['Billing', /\b(invoice|bill|billing|pay|payment|paid|charge|cheque|price)\b/i],
  ['Office', /\b(office|paperwork|order|supplies|meeting|email|printer|keys)\b/i],
];
export function suggestTags(text) {
  if (!text) return [];
  return TAGS.filter(([, re]) => re.test(text)).map(([name]) => name).slice(0, 3);
}
