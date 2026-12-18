import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { findReminder, findRepeat, nextRepeat, repeatLabel, suggestTags, TAGS } from './when.js';
import * as db from './store.js';
import { I } from './icons.js';
import { CapacitorUpdater } from '@capgo/capacitor-updater';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const NATIVE = Capacitor.isNativePlatform();
const SoundSettings = registerPlugin('SoundSettings'); // native: opens Android's sound picker for the reminders
const Transcriber = registerPlugin('Transcriber'); // native: writes out notes in the background, even with the app closed
const DAY = 864e5;
const TRASH_DAYS = 7;

// ---------- settings ----------
const SOUNDS = [['default', "Phone's normal sound"], ['chime', 'Chime'], ['bell', 'Bell'], ['beeps', 'Beeps'], ['alarm', 'Alarm (loud, longer)']];
const get = (k, d) => localStorage.getItem(k) ?? d;
const pref = {
  get sound() { return get('sound', 'default'); },
  get vibrate() { return get('vibrate', 'yes') !== 'no'; },
  get recBeep() { return get('recBeep', 'no') === 'yes'; },
  get nag() { return Number(get('nag', '0')); },          // minutes between nags until done (0 = off)
  get cleanup() { return get('cleanup', ''); },           // "HH:MM" daily archive of done notes ('' = off)
  get theme() { return get('theme', 'dark'); },
  get textSize() { return get('textSize', 'normal'); },
  get lunch() { return get('lunch', '13:00'); },
};
// Android ties a sound to a notification "channel" that can't change once made, so each choice gets its own channel.
const channelId = () => `rem_${pref.sound}_${pref.vibrate ? 'v' : 'q'}`;
const soundFile = () => (pref.sound === 'default' ? undefined : pref.sound + '.ogg');

