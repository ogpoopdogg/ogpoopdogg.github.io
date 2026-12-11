import test from 'node:test';
import assert from 'node:assert/strict';
import { findRepeat, nextRepeat, suggestTags, findReminder } from '../src/when.js';

const NOW = new Date(2026, 11, 10, 10, 30); // Thursday
const nxt = (t) => { const r = nextRepeat(findRepeat(t), NOW); return r && `${r.getMonth() + 1}/${r.getDate()} ${String(r.getHours()).padStart(2, '0')}:${String(r.getMinutes()).padStart(2, '0')}`; };
test('every weekday at 8', () => { assert.deepEqual(findRepeat('every weekday at 8 check the board').days, [1, 2, 3, 4, 5]); assert.equal(nxt('every weekday at 8 check the board'), '12/11 08:00'); });
test('every day at 3', () => assert.equal(nxt('every day at 3 call the yard'), '12/10 15:00'));
test('every Monday at 9:30', () => assert.equal(nxt('every Monday at 9:30 am payroll'), '12/14 09:30'));
test('every Monday and Thursday at 2', () => { assert.deepEqual(findRepeat('every Monday and Thursday at 2').days, [1, 4]); assert.equal(nxt('every Monday and Thursday at 2'), '12/10 14:00'); });
test('every morning', () => assert.equal(nxt('every morning check messages'), '12/11 08:00'));
test('daily at 7 pm', () => assert.equal(nxt('daily at 7 pm lock up'), '12/10 19:00'));
test('every weekend', () => assert.deepEqual(findRepeat('every weekend water plants').days, [0, 6]));
test('no repeat', () => assert.equal(findRepeat('call Mike at 3'), null));
test('tags', () => {
  assert.deepEqual(suggestTags('Call the customer back about the pickup ASAP'), ['Urgent', 'Customer', 'Pickup']);
  assert.deepEqual(suggestTags('Truck 4 needs new tires'), ['Truck']);
  assert.deepEqual(suggestTags('hello'), []);
});
test('one-off still works', () => assert.ok(findReminder('call at 3', NOW)));
