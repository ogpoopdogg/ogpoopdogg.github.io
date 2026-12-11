import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Share } from '@capacitor/share';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { App } from '@capacitor/app';
import { findReminder } from './when.js';
import * as db from './store.js';

const $ = (s, el = document) => el.querySelector(s);
const NATIVE = Capacitor.isNativePlatform();
const SoundSettings = registerPlugin('SoundSettings');
const Transcriber = registerPlugin('Transcriber'); // native: writes out notes in the background, even with the app closed // native: opens Android's sound picker for the reminders

// ---------- reminder sound (he can change it) ----------
// Android ties a sound to a notification "channel", and a channel's sound can't be changed by the app once made.
// So each choice gets its own channel; switching makes the new one, moves waiting reminders to it, and removes the old.
const SOUNDS = [
  ['default', "Phone's normal sound"], ['chime', 'Chime'], ['bell', 'Bell'], ['beeps', 'Beeps'], ['alarm', 'Alarm (loud, longer)'],
];
const pref = {
  get sound() { return localStorage.getItem('sound') || 'default'; },
  get vibrate() { return localStorage.getItem('vibrate') !== 'no'; },
  get recBeep() { return localStorage.getItem('recBeep') === 'yes'; },
};
const channelId = () => `rem_${pref.sound}_${pref.vibrate ? 'v' : 'q'}`;
const soundFile = () => (pref.sound === 'default' ? undefined : pref.sound + '.ogg');
let notes = [];
let tab = 'todo';
let openId = null; // note whose details are open

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function nextNotifId() {
  const n = (Number(localStorage.getItem('nid')) || 0) % 2000000000 + 1;
  localStorage.setItem('nid', n);
  return n;
}
function noteText(n) { return [n.spoken, n.typed].filter(Boolean).join('\n'); }
function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
function whenLabel(ms) {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay(d, now)) return 'Today ' + time;
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  if (sameDay(d, tom)) return 'Tomorrow ' + time;
  const yes = new Date(now); yes.setDate(now.getDate() - 1);
  if (sameDay(d, yes)) return 'Yesterday ' + time;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + time;
}
function toLocalInput(ms) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

// ---------- reminders (phone notifications) ----------
async function setupNotifications() {
  if (!NATIVE) return;
  try {
    await ensureChannel();
    await LocalNotifications.registerActionTypes({
      types: [{ id: 'note', actions: [{ id: 'done', title: 'Done' }, { id: 'snooze', title: 'In 10 min' }] }],
    });
    await LocalNotifications.addListener('localNotificationActionPerformed', async (e) => {
      const id = e.notification?.extra?.noteId;
      const n = notes.find((x) => x.id === id);
      if (!n) return;
      if (e.actionId === 'done') { await markDone(n, true); toast('Marked done'); }
      else if (e.actionId === 'snooze') { await setReminder(n, Date.now() + 10 * 60000, true); toast('Reminding again in 10 minutes'); }
      else { tab = n.done ? 'done' : 'todo'; openId = n.id; render(); scrollToNote(n.id); }
    });
    const p = await LocalNotifications.checkPermissions();
    if (p.display !== 'granted') await LocalNotifications.requestPermissions();
  } catch (e) { console.warn('notifications', e); }
}

async function ensureChannel() {
  if (!NATIVE) return;
  const id = channelId();
  const label = SOUNDS.find(([k]) => k === pref.sound)?.[1] || 'Phone sound';
  await LocalNotifications.createChannel({
    id, name: 'Reminders (' + label + ')', description: 'Your note reminders',
    importance: 5, visibility: 1, vibration: pref.vibrate, lights: true, sound: soundFile(),
  });
  const { channels } = await LocalNotifications.listChannels();
  for (const c of channels) if ((c.id.startsWith('rem_') || c.id === 'reminders') && c.id !== id) await LocalNotifications.deleteChannel({ id: c.id }).catch(() => {});
}