let notes = [];
let tab = 'todo';      // todo | done | archive
let tagFilter = '';
let openId = null;

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const noteText = (n) => [n.spoken, n.typed].filter(Boolean).join('\n');
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const live = () => notes.filter((n) => !n.deletedAt);
const timeOf = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function whenLabel(ms) {
  const d = new Date(ms), now = new Date();
  if (sameDay(d, now)) return 'Today ' + timeOf(d);
  if (sameDay(d, new Date(+now + DAY))) return 'Tomorrow ' + timeOf(d);
  if (sameDay(d, new Date(+now - DAY))) return 'Yesterday ' + timeOf(d);
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + timeOf(d);
}
function shortWhen(ms) {
  const d = new Date(ms), now = new Date();
  if (sameDay(d, now)) return timeOf(d);
  if (sameDay(d, new Date(+now + DAY))) return 'Tmrw ' + timeOf(d);
  if (sameDay(d, new Date(+now - DAY))) return 'Yest ' + timeOf(d);
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + (Math.abs(d - now) < 6 * DAY ? ' ' + timeOf(d) : '');
}
const toLocalInput = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
let toastTimer;
function toast(msg, html) {
  const t = $('#toast');
  if (html) t.innerHTML = html; else t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), html ? 6000 : 3500);
}
function buzz(kind = 'light') {
  if (!pref.vibrate) return;
  if (NATIVE) Haptics.impact({ style: kind === 'heavy' ? ImpactStyle.Heavy : kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light }).catch(() => {});
  else navigator.vibrate?.(kind === 'heavy' ? 60 : 25);
}
function afterLunch() {
  const [h, m] = pref.lunch.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d <= new Date()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// ---------- look: theme and text size ----------
function applyLook() {
  document.documentElement.dataset.theme = pref.theme;
  document.documentElement.dataset.text = pref.textSize;
}

// ---------- notification ids ----------
// One-off reminder: nid (1 to 49,999,999). Repeats: 100M + nid*7 + weekday. Nags: 500M + nid*6 + k.
// Closed-app reminders (native): 1.5 to 1.9 billion. Test: 2,000,000,001.
function nextNotifId() {
  const n = (Number(localStorage.getItem('nid')) || 0) % 49999999 + 1;
  localStorage.setItem('nid', n);
  return n;
}
const repeatIds = (n) => [0, 1, 2, 3, 4, 5, 6].map((k) => 100000000 + n.nid * 7 + k);
const nagIds = (n) => [0, 1, 2, 3, 4, 5].map((k) => 500000000 + n.nid * 6 + k);

// ---------- reminders ----------
async function setupNotifications() {
  if (!NATIVE) return;
  try {
    await ensureChannel();
    await LocalNotifications.registerActionTypes({
      types: [{ id: 'note', actions: [{ id: 'done', title: '✓ Done' }, { id: 'snooze10', title: '10 min' }, { id: 'snooze60', title: '1 hour' }] }],
    });
    await LocalNotifications.addListener('localNotificationActionPerformed', async (e) => {
      const n = notes.find((x) => x.id === e.notification?.extra?.noteId);
      if (!n) return;
      if (e.actionId === 'done') { await markDone(n, true); toast('Marked done'); }
      else if (e.actionId === 'snooze10') await snooze(n, Date.now() + 10 * 60000);
      else if (e.actionId === 'snooze60') await snooze(n, Date.now() + 60 * 60000);
      else { tab = n.done ? (n.archived ? 'archive' : 'done') : 'todo'; openId = n.id; render(); scrollToNote(n.id); }
    });
    const p = await LocalNotifications.checkPermissions();
    if (p.display !== 'granted') await LocalNotifications.requestPermissions();
  } catch (e) { console.warn('notifications', e); }
}

async function ensureChannel() {
  if (!NATIVE) return;
  const id = channelId();
  const label = SOUNDS.find(([k]) => k === pref.sound)?.[1] || 'Phone sound';
  await LocalNotifications.createChannel({ id, name: 'Reminders (' + label + ')', description: 'Your note reminders', importance: 5, visibility: 1, vibration: pref.vibrate, lights: true, sound: soundFile() });
  const { channels } = await LocalNotifications.listChannels();
  for (const c of channels) if ((c.id.startsWith('rem_') || c.id === 'reminders') && c.id !== id) await LocalNotifications.deleteChannel({ id: c.id }).catch(() => {});
}
function tellNative() {
  return NATIVE ? Transcriber.setConfig({ channelId: channelId(), sound: soundFile() || '', vibrate: pref.vibrate }).catch(() => {}) : null;
}
async function changeSound(key, vibrate) {
  if (key != null) localStorage.setItem('sound', key);
  if (vibrate != null) localStorage.setItem('vibrate', vibrate ? 'yes' : 'no');
  if (!NATIVE) return;
  await ensureChannel();
  await tellNative();
  for (const n of live()) await scheduleReminder(n);
}

async function cancelReminder(n) {
  if (!NATIVE || !n.nid) return;
  const ids = [n.nid, ...repeatIds(n), ...nagIds(n)].map((id) => ({ id }));
  try { await LocalNotifications.cancel({ notifications: ids }); } catch {}
}

function notif(n, id, schedule, title = 'Reminder') {
  const body = noteText(n) || 'Voice note';
  return { id, channelId: channelId(), sound: soundFile(), actionTypeId: 'note', title, body: body.length > 300 ? body.slice(0, 297) + '...' : body, largeBody: body, schedule, extra: { noteId: n.id }, foreground: true };
}

async function scheduleReminder(n) {
  await cancelReminder(n);
  if (!NATIVE || n.done || n.deletedAt || (!n.remindAt && !n.repeat)) return;
  if (!n.nid) { n.nid = nextNotifId(); await db.putNote(n); }
  const list = [];
  if (n.repeat) {
    // Repeats: one notification per weekday, which Android rings every week by itself.
    for (const d of n.repeat.days) list.push(notif(n, repeatIds(n)[d], { on: { weekday: d + 1, hour: n.repeat.h, minute: n.repeat.m }, allowWhileIdle: true }, '🔁 Reminder'));
    // A snoozed repeat also rings once at the snooze time.
    if (n.remindAt > Date.now() && n.snoozed) list.push(notif(n, n.nid, { at: new Date(n.remindAt), allowWhileIdle: true }));
  } else if (n.remindAt > Date.now()) {
    list.push(notif(n, n.nid, { at: new Date(n.remindAt), allowWhileIdle: true }));
  }
  // Keep nagging until it is marked done.
  if (pref.nag && n.remindAt && !n.repeat) {
    nagIds(n).forEach((id, k) => {
      const at = n.remindAt + (k + 1) * pref.nag * 60000;
      if (at > Date.now()) list.push(notif(n, id, { at: new Date(at), allowWhileIdle: true }, '⏰ Still to do'));
    });
  }
  if (!list.length) return;
  try {
    const res = await LocalNotifications.schedule({ notifications: list });
    if (res?.warning) toast('Reminder set, but it may be a few minutes late. Turn on "Alarms & reminders" in Settings.');
  } catch (e) { toast('Could not set the reminder: ' + (e.message || e)); }
}

async function setReminder(n, ms, byHand) {
  n.remindAt = ms || null;
  n.snoozed = false;
  if (byHand) n.timeByHand = true;
  await scheduleReminder(n);
  await save(n);
}
async function snooze(n, ms) {
  n.remindAt = ms; n.snoozed = true; n.timeByHand = true;
  if (n.done) n.done = false;
  await scheduleReminder(n);
  await save(n);
  toast('Reminding again ' + whenLabel(ms).replace(/^Today /, 'at '));
}

// After the words change, look for a time (and repeat, and tags) in them.
async function autoReminder(n, ref = new Date()) {
  const text = noteText(n);
  if (!n.tagsByHand) n.tags = suggestTags(text);
  if (!n.repeatByHand) {
    const rep = findRepeat(text);
    if (rep) {
      n.repeat = { days: rep.days, h: rep.h, m: rep.m };
      n.remindAt = nextRepeat(n.repeat)?.getTime() || null;
      await scheduleReminder(n); await save(n);
      toast('Repeats: ' + repeatLabel(n.repeat));
      return;
    }
  }
  if (n.timeByHand || n.done || n.repeat) { await save(n); return; }
  const found = findReminder(text, ref);
  const ms = found ? found.at.getTime() : null;
  if (ms === n.remindAt) { await save(n); return; }
  await setReminder(n, ms, false);
  if (found) toast((ms > Date.now() ? 'Reminder set: ' : 'Reminder was due: ') + whenLabel(ms));
}

// Make sure every open reminder is really scheduled (for example after an update).
async function recheckReminders() {
  if (!NATIVE) return;
  try {
    const { notifications } = await LocalNotifications.getPending();
    const pending = new Set(notifications.map((x) => x.id));
    for (const n of live()) {
      if (n.done) continue;
      if (n.repeat) {
        const next = nextRepeat(n.repeat)?.getTime();
        if (!n.snoozed && next !== n.remindAt) { n.remindAt = next; await db.putNote(n); }
        if (!n.repeat.days.every((d) => pending.has(repeatIds(n)[d]))) await scheduleReminder(n);
      } else if (n.remindAt > Date.now() && !pending.has(n.nid)) await scheduleReminder(n);
    }
  } catch (e) { console.warn(e); }
}

async function markDone(n, done) {
  if (done && n.repeat) {
    // A repeating note stays: "done" means done for this time.
    n.snoozed = false;
    n.remindAt = nextRepeat(n.repeat)?.getTime() || null;
    n.lastDone = Date.now();
    await scheduleReminder(n); await save(n);
    toast('Done for now. Next: ' + whenLabel(n.remindAt));
    return;
  }
  n.done = done; n.doneAt = done ? Date.now() : null;
  if (!done) { n.archived = false; }
  if (done) await cancelReminder(n); else await scheduleReminder(n);
  await save(n);
}

async function save(n) {
  await db.putNote(n);
  const i = notes.findIndex((x) => x.id === n.id);
  if (i >= 0) notes[i] = n; else notes.push(n);
  render();
}

// ---------- speech to text (on the phone, in the background) ----------
function cleanText(t) {
  return String(t || '').replace(/\[(BLANK_AUDIO|MUSIC|NOISE|INAUDIBLE|SOUND)[^\]]*\]|\((silence|music|noise|inaudible)[^)]*\)/gi, '').replace(/\s+/g, ' ').trim();
}
// No words heard (and nothing typed): don't keep a note. It goes to Recently deleted (7 days) with an Undo,
// so a real note that was misheard can still be brought back.
// Whisper sometimes "hears" these on silence, so on their own they count as no words.
const SILENCE_WORDS = /^(you|thank you|thanks|thanks for watching|bye|okay|so|uh|um|hmm)[.!?]*$/i;
const noWords = (t) => !/[a-z0-9]/i.test(t || '') || SILENCE_WORDS.test(String(t).trim());
async function dropIfEmpty(n, quiet) {
  if (!n.hasAudio || n.deletedAt || n.keep || (n.typed || '').trim() || !noWords(n.spoken)) return false;
  n.spoken = ''; n.state = 'empty';
  await trashNote(n, true);
  if (!quiet) toast('', `No words heard, so no note was made. <button data-undo="${n.id}">Undo</button>`);
  return true;
}
const extOf = (type) => (String(type).includes('mp4') ? 'm4a' : String(type).includes('ogg') ? 'ogg' : 'webm');
const blobToBase64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
const base64ToBlob = (b64, type) => { const bin = atob(b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type }); };

async function recordingFile(n, blob) {
  const path = `rec/${n.id}.${extOf(n.mime || blob?.type)}`;
  try { return (await Filesystem.stat({ path, directory: Directory.Data })).uri; } catch {}
  blob = blob || await db.getAudio(n.id);
  if (!blob) throw new Error('The recording is missing');
  const f = await Filesystem.writeFile({ path, data: await blobToBase64(blob), directory: Directory.Data, recursive: true });
  return f.uri;
}
async function transcribe(n, blob) {
  if (!NATIVE) { n.state = 'failed'; n.error = 'Words are written out in the phone app only.'; return save(n); }
  try {
    const path = await recordingFile(n, blob);
    await Transcriber.enqueue({ id: n.id, path, created: n.created });
    if (n.state !== 'queued') { n.state = 'queued'; n.error = ''; await save(n); }
  } catch (e) { n.state = 'failed'; n.error = String(e.message || e); await save(n); }
}
let taking = false;
async function takeResults() {
  if (!NATIVE || taking) return;
  taking = true;
  try {
    const { results = [] } = await Transcriber.results();
    const ids = [];
    for (const r of results) {
      ids.push(r.id);
      // The app's own reminder takes over from the closed-app one: always cancel it, even for a note that is
      // already written out, deleted or gone, so a stray alarm can never ring later.
      await Transcriber.cancelAlarm({ id: r.id }).catch(() => {});
      const n = notes.find((x) => x.id === r.id);
      if (!n) { muteNative(r.id, true); continue; }
      if (n.state === 'ready' || n.state === 'empty') continue;
      if (n.deletedAt) { if (!r.error) { n.spoken = cleanText(r.text); n.state = n.spoken ? 'ready' : 'empty'; await db.putNote(n); } continue; }
      if (r.error) { n.state = 'failed'; n.error = r.error; await save(n); continue; }
      n.spoken = cleanText(r.text);
      n.state = n.spoken ? 'ready' : 'empty';
      if (await dropIfEmpty(n)) continue;
      await autoReminder(n, new Date(n.created));
    }
    if (ids.length) await Transcriber.ack({ ids });
    // Done / snooze pressed on a closed-app reminder
    const { actions = [] } = await Transcriber.takeActions().catch(() => ({}));
    for (const a of actions) {
      const n = notes.find((x) => x.id === a.id);
      if (!n) continue;
      if (a.action === 'done') await markDone(n, true);
      else if (a.at) { n.remindAt = a.at; n.snoozed = true; n.timeByHand = true; await scheduleReminder(n); await save(n); await Transcriber.cancelAlarm({ id: n.id }).catch(() => {}); }
    }
  } catch (e) { console.warn('results', e); } finally { taking = false; }
}

