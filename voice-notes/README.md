# Voice Notes

A small Android app for a busy dispatcher: tap the big red button, say what you need to remember, tap again.

- **Voice notes**: one big Record button. Recordings are kept on the phone.
- **Words written out on the phone, even after the app is closed**: the free Whisper speech model (base.en, 5-bit, about 57 MB) runs on the phone with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) inside a background "foreground service" (`TranscribeService`). Android keeps it running after the app is closed or swiped away, with a small "Writing out your note…" notice. The voice is never sent anywhere, so there is nothing to delete afterwards and nothing to pay for. If the phone stops it anyway (switched off, Force stop, a strict battery saver), the recording is safe and is written out the next time the app opens.
- **Closed-app reminders**: the background writer also looks for a time (`TimeFinder.java`, a simpler copy of `src/when.js`) and sets the reminder itself. When the app opens it re-reads the note with its full rules and takes the reminder over.
- **Reminders by themselves**: if the note says a time ("at 3", "in 20 minutes", "tomorrow morning", "Friday at 2"), a reminder is set. It rings with the phone's normal notification sound even when the app is closed. Times can be set or changed by hand (In 10 min, In 1 hour, Tomorrow 8 AM, or any day and time).
- **Typed notes**: type a note, or add typed words to a voice note.
- **Reminder sound he can change**: Settings has Phone's normal sound, Chime, Bell, Beeps or Alarm (each with a play button), "Pick any sound on the phone" (opens Android's own sound picker for the reminders), vibrate on/off, and an optional beep when recording starts and stops.
- **Share** button on every note (words, and the recording if wanted) through Android's normal share menu.
- **To do / Done** lists, overdue reminders in red at the top, search. Compact notes: the words (3 lines, tap for all) and one row with the time, reminder, Play, Share, Done and a ⋯ menu (typed words, reminder, delete).

## Extras

- **Organizing**: To do is grouped Pinned / Overdue / Today / Later / No time set. Pin a note from the ⋯ menu. Tags (Urgent, Driver, Customer, Pickup, Delivery, Truck, Billing, Office) are suggested from the words and can be changed; filter chips at the top. Done tab has "Clear done" (to Recently deleted, kept 7 days). Optional daily clean-up time moves done notes to the Archive (still found by search). The clean-up runs when the app is open or next opened after that time.
- **Reminders**: notification buttons ✓ Done / 10 min / 1 hour (Android shows at most three buttons). Swipe left for 10 min, 1 hour, After lunch (time set in Settings), Tomorrow 8 AM or Delete. Repeats ("every weekday at 8", or pick days and a time). Optional "keep reminding every N minutes until done" (up to 6 more times).
- **Speed**: hold the Record button while talking and let go, or tap to start and tap to stop. Long-press the app icon for "Record a note" / "Type a note" shortcuts, or add the "Voice Notes: Record" widget to the home screen.
- **Look**: animations, swipe right = done, swipe left = snooze / delete, Dark / Light / High contrast, three text sizes, a live wave line and a buzz when recording starts and stops, coloured edges (red overdue, amber today, blue pinned).
- **Keep a copy**: Settings > Save all notes to a file (JSON with the recordings) through the share menu; "Bring notes back from a file" adds them again.

## Privacy

- Notes and recordings live only in the app's own storage on the phone (IndexedDB). No database, no server, no account.
- Android cloud backup and phone-to-phone transfer are turned off for this app, so notes are not copied to Google.
- Uninstalling the app deletes every note.

## Time rules (src/when.js)

Free, local rules on top of [chrono-node](https://github.com/wanasit/chrono):
"at 3" with no am/pm means 3 PM for 1 to 7, as said for 8 to 12. A day with no time means 8 AM.
Morning 8 AM, noon 12, afternoon 1 PM, evening 6 PM, tonight 7 PM. A time already gone today means tomorrow.
Phone numbers, addresses, amounts and plain counts are not taken as times. Tests: `npm test`.

## Build

GitHub Actions (`.github/workflows/voice-notes.yml` at the top of this repo) gets whisper.cpp and the model (`scripts/get-whisper.sh`),
checks the time rules (JS and Java), runs a speech check with the same engine bridge and model on the build computer
(`test/host-speech-check.sh`), and builds the APK. Add the repo secret `ANDROID_KEYSTORE_PASSWORD` (16+ characters) and run the workflow once by hand
on `main` to make the signing key; after that every build installs over the last one and keeps the notes.

Local: `npm ci && ./scripts/get-whisper.sh && npm run build && npx cap sync android`.