async function changeSound(key, vibrate) {
  if (key != null) localStorage.setItem('sound', key);
  if (vibrate != null) localStorage.setItem('vibrate', vibrate ? 'yes' : 'no');
  if (!NATIVE) return;
  await ensureChannel();
  await tellNative();
  for (const n of notes) if (!n.done && n.remindAt > Date.now()) await scheduleReminder(n); // move them to the new sound
}

let preview;
function playPreview(key) {
  preview?.pause();
  if (key === 'default') { toast("Use \"Test a reminder\" to hear the phone's normal sound."); return; }
  preview = new Audio('sounds/' + key + '.ogg');
  preview.play().catch(() => {});
}

// Short beep when recording starts / stops (if turned on)
function beep(freq) {
  if (!pref.recBeep) return;
  try {
    const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq; g.gain.setValueAtTime(0.25, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.2); o.onended = () => ctx.close();
  } catch {}
}

// Closed-app reminders use the same sound as the app's own.
function tellNative() {
  return NATIVE ? Transcriber.setConfig({ channelId: channelId(), sound: soundFile() || '', vibrate: pref.vibrate }).catch(() => {}) : null;
}

async function cancelReminder(n) {
  if (!NATIVE || !n.nid) return;
  try { await LocalNotifications.cancel({ notifications: [{ id: n.nid }] }); } catch {}
}

async function scheduleReminder(n) {
  await cancelReminder(n);
  if (!NATIVE || !n.remindAt || n.done || n.remindAt <= Date.now()) return;
  if (!n.nid) n.nid = nextNotifId();
  const body = noteText(n) || 'Voice note';
  try {
    const res = await LocalNotifications.schedule({
      notifications: [{
        id: n.nid, channelId: channelId(), sound: soundFile(), actionTypeId: 'note',
        title: 'Reminder', body: body.length > 300 ? body.slice(0, 297) + '...' : body,
        largeBody: body, schedule: { at: new Date(n.remindAt), allowWhileIdle: true },
        extra: { noteId: n.id }, foreground: true,
      }],
    });
    if (res?.warning) toast('Reminder set, but it may be a few minutes late. Turn on "Alarms & reminders" in Settings.');
  } catch (e) { toast('Could not set the reminder: ' + (e.message || e)); }
}

async function setReminder(n, ms, byHand) {
  n.remindAt = ms || null;
  if (byHand) n.timeByHand = true;
  await scheduleReminder(n);
  await save(n);
}

// After the words change, look for a time in them (unless he set the time by hand).
async function autoReminder(n, ref = new Date()) {
  if (n.timeByHand || n.done) return;
  const found = findReminder(noteText(n), ref);
  const ms = found ? found.at.getTime() : null;
  if (ms === n.remindAt) return;
  n.whenWords = found?.text || '';
  await setReminder(n, ms, false);
  if (found) toast((ms > Date.now() ? 'Reminder set: ' : 'Reminder was due: ') + whenLabel(ms));
}

// Make sure every open reminder is really scheduled (for example after an update).
async function recheckReminders() {
  if (!NATIVE) return;
  try {
    const { notifications } = await LocalNotifications.getPending();
    const pending = new Set(notifications.map((x) => x.id));
    for (const n of notes) if (!n.done && n.remindAt > Date.now() && !pending.has(n.nid)) await scheduleReminder(n), await db.putNote(n);
  } catch (e) { console.warn(e); }
}

async function markDone(n, done) {
  n.done = done; n.doneAt = done ? Date.now() : null;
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
// The recording is saved as a file and handed to the phone's background note writer (TranscribeService).
// It keeps going after the app is closed or swiped away, and sets a reminder by itself if a time is said.
// When the app is open (or opens again) it picks up the finished words here.
function cleanText(t) {
  return String(t || '').replace(/\[(BLANK_AUDIO|MUSIC|NOISE|INAUDIBLE|SOUND)[^\]]*\]|\((silence|music|noise|inaudible)[^)]*\)/gi, '').replace(/\s+/g, ' ').trim();
}
const extOf = (type) => (String(type).includes('mp4') ? 'm4a' : String(type).includes('ogg') ? 'ogg' : 'webm');
const blobToBase64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

