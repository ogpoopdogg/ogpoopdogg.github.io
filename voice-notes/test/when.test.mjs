import test from 'node:test';
import assert from 'node:assert/strict';
import { findReminder } from '../src/when.js';

// Thursday Dec 10 2026, 10:30 AM local
const NOW = new Date(2026, 11, 10, 10, 30, 0);
const fmt = (r) => r && `${r.at.getMonth() + 1}/${r.at.getDate()} ${String(r.at.getHours()).padStart(2, '0')}:${String(r.at.getMinutes()).padStart(2, '0')}`;
const cases = [
  ['Call Mike back at 3', '12/10 15:00'],
  ['call mike back at 3 pm about the pickup', '12/10 15:00'],
  ['remind me in 20 minutes to check on truck 4', '12/10 10:50'],
  ['in an hour phone the warehouse', '12/10 11:30'],
  ['tomorrow morning send the invoice', '12/11 08:00'],
  ['tomorrow call Dave', '12/11 08:00'],
  ['Friday at 2 confirm the delivery', '12/11 14:00'],
  ['at 9 check the Brandon run', '12/11 09:00'],
  ['at 11 check the Brandon run', '12/10 11:00'],
  ['at 3:45 call dispatch', '12/10 15:45'],
  ['this afternoon follow up with Sarah', '12/10 13:00'],
  ['tonight text the drivers', '12/10 19:00'],
  ['at noon order lunch', '12/10 12:00'],
  ['next Monday at 8:30 am safety meeting', '12/14 08:30'],
  ['December 15 at 10 renew plates', '12/15 10:00'],
  ['pickup at 123 Main Street', null],
  ['call 204 555 1234 about the skids', null],
  ['load 12 boxes onto truck 5', null],
  ['just a note, nothing timed', null],
  ['', null],
];
for (const [text, want] of cases) {
  test(JSON.stringify(text), () => assert.equal(fmt(findReminder(text, NOW)), want));
}

test('late in the day: "at 9" means tomorrow 9 AM', () => assert.equal(fmt(findReminder('at 9 check trucks', new Date(2026, 11, 10, 21, 30))), '12/11 09:00'));
test('evening: "at 3" after 3 PM means tomorrow 3 PM', () => assert.equal(fmt(findReminder('call at 3', new Date(2026, 11, 10, 16, 0))), '12/11 15:00'));
test('"in 5 mins"', () => assert.equal(fmt(findReminder('in 5 mins call back', NOW)), '12/10 10:35'));
test('"at 4:30 pm"', () => assert.equal(fmt(findReminder('at 4:30 pm', NOW)), '12/10 16:30'));
test('"$50"', () => assert.equal(fmt(findReminder('charge him $50 for the rush', NOW)), null));

test('late night: "tomorrow" said between midnight and 4 AM means later the same day', () => {
  const late = new Date(2026, 11, 16, 0, 40); // Wed 12:40 AM
  const r = findReminder('Remind me tomorrow at 5 p.m. to check the Wable', late);
  assert.equal(r.at.getDate(), 16); assert.equal(r.at.getHours(), 17);
  assert.match(r.text, /tomorrow/);
  const day = new Date(2026, 11, 15, 18, 0); // Tue 6 PM
  const r2 = findReminder('Remind me tomorrow at 5 p.m. to check the Wable', day);
  assert.equal(r2.at.getDate(), 16); assert.equal(r2.at.getHours(), 17);
});