// ---------- recording (tap to start/stop, or hold and let go) ----------
// The microphone is only open while recording. Every stream we open is tracked, so it is always let go:
// when recording stops, if a second start sneaks in (widget link + button), or when the app is left.
let rec = null;
let pressAt = 0;
let starting = false, stopWhenStarted = false;
const openStreams = new Set();
function releaseStream(stream) { stream?.getTracks().forEach((t) => t.stop()); openStreams.delete(stream); }
function releaseAllMics() { for (const st of [...openStreams]) releaseStream(st); }
async function startRecording() {
  if (rec || starting) return;
  starting = true; stopWhenStarted = false;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    openStreams.add(stream);
  } catch (e) {
    toast('The app needs the microphone. Allow it in Settings > Apps > Voice Notes > Permissions.');
    return;
  } finally { starting = false; }
  // Stopped (or the app was left) while the microphone was still opening: let it go right away.
  if (rec || document.hidden || stopWhenStarted) { releaseStream(stream); stopWhenStarted = false; return; }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
  const chunks = [];
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec = { mr, stream, chunks, start: Date.now(), timer: setInterval(tick, 250) };
  const startedAt = Date.now();
  mr.onstop = () => { releaseStream(stream); finishRecording(chunks, mr.mimeType, Date.now() - startedAt); };
  mr.start(1000);
  document.body.classList.add('recording');
  startWave(stream);
  tick();
  beep(880);
  buzz('medium');
}
function tick() {
  if (!rec) return;
  const s = Math.floor((Date.now() - rec.start) / 1000);
  $('#rec-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (s >= 600) stopRecording();
}
function stopRecording() {
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  // Show it stopped the instant the button is pressed; the saving work happens right after.
  document.body.classList.remove('recording');
  buzz('heavy');
  clearInterval(rec.timer);
  try { if (rec.mr.state !== 'inactive') rec.mr.stop(); } catch (e) { console.warn('stop', e); }
  releaseStream(rec.stream);
  stopWave();
  beep(520);
}
async function finishRecording(chunks, mime, ms) {
  rec = null;
  if (ms < 700) { toast('Too short. Tap to start and tap again to stop, or hold the button while you talk.'); return; }
  const blob = new Blob(chunks, { type: mime || 'audio/webm' });
  const n = { id: newId(), created: Date.now(), spoken: '', typed: '', state: 'queued', hasAudio: true, mime: blob.type, seconds: Math.round(ms / 1000), remindAt: null, done: false, tags: [] };
  justAdded.add(n.id);
  await db.putAudio(n.id, blob);
  await save(n);
  transcribe(n, blob);
}

// Live wave line while recording
let wave = null;
function startWave(stream) {
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const cv = $('#wave'), g = cv.getContext('2d'), data = new Uint8Array(an.fftSize);
    const draw = () => {
      if (!wave) return;
      const w = cv.width = cv.clientWidth * devicePixelRatio, h = cv.height = cv.clientHeight * devicePixelRatio;
      an.getByteTimeDomainData(data);
      g.clearRect(0, 0, w, h); g.lineWidth = 2 * devicePixelRatio; g.strokeStyle = getComputedStyle(document.body).getPropertyValue('--wave').trim() || getComputedStyle(document.body).getPropertyValue('--red').trim() || '#e5484d';
      g.beginPath();
      for (let i = 0; i < data.length; i++) { const x = (i / (data.length - 1)) * w, y = h / 2 + ((data[i] - 128) / 128) * h * 0.9; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
      wave.raf = requestAnimationFrame(draw);
    };
    wave = { ctx }; draw();
  } catch (e) { console.warn('wave', e); }
}
function stopWave() { if (!wave) return; cancelAnimationFrame(wave.raf); wave.ctx.close().catch(() => {}); wave = null; }

function beep(freq) {
  if (!pref.recBeep) return;
  try {
    const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq; g.gain.setValueAtTime(0.25, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.2); o.onended = () => ctx.close();
  } catch {}
}

// ---------- typed notes ----------
function openTyped(n) {
  const dlg = $('#type-dlg');
  dlg.dataset.id = n ? n.id : '';
  $('#type-title').textContent = n ? (n.hasAudio ? 'Add typed words to this note' : 'Edit note') : 'Type a note';
  $('#type-box').value = n ? n.typed || '' : '';
  dlg.showModal();
  setTimeout(() => $('#type-box').focus(), 50);
}
async function saveTyped() {
  const dlg = $('#type-dlg');
  const text = $('#type-box').value.trim();
  const id = dlg.dataset.id;
  dlg.close();
  if (id) {
    const n = notes.find((x) => x.id === id);
    if (!n) return;
    n.typed = text; n.edited = Date.now();
    if (!n.hasAudio && !text) return trashNote(n);
    // Read the words as of when the note was made: "tomorrow" in a note from yesterday means today,
    // so editing typed words never pushes the reminder a day later.
    await autoReminder(n, new Date(n.created));
  } else if (text) {
    const n = { id: newId(), created: Date.now(), spoken: '', typed: text, state: 'ready', hasAudio: false, remindAt: null, done: false, tags: [] };
    justAdded.add(n.id);
    await autoReminder(n);
  }
}

// ---------- reminder time picker (with repeat) ----------
function openTime(n) {
  const dlg = $('#time-dlg');
  dlg.dataset.id = n.id;
  $('#time-box').value = toLocalInput(n.remindAt || Date.now() + 60 * 60000);
  $('#time-clear').hidden = !n.remindAt && !n.repeat;
  $('#lunch-label').textContent = 'After lunch (' + timeOf(new Date(afterLunch())) + ')';
  const r = n.repeat || { days: [], h: 8, m: 0 };
  $$('#rep-days input').forEach((c) => (c.checked = r.days.includes(Number(c.value))));
  $('#rep-time').value = `${String(r.h).padStart(2, '0')}:${String(r.m).padStart(2, '0')}`;
  $('#rep-now').textContent = n.repeat ? 'Now: ' + repeatLabel(n.repeat) : 'Not repeating';
  dlg.showModal();
}
async function pickTime(kind) {
  const dlg = $('#time-dlg');
  const n = notes.find((x) => x.id === dlg.dataset.id);
  if (!n || kind === 'close') return dlg.close();
  if (kind === 'repeat' || kind === 'norepeat') {
    const days = $$('#rep-days input').filter((c) => c.checked).map((c) => Number(c.value));
    if (kind === 'repeat' && !days.length) { toast('Tick at least one day.'); return; }
    const [h, m] = $('#rep-time').value.split(':').map(Number);
    dlg.close();
    n.repeatByHand = true;
    n.repeat = kind === 'repeat' ? { days, h: h || 0, m: m || 0 } : null;
    n.snoozed = false; n.done = false;
    n.remindAt = n.repeat ? nextRepeat(n.repeat).getTime() : null;
    await scheduleReminder(n); await save(n);
    toast(n.repeat ? 'Repeats: ' + repeatLabel(n.repeat) : 'Not repeating any more');
    return;
  }
  let ms = null;
  if (kind === 'clear') ms = null;
  else if (kind === 'set') {
    ms = new Date($('#time-box').value).getTime();
    if (!ms || ms <= Date.now()) { toast('Pick a time that is still to come.'); return; }
  } else if (kind === 'tomorrow') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); ms = d.getTime(); }
  else if (kind === 'lunch') ms = afterLunch();
  else ms = Date.now() + Number(kind) * 60000;
  dlg.close();
  if (kind === 'clear' && n.repeat) { n.repeat = null; n.repeatByHand = true; }
  if (n.done && ms) n.done = false;
  if (n.repeat && ms) return snooze(n, ms);
  await setReminder(n, ms, true);
  toast(ms ? 'Reminder set: ' + whenLabel(ms) : 'Reminder removed');
}