async function recordingFile(n, blob) {
  const path = `rec/${n.id}.${extOf(n.mime || blob?.type)}`;
  try { return (await Filesystem.stat({ path, directory: Directory.Data })).uri; } catch {} // already saved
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
  } catch (e) {
    n.state = 'failed'; n.error = String(e.message || e); await save(n);
  }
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
      const n = notes.find((x) => x.id === r.id);
      if (!n || n.state === 'ready' || n.state === 'empty') continue;
      if (r.error) { n.state = 'failed'; n.error = r.error; await save(n); continue; }
      n.spoken = cleanText(r.text);
      n.state = n.spoken ? 'ready' : 'empty';
      await save(n);
      // The app's own reminder (with Done / In 10 min buttons) takes over from the closed-app one.
      await Transcriber.cancelAlarm({ id: n.id }).catch(() => {});
      await autoReminder(n, new Date(n.created));
    }
    if (ids.length) await Transcriber.ack({ ids });
  } catch (e) { console.warn('results', e); } finally { taking = false; }
}

// ---------- recording ----------
let rec = null;
async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e) {
    toast('The app needs the microphone. Allow it in Settings > Apps > Voice Notes > Permissions.');
    return;
  }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
  const chunks = [];
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec = { mr, stream, chunks, start: Date.now(), timer: setInterval(tick, 250) };
  mr.onstop = () => finishRecording(chunks, mr.mimeType, Date.now() - rec.start);
  mr.start(1000);
  document.body.classList.add('recording');
  tick();
  beep(880);
  navigator.vibrate?.(40);
}
function tick() {
  if (!rec) return;
  const s = Math.floor((Date.now() - rec.start) / 1000);
  $('#rec-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (s >= 600) stopRecording(); // 10 minutes max
}
function stopRecording() {
  if (!rec) return;
  clearInterval(rec.timer);
  rec.mr.stop();
  rec.stream.getTracks().forEach((t) => t.stop());
  document.body.classList.remove('recording');
  beep(520);
  navigator.vibrate?.([30, 40, 30]);
}
async function finishRecording(chunks, mime, ms) {
  const r = rec; rec = null;
  if (ms < 700) { toast('Too short. Tap once to start, talk, then tap again to stop.'); return; }
  const blob = new Blob(chunks, { type: mime || 'audio/webm' });
  const n = { id: newId(), created: Date.now(), spoken: '', typed: '', state: 'queued', hasAudio: true, mime: blob.type, seconds: Math.round(ms / 1000), remindAt: null, done: false };
  n.state = 'queued';
  await db.putAudio(n.id, blob);
  await save(n);
  transcribe(n, blob);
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
    if (!n.hasAudio && !text) return removeNote(n, true);
    await save(n); await autoReminder(n);
  } else if (text) {
    const n = { id: newId(), created: Date.now(), spoken: '', typed: text, state: 'ready', hasAudio: false, remindAt: null, done: false };
    await save(n); await autoReminder(n);
  }
}

// ---------- reminder time picker ----------
function openTime(n) {
  const dlg = $('#time-dlg');
  dlg.dataset.id = n.id;
  const def = n.remindAt || Date.now() + 60 * 60000;
  $('#time-box').value = toLocalInput(def);
  $('#time-clear').hidden = !n.remindAt;
  dlg.showModal();
}
async function pickTime(kind) {
  const dlg = $('#time-dlg');
  const n = notes.find((x) => x.id === dlg.dataset.id);
  if (!n) return dlg.close();
  let ms = null;
  if (kind === 'clear') ms = null;
  else if (kind === 'set') {
    ms = new Date($('#time-box').value).getTime();
    if (!ms || ms <= Date.now()) { toast('Pick a time that is still to come.'); return; }
  } else if (kind === 'tomorrow') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); ms = d.getTime(); }
  else ms = Date.now() + Number(kind) * 60000;
  dlg.close();
  if (n.done && ms) n.done = false;
  await setReminder(n, ms, true);
  toast(ms ? 'Reminder set: ' + whenLabel(ms) : 'Reminder removed');
}

