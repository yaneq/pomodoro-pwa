// Pomodoro PWA: browser port of esp-pomodoro.ino (Waveshare ESP32-C6-LCD-1.47).
// Constants and maths mirror the firmware; names are kept (kWarp*, etc.) so the
// two can be diffed. Only the WARP disco is ported.
(() => {
'use strict';

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';
const BLACK_BG = params.get('bg') === 'black';

const kIntervalCount = 5;
const kMinutesPerInterval = 5;
// Firmware demo uses 1 s per "minute" (25 s cycle). Here 2.4 s/min = 60 s cycle.
const kMinuteMs = DEMO ? 2400 : 60000;
const kWorkMs = kIntervalCount * kMinutesPerInterval * kMinuteMs;
const kCountUpMs = (kIntervalCount - 1) * kMinutesPerInterval * kMinuteMs;
const kLongPressMs = 900;             // firmware: 1500 ms BOOT hold
const kBreathePeriodMs = 2200;
const kRingFadeMs = 350;              // PWA addition: soft change between work-phase steps
const kLiveWindowMs = 10000;          // only fire alerts for events that just happened

// ---------------------------------------------------------------------------
// WARP (identical to firmware constants)
// ---------------------------------------------------------------------------
const kWarpRest = 0.14;
const kWarpEaseK = 2.0;
const kWarpPulseMs = 600;
const kWarpRiseFrac = 0.60;
const kWarpStartMs = [0, 250, 430, 560, 650];   // gaps 250/180/130/90
const kWarpLoopMs = 900;                         // 650 + 250 loop gap
const kWarpLayers = 1;
const kWarpLayerOffset = 0.5;
const kWarpAfterglowMs = 250;
const kWarpRiseMs = kWarpPulseMs * kWarpRiseFrac;

// ---------------------------------------------------------------------------
// Colors (firmware: COL_BG / COL_UNLIT / COL_HINT)
// ---------------------------------------------------------------------------
const COL_BG = BLACK_BG ? [0, 0, 0] : [0x2A, 0x31, 0x3A];
const COL_UNLIT = [0x3A, 0x42, 0x4C];
const COL_HINT = [0x42, 0xCB, 0x6F];

const kRefH = [3.94736842, 15.18987342, 25.30120482, 34.49101796, 43.57142857];
const kRefS = [0.80851064, 0.84042553, 0.89247312, 0.93296089, 0.96551724];
const kHueSpan = 39.62406015;
const kMinHueSep = 60;
const kL0 = 0.54, kL1 = 0.73;
const kBlueSpanBoost = 0.55, kBlueLExtra = 0.04;

const wrapHue = (h) => { h = h % 360; return h < 0 ? h + 360 : h; };
const hueDist = (a, b) => { let d = Math.abs(wrapHue(a) - wrapHue(b)); return d > 180 ? 360 - d : d; };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp8 = (a, b, t) => (t <= 0 ? a : t >= 1 ? b : Math.round(a + (b - a) * t));

function hslToRgb(h, s, l) {
  h = wrapHue(h); s = clamp01(s); l = clamp01(l);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = l - c * 0.5;
  let r, g, b;
  if (hp < 1) { r = c; g = x; b = 0; }
  else if (hp < 2) { r = x; g = c; b = 0; }
  else if (hp < 3) { r = 0; g = c; b = x; }
  else if (hp < 4) { r = 0; g = x; b = c; }
  else if (hp < 5) { r = x; g = 0; b = c; }
  else { r = c; g = 0; b = x; }
  const q = (v) => Math.min(255, Math.max(0, Math.round((v + m) * 255)));
  return [q(r), q(g), q(b)];
}

function adjustMuddy(s, h) {
  h = wrapHue(h);
  const peak = 78, width = 28;
  let d = h - peak;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  if (Math.abs(d) >= width) return s;
  const muddy = 0.5 * (1 + Math.cos(d / width * Math.PI));
  return Math.min(0.98, s + 0.08 * muddy);
}

function blueContrast(h) {
  h = wrapHue(h);
  const peak = 220, width = 45;
  let d = h - peak;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  if (Math.abs(d) >= width) return 0;
  return 0.5 * (1 + Math.cos(d / width * Math.PI));
}

function fillScheme(startHue, dir) {
  let maxBlue = 0;
  for (let i = 0; i < kIntervalCount; i++) {
    const t = (kRefH[i] - kRefH[0]) / kHueSpan;
    maxBlue = Math.max(maxBlue, blueContrast(startHue + dir * t * kHueSpan));
  }
  const span = kHueSpan * (1 + kBlueSpanBoost * maxBlue);
  const l0 = kL0 - kBlueLExtra * maxBlue;
  const l1 = kL1 + kBlueLExtra * maxBlue;
  const out = [];
  for (let i = 0; i < kIntervalCount; i++) {
    const t = (kRefH[i] - kRefH[0]) / kHueSpan;
    const h = startHue + dir * t * span;
    let s = kRefS[i];
    const l = l0 + (l1 - l0) * i / (kIntervalCount - 1);
    s = adjustMuddy(s, h);
    out.push(hslToRgb(h, s, l));
  }
  return out;
}

const rnd = () => {
  if (window.crypto && crypto.getRandomValues) {
    const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296;
  }
  return Math.random();
};

function pickRunScheme(lastStartHue) {
  let start = Math.floor(rnd() * 36000) / 100;
  let dir = rnd() < 0.5 ? 1 : -1;
  if (lastStartHue >= 0) {
    let guard = 0, best = start, bestDist = hueDist(start, lastStartHue);
    while (hueDist(start, lastStartHue) < kMinHueSep && guard < 24) {
      start = Math.floor(rnd() * 36000) / 100;
      const d = hueDist(start, lastStartHue);
      if (d > bestDist) { bestDist = d; best = start; }
      guard++;
    }
    if (hueDist(start, lastStartHue) < kMinHueSep) start = best;
    dir = rnd() < 0.5 ? 1 : -1;
  }
  return { start, dir };
}

// ---------------------------------------------------------------------------
// State + persistence (wall clock)
// ---------------------------------------------------------------------------
const KEY = 'pomodoro.v1' + (DEMO ? '.demo' : '');
const KEY_LAST = 'pomodoro.lastHue';
const KEY_MUTE = 'pomodoro.muted';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

let run = null;           // { startedAt, start, dir }
let palette = null;       // 5 x [r,g,b]
let muted = store.get(KEY_MUTE) === '1';

function loadRun() {
  try {
    const r = JSON.parse(store.get(KEY) || 'null');
    if (r && typeof r.startedAt === 'number' && typeof r.start === 'number') return r;
  } catch (e) {}
  return null;
}
function setRun(r) {
  run = r;
  if (r) { palette = fillScheme(r.start, r.dir); store.set(KEY, JSON.stringify(r)); }
  else { store.del(KEY); }
}

const KEY_HOOK = 'pomodoro.webhook';
const KEY_DISTRACT = 'pomodoro.hook.distract';
const nowMs = () => (typeof window.__fakeNow === 'number' ? window.__fakeNow : Date.now());

// ---------------------------------------------------------------------------
// Firmware: ledMaskForElapsed
// ---------------------------------------------------------------------------
function ledMaskForElapsed(elapsedMs) {
  if (elapsedMs >= kWorkMs) return 0;
  const elapsedMin = Math.floor(elapsedMs / kMinuteMs);
  const interval = Math.floor(elapsedMin / kMinutesPerInterval);
  const minuteInInterval = elapsedMin % kMinutesPerInterval;
  let mask = 0;
  for (let i = 0; i <= interval && i < kIntervalCount; i++) mask |= 1 << i;
  if (interval === kIntervalCount - 1) {
    for (let j = 0; j < minuteInInterval; j++) mask &= ~(1 << j);
  }
  return mask;
}

// ---------------------------------------------------------------------------
// WARP
// ---------------------------------------------------------------------------
function warpEaseIn(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const ek = Math.exp(kWarpEaseK);
  return (Math.exp(kWarpEaseK * u) - 1) / (ek - 1);
}
function warpEnvelope(ageMs) {
  if (ageMs < 0 || ageMs >= kWarpPulseMs) return 0;
  if (ageMs <= kWarpRiseMs) return warpEaseIn(ageMs / kWarpRiseMs);
  const u = (ageMs - kWarpRiseMs) / (kWarpPulseMs - kWarpRiseMs);
  return 0.5 * (1 + Math.cos(Math.PI * u));
}
function warpRingPulse(elapsedMs, ring) {
  if (ring <= 0) return 1;                      // center stays at full run color
  let level = 0;
  for (let layer = 0; layer < kWarpLayers; layer++) {
    const t = elapsedMs - kWarpStartMs[ring] - layer * kWarpLayerOffset * kWarpLoopMs;
    let age = t % kWarpLoopMs;
    if (age < 0) age += kWarpLoopMs;
    level += warpEnvelope(age);
  }
  return Math.min(1, level);
}
function mixWarpColor(src, pulse) {
  pulse = clamp01(pulse);
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const rest = lerp8(COL_UNLIT[k], src[k], kWarpRest);
    out[k] = lerp8(rest, src[k], pulse);
  }
  return out;
}
const warpGlow = [1, 0, 0, 0, 0];
let warpGlowElapsedMs = 0;
function resetWarp() { warpGlow.fill(0); warpGlow[0] = 1; warpGlowElapsedMs = 0; }

function warpColors(elapsedMs) {
  let dt = elapsedMs - warpGlowElapsedMs;
  if (dt < 0) dt = 0;
  warpGlowElapsedMs = elapsedMs;
  const decay = kWarpAfterglowMs > 0 ? Math.exp(-dt / kWarpAfterglowMs) : 0;
  const cols = [];
  for (let i = 0; i < kIntervalCount; i++) {
    const target = warpRingPulse(elapsedMs, i);
    let pul = target;
    if (i > 0 && kWarpAfterglowMs > 0) {
      const glow = warpGlow[i] * decay;
      if (glow > pul) pul = glow;
    }
    warpGlow[i] = pul;
    cols.push(mixWarpColor(palette[i], pul));
  }
  return cols;
}

// ---------------------------------------------------------------------------
// Geometry: 10-unit grid of concentric stadiums (see firmware layoutDisplay)
// ---------------------------------------------------------------------------
const canvas = document.getElementById('c');
// alpha:false + sRGB so unlit #3A424C cannot be composited over a white page
// (that lift is about #B0B3B7, close to the ~#B8BCC0 seen on the iPad photo).
const ctx = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' })
          || canvas.getContext('2d', { alpha: false });
const probe = document.getElementById('probe');
let W = 0, H = 0, dpr = 1, geom = null;

function layout() {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const cs = getComputedStyle(probe);
  const insetTop = parseFloat(cs.paddingTop) || 0;
  const insetBottom = parseFloat(cs.paddingBottom) || 0;
  const insetLeft = parseFloat(cs.paddingLeft) || 0;
  const insetRight = parseFloat(cs.paddingRight) || 0;
  // Keep a horizontal band at the bottom for "I got distracted" so it never
  // has to be rotated onto a short edge in landscape.
  const chromeBottom = 56;
  const top = insetTop;
  const availH = Math.max(50, H - insetTop - Math.max(insetBottom, chromeBottom));
  const availW = Math.max(50, W - insetLeft - insetRight);
  // Fit a 172x320 firmware tile in the available area so landscape stays a
  // tall stadium, not a circle squeezed into the short side.
  const u = Math.min(availW / (172 / 17), availH / (320 / 17));
  const margin = u / 17;
  const gap = 3 * u / 17;
  const stroke = u - gap;
  const tileW = (172 / 17) * u;
  const tileH = (320 / 17) * u;
  const cx = insetLeft + availW / 2, cy = top + availH / 2;
  const rings = [];
  for (let i = 0; i < kIntervalCount; i++) {
    const r = u * (i + 1);
    const w = r * 2;
    const h = tileH - 2 * u * ((kIntervalCount - 1) - i);
    rings.push({ x: cx - w / 2, y: cy - h / 2, w, h, r, stroke });
  }
  const hintR = 20 * u / 17;
  geom = { u, rings, hintR, hintCx: cx - tileW / 2, hintCy: cy + tileH / 2 - hintR - 20 * u / 17 };
}

const css = (c, a) => (a === undefined ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${a})`);
document.documentElement.style.background = css(COL_BG);
document.body.style.background = css(COL_BG);
{
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.setAttribute('content', css(COL_BG));
}

function stadiumPath(x, y, w, h, r) {
  const p = new Path2D();
  if (typeof p.roundRect === 'function') p.roundRect(x, y, w, h, r);
  else {
    p.moveTo(x, y + r);
    p.arc(x + r, y + r, r, Math.PI, 0);
    p.lineTo(x + w, y + h - r);
    p.arc(x + r, y + h - r, r, 0, Math.PI);
    p.closePath();
  }
  return p;
}

function drawRings(colors, hintAlpha) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = css(COL_BG);
  ctx.fillRect(0, 0, W, H);
  // Outside-in: fill the stadium, then punch its hole with the background.
  // Avoids Path2D evenodd, which some WebKit/iOS builds have been seen to ignore.
  for (let i = kIntervalCount - 1; i >= 0; i--) {
    const g = geom.rings[i];
    ctx.fillStyle = css(colors[i]);
    ctx.fill(stadiumPath(g.x, g.y, g.w, g.h, g.r));
    if (i > 0) {
      const s = g.stroke;
      ctx.fillStyle = css(COL_BG);
      ctx.fill(stadiumPath(g.x + s, g.y + s, g.w - 2 * s, g.h - 2 * s, g.r - s));
    }
  }
  if (hintAlpha > 0) {
    ctx.fillStyle = css(COL_HINT, hintAlpha);
    ctx.beginPath();
    ctx.arc(geom.hintCx, geom.hintCy, geom.hintR, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// Feedback: vibration, sound, wake lock
// ---------------------------------------------------------------------------
function vibrate(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {} }

let actx = null;
function ensureAudio() {
  try {
    if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
    if (actx && actx.state !== 'running') actx.resume();
  } catch (e) {}
}
function tone(freq, at, dur, vol, freq2) {
  if (!actx || muted || actx.state !== 'running') return;
  const t0 = actx.currentTime + at;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(freq, t0);
  if (freq2) o.frequency.exponentialRampToValueAtTime(freq2, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(actx.destination);
  o.start(t0); o.stop(t0 + dur + 0.03);
}
const sounds = {
  start() { tone(660, 0, 0.14, 0.12, 990); },
  twenty() { tone(880, 0, 0.12, 0.12); tone(880, 0.2, 0.12, 0.12); },
  disco() {                                   // small rising-and-settling melody
    const n = [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25, 783.99, 1046.5];
    n.forEach((f, i) => tone(f, i * 0.16, i === 7 ? 0.5 : 0.2, 0.1));
  },
};

let wakeLock = null;
async function setWake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      const w = wakeLock; wakeLock = null; await w.release();
    }
  } catch (e) { wakeLock = null; }
}


// ---------------------------------------------------------------------------
// Webhook: nothing is sent automatically. The user answers on the end screen.
// ---------------------------------------------------------------------------
const getHookUrl = () => (store.get(KEY_HOOK) || '').trim();
const validHookUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch (e) { return false; } };

// Resolves 'ok' (CORS response seen), 'sent' (opaque no-cors fallback) or 'failed'. Never throws.
async function postWebhook(url, payload) {
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(url, { method: 'POST', mode: 'cors', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body });
    return res.ok ? 'ok' : 'failed';
  } catch (e) {
    try {
      // Fallback for servers without CORS: simple request, response is opaque.
      await fetch(url, { method: 'POST', mode: 'no-cors', keepalive: true,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body });
      return 'sent';
    } catch (e2) { return 'failed'; }
  }
}
function donePayload(r, extra) {
  const p = {
    event: 'pomodoro_done',
    focused: !!(extra && extra.focused),
    started_at: new Date(r.startedAt).toISOString(),
    finished_at: new Date(r.startedAt + kWorkMs).toISOString(),
    duration_min: 25,
  };
  if (DEMO) p.demo = true;
  return Object.assign(p, extra || {});
}
const hookReady = () => validHookUrl(getHookUrl());
const distractReport = () => store.get(KEY_DISTRACT) !== '0';
function sendResult(focused, extra) {
  if (!run || !hookReady()) return false;
  const r = run;
  const payload = donePayload(r, Object.assign({ focused }, extra || {}));
  postWebhook(getHookUrl(), payload).catch(() => {});
  return true;
}
let loggedTimer = null;
function flashLogged() {
  const el = document.getElementById('logged');
  el.classList.add('show');
  clearTimeout(loggedTimer);
  loggedTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let mode = null;                 // 'idle' | 'work' | 'disco'
let sawTwenty = false;
let lastMelodyAt = 0;
let ringLevel = [0, 0, 0, 0, 0]; // 0..1 displayed lit amount in work phase
let lastFrameAt = 0;
const muteBtn = document.getElementById('mute');

function computeMode(t) {
  if (!run) return { m: 'idle', elapsed: 0 };
  const elapsed = Math.max(0, t - run.startedAt);
  if (run.ending && elapsed >= kWorkMs) return { m: 'end', elapsed };
  return { m: elapsed >= kWorkMs ? 'disco' : 'work', elapsed };
}

function onEnter(newMode, elapsed, first) {
  document.body.classList.toggle('busy', newMode !== 'idle');
  document.body.dataset.mode = newMode;
  // The tap that ends the disco must not also land on a freshly shown button.
  const endEl = document.getElementById('end');
  endEl.classList.remove('ready'); clearTimeout(endEl._t);
  if (newMode === 'end') endEl._t = setTimeout(() => endEl.classList.add('ready'), 700);
  setWake(newMode === 'work' || newMode === 'disco');
  if (newMode === 'disco') {
    resetWarp();
    const since = elapsed - kWorkMs;
    if (!first && since < kLiveWindowMs) { vibrate([200, 100, 200, 100, 400]); sounds.disco(); lastMelodyAt = nowMs(); }
    else lastMelodyAt = nowMs();
  }
  if (newMode === 'work') {
    const mask = ledMaskForElapsed(elapsed);
    ringLevel = ringLevel.map((_, i) => (first && mask & (1 << i) ? 1 : 0));
  }
  if (newMode === 'idle') sawTwenty = false;
}

function tick() {
  const t = nowMs();
  const dt = lastFrameAt ? Math.min(250, Math.max(0, t - lastFrameAt)) : 16;
  lastFrameAt = t;
  const { m, elapsed } = computeMode(t);
  if (m !== mode) {
    const first = mode === null;
    mode = m;
    if (m === 'work' && first) sawTwenty = elapsed >= kCountUpMs;
    onEnter(m, elapsed, first);
  }
  if (mode === 'work' && !sawTwenty && elapsed >= kCountUpMs) {
    sawTwenty = true;
    if (elapsed - kCountUpMs < kLiveWindowMs) { vibrate([90, 70, 90]); sounds.twenty(); }
  }

  if (mode === 'idle') {
    const s = 0.5 - 0.5 * Math.cos((t % kBreathePeriodMs) * 2 * Math.PI / kBreathePeriodMs);
    drawRings(Array(5).fill(COL_UNLIT), 0.42 + 0.3 * s);          // subtle, breathing
  } else if (mode === 'work') {
    const mask = ledMaskForElapsed(elapsed);
    const cols = [];
    for (let i = 0; i < kIntervalCount; i++) {
      const target = mask & (1 << i) ? 1 : 0;
      const step = dt / kRingFadeMs;
      ringLevel[i] += Math.max(-step, Math.min(step, target - ringLevel[i]));
      const s = 0.5 - 0.5 * Math.cos(Math.PI * ringLevel[i]);
      cols.push([0, 1, 2].map((k) => lerp8(COL_UNLIT[k], palette[i][k], s)));
    }
    drawRings(cols, 0);
  } else if (mode === 'end') {
    drawRings(palette.map((c) => [0, 1, 2].map((k) => lerp8(COL_BG[k], c[k], 0.32))), 0);   // calm, dimmed rings
  } else {
    drawRings(warpColors(elapsed - kWorkMs), 0);
    if (t - lastMelodyAt > 20000) { lastMelodyAt = t; sounds.disco(); }
  }
}

function frame() { tick(); requestAnimationFrame(frame); }

// ---------------------------------------------------------------------------
// Input: tap to start / stop disco, long-press to cancel a running timer
// ---------------------------------------------------------------------------
function startRun() {
  const last = parseFloat(store.get(KEY_LAST));
  const sch = pickRunScheme(isNaN(last) ? -1000 : last);
  store.set(KEY_LAST, String(sch.start));
  setRun({ startedAt: nowMs(), start: sch.start, dir: sch.dir });
  ensureAudio();
  vibrate(30);
  sounds.start();
  sawTwenty = false;
  tick();
}
function stopRun() { setRun(null); tick(); }
// Tap during disco: ask whether it counts (only when a webhook is set), else just stop.
function endDisco() {
  if (hookReady()) { run.ending = true; store.set(KEY, JSON.stringify(run)); tick(); }
  else stopRun();
}
function answer(focused) {
  if (focused && sendResult(true)) flashLogged();
  stopRun();
}
document.getElementById('count').addEventListener('click', () => answer(true));
document.getElementById('skip').addEventListener('click', () => answer(false));

// "I got distracted": revealed by a tap during a run, ends it, may report focused:false.
const distractEl = document.getElementById('distract');
let revealTimer = null, armTimer = null;
function revealDistract() {
  distractEl.classList.add('reveal');
  clearTimeout(revealTimer); clearTimeout(armTimer);
  armTimer = setTimeout(() => distractEl.classList.add('armed'), 450);
  revealTimer = setTimeout(() => distractEl.classList.remove('reveal', 'armed'), 4000);
}
distractEl.addEventListener('pointerdown', (e) => e.stopPropagation());
distractEl.addEventListener('click', () => {
  distractEl.classList.remove('reveal', 'armed');
  const t = nowMs();
  if (run && distractReport() && sendResult(false, {
        finished_at: new Date(t).toISOString(),
        elapsed_min: Math.round(Math.max(0, t - run.startedAt) / kMinuteMs * 10) / 10 })) flashLogged();
  vibrate(20);
  stopRun();
});

const confirmEl = document.getElementById('confirm');
const showConfirm = (on) => confirmEl.classList.toggle('show', on);

let down = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  ensureAudio();
  const { m } = computeMode(nowMs());
  down = { m, x: e.clientX, y: e.clientY, long: false, timer: null };
  if (m === 'work') {
    down.timer = setTimeout(() => { down.long = true; vibrate(15); showConfirm(true); }, kLongPressMs);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (down && down.timer && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 24) {
    clearTimeout(down.timer); down.timer = null;
  }
});
function release(e, cancelled) {
  if (!down) return;
  const d = down; down = null;
  if (d.timer) clearTimeout(d.timer);
  if (cancelled || d.long) return;
  const { m } = computeMode(nowMs());
  if (m !== d.m) return;                    // phase changed under the finger
  if (m === 'work') revealDistract();
  else if (m === 'idle') startRun();
  else if (m === 'disco') endDisco();       // stopping does not start a new run
}
canvas.addEventListener('pointerup', (e) => release(e, false));
canvas.addEventListener('pointercancel', (e) => release(e, true));
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' && e.key !== 'Enter') return;
  if (e.target && /^(INPUT|BUTTON|TEXTAREA)$/.test(e.target.tagName)) return;
  if (settingsEl.classList.contains('show')) return;
  if (confirmEl.classList.contains('show')) return;
  const { m } = computeMode(nowMs());
  if (m === 'idle') startRun(); else if (m === 'disco') endDisco();
});

document.getElementById('keep').addEventListener('click', () => showConfirm(false));
document.getElementById('stop').addEventListener('click', () => { showConfirm(false); stopRun(); });


// Settings panel (idle only)
const settingsEl = document.getElementById('settings');
const whUrl = document.getElementById('wh-url');
const whStatus = document.getElementById('wh-status');
const whDistract = document.getElementById('wh-distract');
const openSettings = () => { whUrl.value = getHookUrl(); whDistract.checked = distractReport(); whStatus.textContent = ''; settingsEl.classList.add('show'); };
const closeSettings = () => settingsEl.classList.remove('show');
document.getElementById('gear').addEventListener('click', (e) => { e.stopPropagation(); openSettings(); });
document.getElementById('gear').addEventListener('pointerdown', (e) => e.stopPropagation());
document.getElementById('wh-close').addEventListener('click', closeSettings);
settingsEl.addEventListener('click', (e) => { if (e.target === settingsEl) closeSettings(); });
function saveHook() {
  const v = whUrl.value.trim();
  if (v && !validHookUrl(v)) { whStatus.textContent = 'Enter a full http(s) URL.'; return false; }
  if (v) store.set(KEY_HOOK, v); else store.del(KEY_HOOK);
  store.set(KEY_DISTRACT, whDistract.checked ? '1' : '0');
  return true;
}
document.getElementById('wh-save').addEventListener('click', () => {
  if (saveHook()) { whStatus.textContent = v0() ? 'Saved.' : 'Webhook off.'; }
});
const v0 = () => !!getHookUrl();
document.getElementById('wh-test').addEventListener('click', async () => {
  if (!saveHook()) return;
  const url = getHookUrl();
  if (!url) { whStatus.textContent = 'Enter a URL first.'; return; }
  whStatus.textContent = 'Sending…';
  const now = nowMs();
  const r = await postWebhook(url, donePayload({ startedAt: now - kWorkMs }, { focused: true, test: true, finished_at: new Date(now).toISOString() }));
  whStatus.textContent = r === 'ok' ? 'Delivered.' : r === 'sent' ? 'Sent (no response readable; the server blocks CORS).' : 'Failed to send.';
});

function syncMute() { muteBtn.classList.toggle('off', muted); muteBtn.setAttribute('aria-pressed', String(muted)); }
muteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  muted = !muted; store.set(KEY_MUTE, muted ? '1' : '0'); syncMute();
  if (!muted) { ensureAudio(); setTimeout(() => tone(660, 0, 0.1, 0.1), 50); }
});
muteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
syncMute();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { lastFrameAt = 0; if (mode && mode !== 'idle') setWake(true); tick(); }
});
window.addEventListener('resize', () => { layout(); tick(); });
window.addEventListener('orientationchange', () => setTimeout(() => { layout(); tick(); }, 150));

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
const saved = loadRun();
if (saved) setRun(saved);
layout();
window.__pomodoro = { dbg: () => ({ mode, ringLevel: ringLevel.slice(), run, sawTwenty }), tick, layout, nowMs, kMinuteMs, kWorkMs, kCountUpMs, DEMO };
requestAnimationFrame(frame);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
})();