// ---------- tags ----------
function openTags(n) {
  const dlg = $('#tags-dlg');
  dlg.dataset.id = n.id;
  const have = new Set(n.tags || []);
  $('#tag-list').innerHTML = TAGS.map(([t]) => `<label class="tagpick"><input type="checkbox" value="${t}" ${have.has(t) ? 'checked' : ''}> <span class="tag t-${t}">${t}</span></label>`).join('');
  dlg.showModal();
}
async function saveTags() {
  const dlg = $('#tags-dlg'); dlg.close();
  const n = notes.find((x) => x.id === dlg.dataset.id); if (!n) return;
  n.tags = $$('#tag-list input').filter((c) => c.checked).map((c) => c.value);
  n.tagsByHand = true;
  await save(n);
}

// ---------- share ----------
async function shareNote(n) {
  const lines = [noteText(n) || '(voice note)'];
  if (n.repeat) lines.push('Repeats: ' + repeatLabel(n.repeat));
  else if (n.remindAt) lines.push('Reminder: ' + whenLabel(n.remindAt));
  const text = lines.join('\n');
  let files;
  if (NATIVE && n.hasAudio && get('shareAudio', 'yes') !== 'no') {
    try {
      const blob = await db.getAudio(n.id);
      const f = await Filesystem.writeFile({ path: `voice-note-${n.id}.${extOf(blob.type)}`, data: await blobToBase64(blob), directory: Directory.Cache });
      files = [f.uri];
    } catch (e) { console.warn('audio share', e); }
  }
  try {
    if (NATIVE) await Share.share({ title: 'Note', text, files, dialogTitle: 'Share note' });
    else if (navigator.share) await navigator.share({ title: 'Note', text });
    else { await navigator.clipboard.writeText(text); toast('Copied'); }
  } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('Could not share: ' + (e.message || e)); }
}

// ---------- delete (to Recently deleted), clear done, archive ----------
// Deleted notes must never ring a closed-app reminder, even one the background writer sets later.
// (mute is in APK build 25+; older APKs only get the cancel.)
function muteNative(id, on) {
  if (!NATIVE) return;
  Transcriber.mute({ id, on }).catch(() => { if (on) Transcriber.cancelAlarm({ id }).catch(() => {}); });
}
async function trashNote(n, quiet) {
  await cancelReminder(n);
  muteNative(n.id, true);
  n.deletedAt = Date.now();
  await save(n);
  if (!quiet) toast('', `Moved to Recently deleted. <button data-undo="${n.id}">Undo</button>`);
}
async function restoreNote(n) {
  n.deletedAt = null;
  n.keep = true; // put back by hand: never auto-removed again
  muteNative(n.id, false);
  justAdded.add(n.id);
  await save(n);
  await scheduleReminder(n);
}
async function deleteForever(n) {
  await cancelReminder(n);
  muteNative(n.id, true);
  if (NATIVE) {
    if (n.hasAudio) Filesystem.deleteFile({ path: `rec/${n.id}.${extOf(n.mime)}`, directory: Directory.Data }).catch(() => {});
  }
  await db.deleteNote(n.id);
  notes = notes.filter((x) => x.id !== n.id);
}
async function clearDone() {
  const list = live().filter((n) => n.done && !n.archived);
  if (!list.length) return;
  for (const n of list) { n.deletedAt = Date.now(); muteNative(n.id, true); await db.putNote(n); }
  render();
  toast('', `${list.length} done note${list.length > 1 ? 's' : ''} moved to Recently deleted. <button data-undo-many="${list.map((n) => n.id).join(',')}">Undo</button>`);
}
// Daily cleanup: at the time he picks, done notes move to the Archive (still searchable).
async function dailyCleanup() {
  if (!pref.cleanup) return;
  const [h, m] = pref.cleanup.split(':').map(Number);
  const at = new Date(); at.setHours(h, m, 0, 0);
  if (Date.now() < at) at.setDate(at.getDate() - 1); // the most recent cleanup time
  const last = Number(get('lastCleanup', '0'));
  if (last >= +at) return;
  let moved = 0;
  for (const n of live()) if (n.done && !n.archived && (n.doneAt || 0) <= +at) { n.archived = true; n.archivedAt = Date.now(); await db.putNote(n); moved++; }
  localStorage.setItem('lastCleanup', String(+at));
  if (moved) { render(); toast(`Cleaned up: ${moved} done note${moved > 1 ? 's' : ''} moved to the Archive`); }
}
// Recently deleted keeps notes for 7 days.
async function purgeTrash() {
  for (const n of [...notes]) if (n.deletedAt && Date.now() - n.deletedAt > TRASH_DAYS * DAY) await deleteForever(n);
}

// ---------- playing ----------
let player = null;
async function play(n, btn) {
  if (player) { player.a.pause(); URL.revokeObjectURL(player.url); const same = player.id === n.id; player.btn.innerHTML = I.play; player = null; if (same) return; }
  const blob = await db.getAudio(n.id);
  if (!blob) return toast('No recording for this note');
  const url = URL.createObjectURL(blob);
  const a = new Audio(url);
  player = { a, url, id: n.id, btn };
  btn.innerHTML = I.pause;
  a.onended = () => { btn.innerHTML = I.play; URL.revokeObjectURL(url); player = null; };
  a.play().catch((e) => toast('Could not play: ' + e.message));
}