// ---------- share ----------
async function shareNote(n) {
  const lines = [noteText(n) || '(voice note)'];
  if (n.remindAt) lines.push('Reminder: ' + whenLabel(n.remindAt));
  const text = lines.join('\n');
  let files;
  if (NATIVE && n.hasAudio && $('#share-audio').checked) {
    try {
      const blob = await db.getAudio(n.id);
      const ext = (blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm');
      const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(blob); });
      const f = await Filesystem.writeFile({ path: `voice-note-${n.id}.${ext}`, data, directory: Directory.Cache });
      files = [f.uri];
    } catch (e) { console.warn('audio share', e); }
  }
  try {
    if (NATIVE) await Share.share({ title: 'Note', text, files, dialogTitle: 'Share note' });
    else if (navigator.share) await navigator.share({ title: 'Note', text });
    else { await navigator.clipboard.writeText(text); toast('Copied'); }
  } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('Could not share: ' + (e.message || e)); }
}

// ---------- delete ----------
let undo = null;
async function removeNote(n, quiet) {
  await cancelReminder(n);
  if (NATIVE) {
    Transcriber.cancelAlarm({ id: n.id }).catch(() => {});
    if (n.hasAudio) Filesystem.deleteFile({ path: `rec/${n.id}.${extOf(n.mime)}`, directory: Directory.Data }).catch(() => {});
  }
  const audio = n.hasAudio ? await db.getAudio(n.id) : null;
  await db.deleteNote(n.id);
  notes = notes.filter((x) => x.id !== n.id);
  render();
  if (quiet) return;
  undo = { n, audio };
  const t = $('#toast');
  t.innerHTML = 'Note deleted. <button id="undo">Undo</button>';
  t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; undo = null; }, 6000);
}
async function undoDelete() {
  if (!undo) return;
  const { n, audio } = undo; undo = null;
  if (audio) await db.putAudio(n.id, audio);
  await scheduleReminder(n);
  await save(n);
  $('#toast').hidden = true;
}

// ---------- playing ----------
let player = null;
async function play(n, btn) {
  if (player) { player.a.pause(); URL.revokeObjectURL(player.url); const same = player.id === n.id; player.btn.textContent = '▶'; player = null; if (same) return; }
  const blob = await db.getAudio(n.id);
  if (!blob) return toast('No recording for this note');
  const url = URL.createObjectURL(blob);
  const a = new Audio(url);
  player = { a, url, id: n.id, btn };
  btn.textContent = '■';
  a.onended = () => { btn.textContent = '▶'; URL.revokeObjectURL(url); player = null; };
  a.play().catch((e) => toast('Could not play: ' + e.message));
}

// ---------- screen ----------
function sortNotes(list) {
  const now = Date.now();
  if (tab === 'done') return list.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  // Overdue first, then upcoming reminders soonest first, then the rest newest first
  const rank = (n) => (n.remindAt && n.remindAt <= now ? 0 : n.remindAt ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? a.remindAt - b.remindAt : b.created - a.created));
}

function shortWhen(ms) {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay(d, now)) return time;
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  if (sameDay(d, tom)) return 'Tmrw ' + time;
  const yes = new Date(now); yes.setDate(now.getDate() - 1);
  if (sameDay(d, yes)) return 'Yest ' + time;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + (Math.abs(d - now) < 6 * 864e5 ? ' ' + time : '');
}

