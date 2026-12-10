# Voice Notes

A small Android app for a busy dispatcher: tap the big red button, say what you need to remember, tap again.

- **Voice notes**: one big Record button. Recordings are kept on the phone.
- **Words written out on the phone**: the free Whisper speech model (base.en, about 77 MB) is packed inside the app and runs on the phone. The voice is never sent anywhere, so there is nothing to delete afterwards and nothing to pay for.
- **Reminders by themselves**: if the note says a time ("at 3", "in 20 minutes", "tomorrow morning", "Friday at 2"), a reminder is set. It rings with the phone's normal notification sound even when the app is closed. Times can be set or changed by hand (In 10 min, In 1 hour, Tomorrow 8 AM, or any day and time).
- **Typed notes**: type a note, or add typed words to a voice note.
- **Reminder sound he can change**: Settings has Phone's normal sound, Chime, Bell, Beeps or Alarm (each with a play button), "Pick any sound on the phone" (opens Android's own sound picker for the reminders), vibrate on/off, and an optional beep when recording starts and stops.
- **Share** button on every note (words, and the recording if wanted) through Android's normal share menu.
- **To do / Done** lists, overdue reminders in red at the top, search.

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

GitHub Actions (`.github/workflows/voice-notes.yml` at the top of this repo) downloads the model, checks in Chromium that it writes out words,
and builds the APK. Add the repo secret `ANDROID_KEYSTORE_PASSWORD` (16+ characters) and run the workflow once by hand
on `main` to make the signing key; after that every build installs over the last one and keeps the notes.

Local: `npm ci && ./scripts/get-model.sh && npm run build && npx cap sync android`.