// ---------- export / import (a file he keeps) ----------
async function exportAll() {
  toast('Getting your notes ready…');
  const out = { app: 'Voice Notes', version: 1, exportedAt: new Date().toISOString(), notes: [] };
  for (const n of notes) {
    const copy = { ...n };
    if (n.hasAudio) { const b = await db.getAudio(n.id); if (b) copy.audio = { type: b.type, data: await blobToBase64(b) }; }
    out.notes.push(copy);
  }
  const name = `voice-notes-${new Date().toISOString().slice(0, 10)}.json`;
  const json = JSON.stringify(out);
  try {
    if (NATIVE) {
      const f = await Filesystem.writeFile({ path: name, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: 'Voice Notes backup', text: `Voice Notes backup (${out.notes.length} notes)`, files: [f.uri], dialogTitle: 'Save your notes file' });
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name; a.click();
    }
  } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('Could not save the file: ' + (e.message || e)); }
}
async function importFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'Voice Notes' || !Array.isArray(data.notes)) throw new Error('This is not a Voice Notes file');
    let added = 0;
    for (const raw of data.notes) {
      if (!raw?.id || notes.some((x) => x.id === raw.id)) continue;
      const { audio, ...n } = raw;
      if (audio?.data) await db.putAudio(n.id, base64ToBlob(audio.data, audio.type || 'audio/webm'));
      if (n.hasAudio && !audio) n.hasAudio = false;
      n.nid = null;
      notes.push(n); await db.putNote(n);
      await scheduleReminder(n);
      added++;
    }
    render();
    toast(added ? `Added ${added} note${added > 1 ? 's' : ''} from the file` : 'Nothing new in that file');
  } catch (e) { toast('Could not read the file: ' + (e.message || e)); }
}

// ---------- screen ----------
const justAdded = new Set();
function groupOf(n, now = Date.now()) {
  if (n.pinned) return 'pinned';
  if (n.remindAt && n.remindAt <= now) return 'overdue';
  if (n.remindAt && sameDay(new Date(n.remindAt), new Date(now))) return 'today';
  if (n.remindAt) return 'later';
  return 'notime';
}
const GROUPS = [['pinned', 'Pinned'], ['overdue', 'Overdue'], ['today', 'Today'], ['later', 'Later'], ['notime', 'No time set']];

function card(n) {
  const now = Date.now();
  const overdue = !n.done && n.remindAt && n.remindAt <= now;
  const today = !n.done && !overdue && n.remindAt && sameDay(new Date(n.remindAt), new Date());
  const status = ['queued', 'new', 'transcribing'].includes(n.state) ? '<span class="muted">Writing out the words…</span>'
    : n.state === 'failed' ? `<span class="warn">Couldn't write it out.</span> <button class="link" data-act="retry">Try again</button>`
    : n.state === 'empty' ? '<span class="muted">No words heard. Tap play to listen.</span>' : '';
  const tags = (n.tags || []).map((t) => `<span class="tag t-${esc(t)}">${esc(t)}</span>`).join('');
  const words = [tags, n.spoken ? esc(n.spoken) : status,
    n.typed ? (n.hasAudio ? `<span class="typed">${I.keyboard} ${esc(n.typed)}</span>` : esc(n.typed)) : ''].filter(Boolean).join(' ');
  const remind = n.deletedAt ? '' : n.repeat
    ? `<button class="chip rep ${overdue ? 'late' : ''}" data-act="time">${I.repeat} ${esc(shortWhen(n.remindAt || now))}</button>`
    : n.remindAt ? `<button class="chip ${overdue ? 'late' : today ? 'soon' : ''}" data-act="time">${I.clock} ${esc(shortWhen(n.remindAt))}</button>`
    : (n.done ? '' : `<button class="chip ghost" data-act="time" aria-label="Remind me">${I.clockPlus} Remind</button>`);
  const icons = n.deletedAt
    ? `<button data-act="restore" class="go" aria-label="Put back">${I.restore}</button><button data-act="forever" class="del" aria-label="Delete for good">${I.trash}</button>`
    : `${n.hasAudio ? `<button data-act="play" aria-label="Play">${I.play}</button>` : ''}
        <button data-act="share" aria-label="Share">${I.share}</button>
        <button data-act="done" class="${n.done ? '' : 'go'}" aria-label="${n.done ? 'Not done' : 'Done'}">${n.done ? I.undo : I.check}</button>
        <button data-act="more" aria-label="More">${I.more}</button>`;
  const cls = ['note', overdue && 'overdue', today && 'today', n.done && 'is-done', n.pinned && 'pinned', openId === n.id && 'open', justAdded.has(n.id) && 'enter'].filter(Boolean).join(' ');
  return `<article class="${cls}" data-id="${n.id}">
    <div class="swipe-bg"><span class="l">✓ Done</span><span class="r">Snooze / Delete</span></div>
    <div class="body">
      <p class="words" data-act="expand">${words || '<span class="muted">(empty)</span>'} <span class="meta">${n.hasAudio ? I.mic : I.keyboard} ${esc(shortWhen(n.created))}</span></p>
      <div class="row1">${remind}<span class="icons">${icons}</span></div>
    </div>
  </article>`;
}

function matches(n, words) { const t = (noteText(n) + ' ' + (n.tags || []).join(' ')).toLowerCase(); return words.every((w) => t.includes(w)); }