// One note = the words (up to 3 lines, tap to see all) and one row: when it was made, its reminder, and buttons.
function card(n) {
  const overdue = !n.done && n.remindAt && n.remindAt <= Date.now();
  const status = n.state === 'queued' || n.state === 'new' || n.state === 'transcribing' ? '<span class="muted">Writing out the words…</span>'
    : n.state === 'failed' ? `<span class="warn">Couldn't write it out.</span> <button class="link" data-act="retry">Try again</button>`
    : n.state === 'empty' ? '<span class="muted">No words heard. Tap ▶ to listen.</span>' : '';
  const words = [n.spoken ? esc(n.spoken) : status, n.typed ? (n.hasAudio ? `<span class="typed">✏️ ${esc(n.typed)}</span>` : esc(n.typed)) : ''].filter(Boolean).join(' ');
  const remind = n.remindAt
    ? `<button class="chip ${overdue ? 'late' : ''}" data-act="time">⏰ ${esc(shortWhen(n.remindAt))}</button>`
    : (n.done ? '' : '<button class="chip ghost" data-act="time" aria-label="Remind me">⏰ +</button>');
  return `<article class="note ${overdue ? 'overdue' : ''} ${n.done ? 'is-done' : ''} ${openId === n.id ? 'open' : ''}" data-id="${n.id}">
    <p class="words" data-act="expand">${words || '<span class="muted">(empty)</span>'}</p>
    <div class="row1">
      <span class="meta">${n.hasAudio ? '🎤' : '✏️'} ${esc(shortWhen(n.created))}</span>${remind}
      <span class="icons">
        ${n.hasAudio ? '<button data-act="play" aria-label="Play">▶</button>' : ''}
        <button data-act="share" aria-label="Share">↗</button>
        <button data-act="done" class="${n.done ? '' : 'go'}" aria-label="${n.done ? 'Not done' : 'Done'}">${n.done ? '↺' : '✓'}</button>
        <button data-act="more" aria-label="More">⋯</button>
      </span>
    </div>
  </article>`;
}

function render() {
  const todo = notes.filter((n) => !n.done), done = notes.filter((n) => n.done);
  $('#tab-todo').textContent = `To do (${todo.length})`;
  $('#tab-done').textContent = `Done (${done.length})`;
  $('#battery').hidden = !NATIVE;
  $('#tab-todo').classList.toggle('on', tab === 'todo');
  $('#tab-done').classList.toggle('on', tab === 'done');
  const q = $('#search').value.trim().toLowerCase();
  let list = tab === 'todo' ? todo : done;
  if (q) list = list.filter((n) => q.split(/\s+/).every((w) => noteText(n).toLowerCase().includes(w)));
  list = sortNotes([...list]);
  $('#list').innerHTML = list.length ? list.map(card).join('')
    : `<p class="empty">${q ? 'Nothing matches.' : tab === 'todo' ? 'No notes yet. Tap the big red button and talk.' : 'Nothing done yet.'}</p>`;
}
function scrollToNote(id) {
  const el = document.querySelector(`[data-id="${id}"]`);
  if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
}

// ---------- more menu (the less-used buttons) ----------
function openMore(n) {
  const dlg = $('#more-dlg');
  dlg.dataset.id = n.id;
  $('#more-type').textContent = n.hasAudio ? (n.typed ? '✏️ Edit typed words' : '✏️ Add typed words') : '✏️ Edit note';
  $('#more-time').textContent = n.remindAt ? '⏰ Change reminder' : '⏰ Remind me';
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
  info += `<br>Notes: ${notes.length}`;
  $('#settings-info').innerHTML = info;
  $('#sound-list').innerHTML = SOUNDS.map(([k, label]) => `<div class="sound"><label><input type="radio" name="sound" value="${k}" ${k === pref.sound ? 'checked' : ''}> ${esc(label)}</label>${k === 'default' ? '' : `<button data-preview="${k}">▶</button>`}</div>`).join('');
  $('#vibrate').checked = pref.vibrate;
  $('#rec-beep').checked = pref.recBeep;
  dlg.showModal();
}
async function testReminder() {
  if (!NATIVE) return toast('Reminders only work in the phone app.');
  await LocalNotifications.schedule({ notifications: [{ id: 2000000001, channelId: channelId(), sound: soundFile(), title: 'Test reminder', body: 'If you can hear this, reminders work. You can close the app before it rings.', schedule: { at: new Date(Date.now() + 15000), allowWhileIdle: true } }] });
  toast('Test reminder in 15 seconds. Lock the phone if you want.');
}

