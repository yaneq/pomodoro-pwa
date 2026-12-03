# Pomodoro PWA

Browser port of the ESP32 Pomodoro (`esp-pomodoro.ino`, Waveshare ESP32-C6-LCD-1.47),
following the logic of [jkPomodoro](https://github.com/yaneq/jkPomodoro).
Static site, no backend, no build step. Installable on a phone (Add to Home Screen).

## Behaviour

- Five concentric stadium rings fill a portrait screen (same 10-unit grid as the LCD).
- Tap to start. One ring lights per 5 min for 20 min, then one turns off per minute from the
  center (minutes 20-25), then the WARP disco runs until you tap.
- Each run picks a random HSL gradient (same scheme code as the firmware, at least 60 deg away
  from the previous run).
- Disco is WARP only: single eased wave, afterglow, center ring held at full color. Constants
  are the firmware's (`kWarp*` in `app.js`).
- Idle: a subtle breathing green half-circle at the left edge (the firmware's BOOT hint).
- Long-press (about 0.9 s) during a run: "Stop the timer?" confirm.
- During a run, tap once to reveal a small "I got distracted" button (it is faintly visible at
  the bottom and ends the run).
- Wall-clock timer saved in localStorage; survives backgrounding, reloads and a closed tab.
- Screen Wake Lock while running. Vibration at start, minute 20 and disco start. WebAudio tones
  (chirp, double beep, small melody) with a speaker toggle (top right).
- `?demo=1`: a whole cycle in 60 s (2.4 s per "minute"), WARP disco after that.
  The background is the LCD slate `#2A313A` (unlit rings `#3A424C`). `?bg=black` uses a black background instead.

## Webhook (optional)

Settings (gear, top left, idle only): webhook URL, "Test webhook", and a switch for reporting
distractions. Nothing is ever sent automatically.

- Tap the disco: with a webhook set, a calm end screen asks **Count it** / **Skip**.
  "Count it" POSTs, "Skip" sends nothing, and an unanswered screen sends nothing (it survives
  reloads). Without a webhook the tap simply ends the disco.
- "I got distracted": ends the run; if the switch is on it POSTs `focused:false`.
- Payload: `{"event":"pomodoro_done","focused":true|false,"started_at":ISO,"finished_at":ISO,"duration_min":25}`
  (+ `elapsed_min` for distractions, `test:true` for the test button, `demo:true` in demo mode).
- Sent with `mode:'cors'` and `application/json`; if that fails (no CORS), retried once as a
  no-cors `text/plain` POST with the same JSON body. Errors are ignored silently.

## Develop

```bash
python3 -m http.server 8000      # then open http://localhost:8000/ in a phone-sized window
python3 -m venv .venv && . .venv/bin/activate && pip install playwright pillow
python -m playwright install chromium
python tools/test.py             # behaviour tests
python tools/shoot.py            # screenshots into previews/
python tools/make_gif.py         # previews/demo.gif
python tools/make_icons.py       # icons/
```

The page exposes a virtual clock for tests (`window.__fakeNow`, `window.__pomodoro.tick()`).
Bump `VERSION` in `sw.js` when you change files (it is network-first, so updates show up online).

## Publish (GitHub Pages)

Push this folder to a repo, then Settings > Pages > Deploy from branch `main` / root.
Use the HTTPS URL (service worker, wake lock and install need HTTPS).