function render() {
  const all = live();
  const todo = all.filter((n) => !n.done), done = all.filter((n) => n.done && !n.archived), arch = all.filter((n) => n.done && n.archived);
  $('#tab-todo').textContent = `To do ${todo.length}`;
  $('#tab-done').textContent = `Done ${done.length}`;
  $('#tab-archive').textContent = `Archive`;
  for (const [id, k] of [['#tab-todo', 'todo'], ['#tab-done', 'done'], ['#tab-archive', 'archive']]) $(id).classList.toggle('on', tab === k);
  $('#battery').hidden = !NATIVE;

  // Tag filter chips (only the tags in use)
  const used = [...new Set(all.flatMap((n) => n.tags || []))];
  if (tagFilter && !used.includes(tagFilter)) tagFilter = '';
  $('#chips').hidden = !used.length;
  $('#chips').innerHTML = used.length ? `<button class="fchip ${tagFilter ? '' : 'on'}" data-tag="">All</button>` + TAGS.filter(([t]) => used.includes(t)).map(([t]) => `<button class="fchip t-${t} ${tagFilter === t ? 'on' : ''}" data-tag="${t}">${t}</button>`).join('') : '';

  const q = $('#search').value.trim().toLowerCase();
  const words = q ? q.split(/\s+/) : [];
  let html = '';
  if (tab === 'trash') {
    const list = notes.filter((n) => n.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
    html = `<div class="ghead">Recently deleted (kept ${TRASH_DAYS} days) <button class="link" data-act-global="back">Back</button></div>` + (list.map(card).join('') || '<p class="empty">Nothing here.</p>');
  } else if (words.length) {
    // Search looks everywhere, archive included
    const list = all.filter((n) => matches(n, words) && (!tagFilter || (n.tags || []).includes(tagFilter))).sort((a, b) => b.created - a.created);
    html = `<div class="ghead">Search results</div>` + (list.map(card).join('') || '<p class="empty">Nothing matches.</p>');
  } else {
    let list = tab === 'todo' ? todo : tab === 'done' ? done : arch;
    if (tagFilter) list = list.filter((n) => (n.tags || []).includes(tagFilter));
    if (tab === 'todo') {
      const now = Date.now();
      for (const [g, label] of GROUPS) {
        const items = list.filter((n) => groupOf(n, now) === g)
          .sort((a, b) => (g === 'notime' || g === 'pinned' ? (a.remindAt || 9e15) - (b.remindAt || 9e15) || b.created - a.created : a.remindAt - b.remindAt));
        if (items.length) html += `<div class="ghead g-${g}"><i class="gdot"></i>${label} <span>${items.length}</span></div>` + items.map(card).join('');
      }
      if (!html) html = '<p class="empty">No notes yet. Tap the big red button and talk, or hold it while you talk.</p>';
    } else {
      list = [...list].sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
      if (tab === 'done' && list.length) html += `<div class="ghead">Done <button class="link" data-act-global="clear">Clear done</button></div>`;
      if (tab === 'archive') html += `<div class="ghead">Archive <span class="muted small">done notes from earlier days</span></div>`;
      html += list.map(card).join('') || `<p class="empty">${tab === 'done' ? 'Nothing done yet.' : 'Nothing archived yet. Turn on the daily clean-up in Settings.'}</p>`;
    }
  }
  flip(() => { $('#list').innerHTML = html; });
  setTimeout(() => justAdded.clear(), 400);
}

// Smooth moves: remember where each note was, re-draw, then slide them from there (FLIP).
function flip(update) {
  const before = new Map($$('#list .note').map((el) => [el.dataset.id, el.getBoundingClientRect().top]));
  update();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const el of $$('#list .note')) {
    const old = before.get(el.dataset.id);
    if (old == null) continue;
    const dy = old - el.getBoundingClientRect().top;
    if (Math.abs(dy) < 2) continue;
    el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}
// Done notes fade and shrink away, deleted ones slide out.
function leave(el, kind) {
  if (!el) return Promise.resolve();
  const h = el.offsetHeight;
  const frames = kind === 'right' ? [{ transform: el.style.transform || 'none', opacity: 1 }, { transform: 'translateX(110%)', opacity: 0 }]
    : kind === 'left' ? [{ transform: el.style.transform || 'none', opacity: 1 }, { transform: 'translateX(-110%)', opacity: 0 }]
    : [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.92)' }];
  return el.animate(frames, { duration: 220, easing: 'ease-in', fill: 'forwards' }).finished
    .then(() => el.animate([{ height: h + 'px', marginBottom: '6px' }, { height: '0px', marginBottom: '0px', padding: 0 }], { duration: 160, fill: 'forwards' }).finished)
    .catch(() => {});
}
function scrollToNote(id) {
  const el = document.querySelector(`.note[data-id="${id}"]`);
  if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
}

// ---------- swipe: right = done, left = snooze / delete ----------
let swipedAt = 0;
function wireSwipe() {
  let s = null;
  const list = $('#list');
  list.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.note');
    if (!el || e.target.closest('button') || el.closest('[data-trash]')) return;
    s = { el, body: $('.body', el), x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId };
  });
  list.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.on) {
      if (Math.abs(dy) > 12) { s = null; return; }           // scrolling
      if (Math.abs(dx) < 14) return;
      s.on = true; s.el.classList.add('swiping'); s.body.setPointerCapture?.(e.pointerId);
    }
    s.dx = dx;
    s.body.style.transform = `translateX(${dx}px)`;
    s.el.classList.toggle('sw-right', dx > 0); s.el.classList.toggle('sw-left', dx < 0);
    s.el.classList.toggle('armed', Math.abs(dx) > 90);
  });
  const end = async () => {
    if (!s) return;
    const { el, body, dx, on } = s; s = null;
    if (!on) return;
    swipedAt = Date.now();
    el.classList.remove('swiping', 'armed');
    const n = notes.find((x) => x.id === el.dataset.id);
    if (n && dx > 90 && !n.deletedAt) {
      buzz('medium');
      if (!n.done && !n.repeat) await leave(el, 'right');
      await markDone(n, !n.done);
      if (!n.repeat) toast(n.done ? 'Done ✓' : 'Back in To do');
      return;
    }
    body.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
    body.style.transform = '';
    el.classList.remove('sw-right', 'sw-left');
    if (n && dx < -90 && !n.deletedAt) { buzz(); openSwipeMenu(n); }
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}
function openSwipeMenu(n) {
  const dlg = $('#swipe-dlg');
  dlg.dataset.id = n.id;
  $('#sw-lunch').textContent = '🍽 After lunch (' + timeOf(new Date(afterLunch())) + ')';
  dlg.showModal();
}

// ---------- menus ----------
function openMore(n) {
  const dlg = $('#more-dlg');
  dlg.dataset.id = n.id;
  $('#more-type').innerHTML = I.keyboard + (n.hasAudio ? (n.typed ? ' Edit typed words' : ' Add typed words') : ' Edit note');
  $('#more-time').innerHTML = n.repeat ? I.repeat + ' Change repeat / reminder' : I.clock + (n.remindAt ? ' Change reminder or repeat' : ' Remind me / repeat');
  $('#more-pin').innerHTML = n.pinned ? I.pinOff + ' Unpin' : I.pin + ' Pin to the top';
  $('#more-archive').hidden = !n.done;
  $('#more-archive').innerHTML = n.archived ? I.unarchive + ' Move back to Done' : I.archive + ' Move to Archive';
  dlg.showModal();
}

// ---------- settings ----------
async function openSettings() {
  const dlg = $('#settings-dlg');
  let info = '';
  if (NATIVE) {
    try {
      const p = await LocalNotifications.checkPermissions();
      const ex = await LocalNotifications.checkExactNotificationSetting();
      const bat = await Transcriber.batteryStatus().catch(() => ({}));
      info = `Notifications: ${p.display === 'granted' ? 'on ✓' : 'OFF'}<br>Exact times (Alarms & reminders): ${ex.exact_alarm === 'granted' ? 'on ✓' : 'OFF, reminders may be late'}<br>Battery saver can pause this app: ${bat.unrestricted ? 'no ✓' : 'yes (tap the button below)'}`;
    } catch {}
  }
  const est = await navigator.storage?.estimate?.().catch(() => null);
  if (est) info += `<br>Space used by notes: ${(est.usage / 1048576).toFixed(1)} MB`;
  info += `<br>Notes: ${live().length}`;
  $('#settings-info').innerHTML = info;
  $('#sound-list').innerHTML = SOUNDS.map(([k, label]) => `<div class="sound"><label><input type="radio" name="sound" value="${k}" ${k === pref.sound ? 'checked' : ''}> ${esc(label)}</label>${k === 'default' ? '' : `<button data-preview="${k}">▶</button>`}</div>`).join('');
  $('#vibrate').checked = pref.vibrate;
  $('#rec-beep').checked = pref.recBeep;
  $('#share-audio').checked = get('shareAudio', 'yes') !== 'no';
  $('#nag').value = String(pref.nag);
  $('#cleanup-on').checked = !!pref.cleanup;
  $('#cleanup-time').value = pref.cleanup || '18:00';
  $('#lunch-time').value = pref.lunch;
  $('#theme').value = pref.theme;
  $('#text-size').value = pref.textSize;
  $('#trash-count').textContent = notes.filter((n) => n.deletedAt).length;
  dlg.showModal();
}
let preview;
function playPreview(key) {
  preview?.pause();
  if (key === 'default') { toast("Use \"Test a reminder\" to hear the phone's normal sound."); return; }
  preview = new Audio('sounds/' + key + '.ogg');
  preview.play().catch(() => {});
}
async function testReminder() {
  if (!NATIVE) return toast('Reminders only work in the phone app.');
  await LocalNotifications.schedule({ notifications: [{ id: 2000000001, channelId: channelId(), sound: soundFile(), title: 'Test reminder', body: 'If you can hear this, reminders work. You can close the app before it rings.', schedule: { at: new Date(Date.now() + 15000), allowWhileIdle: true } }] });
  toast('Test reminder in 15 seconds. Lock the phone if you want.');
}