// ---------- wire up ----------
function wire() {
  $('#rec').addEventListener('click', () => (rec ? stopRecording() : startRecording()));
  $('#type-new').addEventListener('click', () => openTyped(null));
  $('#type-save').addEventListener('click', saveTyped);
  $('#type-cancel').addEventListener('click', () => $('#type-dlg').close());
  $('#tab-todo').addEventListener('click', () => { tab = 'todo'; render(); });
  $('#tab-done').addEventListener('click', () => { tab = 'done'; render(); });
  $('#search').addEventListener('input', render);
  $('#gear').addEventListener('click', openSettings);
  $('#settings-close').addEventListener('click', () => $('#settings-dlg').close());
  $('#test-reminder').addEventListener('click', testReminder);
  $('#sound-list').addEventListener('click', (e) => { const k = e.target.dataset.preview; if (k) playPreview(k); });
  $('#sound-list').addEventListener('change', async (e) => { if (e.target.name === 'sound') { await changeSound(e.target.value, null); playPreview(e.target.value); } });
  $('#vibrate').addEventListener('change', (e) => changeSound(null, e.target.checked));
  $('#rec-beep').addEventListener('change', (e) => { localStorage.setItem('recBeep', e.target.checked ? 'yes' : 'no'); beep(880); });
  $('#phone-sounds').addEventListener('click', async () => {
    if (!NATIVE) return toast('This works in the phone app.');
    await ensureChannel();
    SoundSettings.openChannel({ channelId: channelId() }).catch((e) => toast(e.message || String(e)));
  });
  $('#share-audio').checked = localStorage.getItem('shareAudio') !== 'no';
  $('#share-audio').addEventListener('change', (e) => localStorage.setItem('shareAudio', e.target.checked ? 'yes' : 'no'));
  $('#exact-settings').addEventListener('click', () => NATIVE && LocalNotifications.changeExactNotificationSetting().catch(() => {}));
  $('#more-dlg').addEventListener('click', (e) => {
    const k = e.target.dataset.more; if (!k) return;
    const dlg = $('#more-dlg'); dlg.close();
    const n = notes.find((x) => x.id === dlg.dataset.id); if (!n) return;
    if (k === 'type') openTyped(n); else if (k === 'time') openTime(n); else if (k === 'delete') removeNote(n);
  });
  $('#search-btn').addEventListener('click', () => { const s = $('#search'); s.hidden = !s.hidden; if (!s.hidden) s.focus(); else { s.value = ''; render(); } });
  $('#battery').addEventListener('click', () => NATIVE && Transcriber.allowBackground().catch(() => {}));
  $('#time-dlg').addEventListener('click', (e) => { const k = e.target.dataset.pick; if (k) pickTime(k); });
  $('#toast').addEventListener('click', (e) => { if (e.target.id === 'undo') undoDelete(); });
  $('#list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const n = notes.find((x) => x.id === b.closest('.note').dataset.id); if (!n) return;
    const act = b.dataset.act;
    if (act === 'play') play(n, b);
    else if (act === 'type') openTyped(n);
    else if (act === 'expand') { openId = openId === n.id ? null : n.id; b.closest('.note').classList.toggle('open', openId === n.id); }
    else if (act === 'more') openMore(n);
    else if (act === 'share') shareNote(n);
    else if (act === 'time') openTime(n);
    else if (act === 'done') { await markDone(n, !n.done); toast(n.done ? 'Done ✓' : 'Back in To do'); }
    else if (act === 'delete') removeNote(n);
    else if (act === 'retry') transcribe(n);
  });
  App.addListener('resume', () => { takeResults(); render(); });
  setInterval(render, 60000); // keep "overdue" up to date
}

async function start() {
  wire();
  notes = await db.allNotes();
  render();
  db.keepStorage();
  await setupNotifications();
  await tellNative();
  await recheckReminders();
  if (NATIVE) {
    Transcriber.addListener('transcribed', () => takeResults());
    await takeResults();
    // Anything not written out yet (old app version, or the phone stopped halfway) goes to the writer again
    for (const n of notes) if (n.hasAudio && ['new', 'transcribing', 'queued'].includes(n.state)) await transcribe(n);
    Transcriber.resume().catch(() => {});
  }
  window.__vn = { notes: () => notes, findReminder }; // for tests
}
start();