// ---------- home screen shortcut / widget ----------
// The shortcut and widget open com.eandc.voicenotes://record (start recording) or ://type.
let lastRecordLink = 0;
function handleUrl(url) {
  if (!url) return;
  // The same widget tap can arrive twice (launch link and open event): only start once.
  if (/:\/\/record/.test(url)) { if (Date.now() - lastRecordLink < 3000) return; lastRecordLink = Date.now(); setTimeout(startRecording, 300); }
  else if (/:\/\/type/.test(url)) setTimeout(() => openTyped(null), 300);
}

// ---------- wire up ----------
function wire() {
  // Record: tap to start and tap to stop, or hold while talking and let go.
  const recBtn = $('#rec');
  recBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault(); pressAt = Date.now();
    if (rec) { rec.tapStop = true; stopRecording(); } // stop on the press itself, not on letting go
    else if (starting) stopWhenStarted = true; // tapped again while the mic was still opening
    else startRecording();
  });
  recBtn.addEventListener('pointerup', () => {
    if (!rec) { if (starting && Date.now() - pressAt > 600) stopWhenStarted = true; return; }
    if (rec.tapStop) return; // already stopped on the press
    if (Date.now() - pressAt > 600) stopRecording(); // it was a hold
  });
  recBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  $('#type-new').addEventListener('click', () => openTyped(null));
  $('#type-save').addEventListener('click', saveTyped);
  $('#type-cancel').addEventListener('click', () => $('#type-dlg').close());
  for (const [id, k] of [['#tab-todo', 'todo'], ['#tab-done', 'done'], ['#tab-archive', 'archive']]) $(id).addEventListener('click', () => { tab = k; render(); });
  $('#chips').addEventListener('click', (e) => { const b = e.target.closest('[data-tag]'); if (b) { tagFilter = b.dataset.tag; render(); } });
  $('#search').addEventListener('input', render);
  $('#search-btn').addEventListener('click', () => { const s = $('#search'); s.hidden = !s.hidden; if (!s.hidden) s.focus(); else { s.value = ''; render(); } });
  $('#gear').addEventListener('click', openSettings);
  $('#settings-close').addEventListener('click', () => $('#settings-dlg').close());
  $('#test-reminder').addEventListener('click', testReminder);
  $('#sound-list').addEventListener('click', (e) => { const k = e.target.closest('[data-preview]')?.dataset.preview; if (k) playPreview(k); });
  $('#sound-list').addEventListener('change', async (e) => { if (e.target.name === 'sound') { await changeSound(e.target.value, null); playPreview(e.target.value); } });
  $('#vibrate').addEventListener('change', (e) => changeSound(null, e.target.checked));
  $('#rec-beep').addEventListener('change', (e) => { localStorage.setItem('recBeep', e.target.checked ? 'yes' : 'no'); beep(880); });
  $('#share-audio').addEventListener('change', (e) => localStorage.setItem('shareAudio', e.target.checked ? 'yes' : 'no'));
  $('#nag').addEventListener('change', async (e) => { localStorage.setItem('nag', e.target.value); for (const n of live()) await scheduleReminder(n); });
  const saveCleanup = () => { localStorage.setItem('cleanup', $('#cleanup-on').checked ? $('#cleanup-time').value : ''); localStorage.setItem('lastCleanup', String(Date.now())); };
  $('#cleanup-on').addEventListener('change', saveCleanup);
  $('#cleanup-time').addEventListener('change', saveCleanup);
  $('#lunch-time').addEventListener('change', (e) => localStorage.setItem('lunch', e.target.value || '13:00'));
  $('#theme').addEventListener('change', (e) => { localStorage.setItem('theme', e.target.value); applyLook(); });
  $('#text-size').addEventListener('change', (e) => { localStorage.setItem('textSize', e.target.value); applyLook(); });
  $('#phone-sounds').addEventListener('click', async () => {
    if (!NATIVE) return toast('This works in the phone app.');
    await ensureChannel();
    SoundSettings.openChannel({ channelId: channelId() }).catch((e) => toast(e.message || String(e)));
  });
  $('#exact-settings').addEventListener('click', () => NATIVE && LocalNotifications.changeExactNotificationSetting().catch(() => {}));
  $('#battery').addEventListener('click', () => NATIVE && Transcriber.allowBackground().catch(() => {}));
  $('#export').addEventListener('click', exportAll);
  $('#import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ''; });
  $('#open-trash').addEventListener('click', () => { $('#settings-dlg').close(); tab = 'trash'; render(); });

  $('#more-dlg').addEventListener('click', async (e) => {
    const k = e.target.closest('[data-more]')?.dataset.more; if (!k) return;
    const dlg = $('#more-dlg'); dlg.close();
    const n = notes.find((x) => x.id === dlg.dataset.id); if (!n) return;
    if (k === 'type') openTyped(n);
    else if (k === 'time') openTime(n);
    else if (k === 'tags') openTags(n);
    else if (k === 'pin') { n.pinned = !n.pinned; await save(n); }
    else if (k === 'archive') { n.archived = !n.archived; n.archivedAt = n.archived ? Date.now() : null; await save(n); }
    else if (k === 'delete') { await leave($(`.note[data-id="${n.id}"]`), 'left'); await trashNote(n); }
  });
  $('#swipe-dlg').addEventListener('click', async (e) => {
    const k = e.target.closest('[data-sw]')?.dataset.sw; if (!k) return;
    const dlg = $('#swipe-dlg'); dlg.close();
    const n = notes.find((x) => x.id === dlg.dataset.id); if (!n) return;
    if (k === '10' || k === '60') await snooze(n, Date.now() + Number(k) * 60000);
    else if (k === 'lunch') await snooze(n, afterLunch());
    else if (k === 'tomorrow') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); await snooze(n, +d); }
    else if (k === 'delete') { await leave($(`.note[data-id="${n.id}"]`), 'left'); await trashNote(n); }
  });
  $('#tags-save').addEventListener('click', saveTags);
  $('#tags-cancel').addEventListener('click', () => $('#tags-dlg').close());
  $('#time-dlg').addEventListener('click', (e) => { const k = e.target.closest('[data-pick]')?.dataset.pick; if (k) pickTime(k); });
  $('#toast').addEventListener('click', async (e) => {
    const one = e.target.closest('[data-undo]')?.dataset.undo, many = e.target.closest('[data-undo-many]')?.dataset.undoMany;
    if (one) { const n = notes.find((x) => x.id === one); if (n) await restoreNote(n); $('#toast').hidden = true; }
    if (many) { for (const id of many.split(',')) { const n = notes.find((x) => x.id === id); if (n) { n.deletedAt = null; muteNative(n.id, false); await db.putNote(n); } } render(); $('#toast').hidden = true; }
  });
  $('#list').addEventListener('click', async (e) => {
    if (Date.now() - swipedAt < 400) return; // the end of a swipe, not a tap
    const g = e.target.closest('[data-act-global]');
    if (g) { if (g.dataset.actGlobal === 'clear') clearDone(); else { tab = 'todo'; render(); } return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const el = b.closest('.note');
    const n = notes.find((x) => x.id === el?.dataset.id); if (!n) return;
    const act = b.dataset.act;
    if (act === 'play') play(n, b);
    else if (act === 'expand') { openId = openId === n.id ? null : n.id; el.classList.toggle('open', openId === n.id); }
    else if (act === 'more') openMore(n);
    else if (act === 'share') shareNote(n);
    else if (act === 'time') openTime(n);
    else if (act === 'done') {
      buzz();
      if (!n.done) { b.classList.add('popped'); el.classList.add('glow-done'); await new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280)); }
      if (!n.done && !n.repeat && tab === 'todo') await leave(el, 'fade');
      await markDone(n, !n.done);
      if (!n.repeat) toast(n.done ? 'Done ✓' : 'Back in To do');
    }
    else if (act === 'retry') transcribe(n);
    else if (act === 'restore') { await restoreNote(n); toast('Put back'); }
    else if (act === 'forever') { await leave(el, 'left'); await deleteForever(n); render(); }
  });
  wireSwipe();
  App.addListener('resume', async () => { await takeResults(); await recheckReminders(); await dailyCleanup(); render(); });
  App.addListener('appUrlOpen', (e) => handleUrl(e.url));
  setInterval(() => { dailyCleanup(); render(); }, 60000);
}

// ---------- SELF-UPDATE (phone app only) ----------
// Each merge to main publishes these pages as www-<build>.zip in the GitHub release "web-live"
// (.github/workflows/voice-notes.yml). The app looks at that release when opened or brought back,
// downloads a newer copy in the background (checked against its sha256) and switches to it on the next
// start, so the look and buttons update with no reinstall. Notes are never sent anywhere: this only
// downloads. "minNative" in the release says which APK the pages need: when a change touches the Android
// part (widget, speech engine, plugins), the pages wait until that APK is installed. If an update fails to
// start, the updater goes back to the last copy that worked (notifyAppReady says the page started fine).
const WEB_BUILD = Number(window.VN_WEB_BUILD) || 0;
const UPDATE_INFO_URL = 'https://api.github.com/repos/ogpoopdogg/ogpoopdogg.github.io/releases/tags/web-live';
const UPDATE_EVERY = 10 * 60 * 1000;
let updateCheckedAt = 0, updateBusy = false, updateReady = null, nativeBuild = 0;
async function checkForUpdate() {
  if (!NATIVE || updateBusy || updateReady || Date.now() - updateCheckedAt < UPDATE_EVERY) return;
  updateBusy = true; updateCheckedAt = Date.now();
  try {
    if (!nativeBuild) nativeBuild = Number((await App.getInfo()).build) || 0;
    const res = await fetch(UPDATE_INFO_URL, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) { setUpdateStatus(`Update check failed (${res.status})`); return; }
    const rel = await res.json();
    let info = {};
    try { info = JSON.parse(String(rel.body || '').match(/\{[^}]*\}/)[0]); } catch { return; }
    const build = Number(info.build), minNative = Number(info.minNative) || 0;
    const asset = (rel.assets || []).find((a) => a.name === `www-${build}.zip`);
    if (!asset || !(build > WEB_BUILD) || !/^[0-9a-f]{64}$/.test(info.sha256 || '')) { setUpdateStatus('Up to date'); return; }
    if (nativeBuild < minNative) { setUpdateStatus(`Big update: install app build ${minNative} from the releases page`); return; }
    // Already downloaded? Skip one that failed to start before, so a broken update isn't retried forever.
    const { bundles } = await CapacitorUpdater.list();
    let bundle = (bundles || []).find((b) => b.version === String(build));
    if (bundle && bundle.status === 'error') return;
    if (!bundle || bundle.status !== 'success') bundle = await CapacitorUpdater.download({ url: asset.browser_download_url, version: String(build), checksum: info.sha256 });
    await CapacitorUpdater.next({ id: bundle.id });
    updateReady = bundle;
    setUpdateStatus(`Update ${build} downloaded`);
    // Switch over by itself: right away if he hasn't touched the app since opening it, otherwise the moment
    // he leaves the app (see applyUpdateSoon). Never while recording or with a box open.
    if (!touchedSinceOpen) applyUpdateSoon(0);
  } catch (e) {
    console.warn('Update check failed', e);
    setUpdateStatus('Update check failed: ' + (e.message || e));
  } finally { updateBusy = false; }
}
let touchedSinceOpen = false, applyTimer = null;
function setUpdateStatus(msg) {
  const t = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  localStorage.setItem('updateStatus', `${msg} (${t})`);
  const el = $('#update-note'); if (el) el.textContent = localStorage.getItem('updateStatus');
}
function busyNow() { return rec || starting || [...document.querySelectorAll('dialog')].some((d) => d.open); }
function applyUpdateSoon(delay) {
  if (!updateReady) return;
  clearTimeout(applyTimer);
  applyTimer = setTimeout(async () => {
    if (!updateReady || busyNow()) return; // try again next time he leaves the app
    localStorage.setItem('updateStatus', `Updated to pages build ${updateReady.version}`);
    try { await CapacitorUpdater.set({ id: updateReady.id }); } catch (e) { console.warn('apply update', e); }
  }, delay);
}

async function start() {
  // Swap the plain symbols in the page for line icons.
  for (const el of document.querySelectorAll('[data-icon]')) { const t = el.firstChild; if (t && t.nodeType === 3) t.replaceWith(document.createRange().createContextualFragment(I[el.dataset.icon])); }
  applyLook();
  wire();
  notes = await db.allNotes();
  for (const n of notes) if (!n.tags) n.tags = [];
  await purgeTrash();
  for (const n of live()) if (n.state === 'empty') await dropIfEmpty(n, true);
  render();
  // The pages started fine: keep this copy (otherwise the updater goes back to the last good one).
  if (NATIVE) CapacitorUpdater.notifyAppReady().catch((e) => console.warn('notifyAppReady', e));
  db.keepStorage();
  await setupNotifications();
  await tellNative();
  await recheckReminders();
  await dailyCleanup();
  if (NATIVE) {
    Transcriber.addListener('transcribed', () => takeResults());
    await takeResults();
    for (const n of live()) if (n.hasAudio && ['new', 'transcribing', 'queued'].includes(n.state)) await transcribe(n);
    Transcriber.resume().catch(() => {});
    App.getLaunchUrl().then((r) => handleUrl(r?.url)).catch(() => {});
  }
  // Leaving the app (home button, switching apps, screen off) stops a recording and saves it, and lets go of
  // the microphone so other apps can use it.
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (rec) stopRecording(); else releaseAllMics(); } });
  addEventListener('pagehide', () => { if (rec) stopRecording(); releaseAllMics(); });
  if (NATIVE) {
    // Look for an update when the app opens or comes back, and every 10 minutes while it is open.
    // A downloaded update is switched on 3 seconds after he leaves the app (after a recording is saved).
    document.addEventListener('visibilitychange', () => { if (document.hidden) applyUpdateSoon(3000); else { touchedSinceOpen = false; checkForUpdate(); } });
    addEventListener('pointerdown', () => { touchedSinceOpen = true; }, { capture: true, passive: true });
    setInterval(() => { if (!document.hidden) checkForUpdate(); }, UPDATE_EVERY + 1000);
    checkForUpdate();
    const st = localStorage.getItem('updateStatus'); if (st) $('#update-note').textContent = st;
    App.getInfo().then((i) => { $('#app-version').textContent = `App build ${i.build}, pages build ${WEB_BUILD}`; }).catch(() => {});
  }
  window.__vn = { notes: () => notes, findReminder, dailyCleanup }; // for tests
}
start();
