"""Screenshots + color/layout checks on Chromium and WebKit.
Usage: python tools/shoot_fix.py
"""
import io, json, threading, http.server, socketserver, functools
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PREV = ROOT / "previews"
PORT = 8795
NOW = 1_700_000_000_000
M = 60000
BG = (0x2A, 0x31, 0x3A)
UNLIT = (0x3A, 0x42, 0x4C)
fails = []

def near(c, t, tol=3):
    return all(abs(c[i] - t[i]) <= tol for i in range(3))

h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
h.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(("127.0.0.1", PORT), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{PORT}/"

def mid_colors(im):
    W, H = im.size
    y = H // 2
    bands = []
    prev = None
    run = 0
    for x in range(W):
        c = im.getpixel((x, y))[:3]
        if prev is None or any(abs(c[i] - prev[i]) > 6 for i in range(3)):
            if prev is not None:
                bands.append((prev, run, x - run, x - 1))
            prev, run = c, 1
        else:
            run += 1
    if prev is not None:
        bands.append((prev, run, W - run, W - 1))
    # keep significant bands only
    return [(c, w, x0, x1) for c, w, x0, x1 in bands if w >= 4]

def check_midrun(im, tag):
    bands = mid_colors(im)
    kinds = []
    for c, w, x0, x1 in bands:
        if near(c, BG): kinds.append(("bg", c, w))
        elif near(c, UNLIT): kinds.append(("unlit", c, w))
        elif c[0] > 160 and c[1] < 180: kinds.append(("lit", c, w))
        else: kinds.append(("other", c, w))
    bgs = [k for k in kinds if k[0] == "bg"]
    unlits = [k for k in kinds if k[0] == "unlit"]
    lits = [k for k in kinds if k[0] == "lit"]
    ok = True
    if not bgs:
        ok = False; fails.append(f"{tag}: no slate background on midline")
    elif not near(bgs[0][1], BG):
        ok = False; fails.append(f"{tag}: bg {bgs[0][1]} != {BG}")
    if len(unlits) < 2:
        ok = False; fails.append(f"{tag}: expected unlit bands, got {kinds}")
    if len(lits) < 1:
        ok = False; fails.append(f"{tag}: expected lit rings, got {kinds}")
    # no near-white unlit (~#B8BCC0)
    for c, w, x0, x1 in bands:
        if c[0] > 150 and c[1] > 150 and c[2] > 150 and not near(c, BG):
            ok = False; fails.append(f"{tag}: light band {c} width={w}")
    print(f"{tag} midline: " + ", ".join(f"{n} {c} w={w}" for n, c, w in kinds))
    return ok

def run():
    with sync_playwright() as p:
        for engine in ("chromium", "webkit"):
            browser = getattr(p, engine).launch()
            for w, h, view in ((390, 844, "390x844"), (1180, 820, "1180x820")):
                ctx = browser.new_context(
                    service_workers="block",
                    viewport={"width": w, "height": h},
                    device_scale_factor=2,
                    is_mobile=True, has_touch=True,
                )
                ctx.add_init_script("window.__fakeNow=%d" % NOW)
                pg = ctx.new_page()
                pg.goto(BASE)
                pg.wait_for_timeout(250)
                # idle
                pg.evaluate("window.__pomodoro.tick()")
                idle_path = PREV / f"fix-{engine}-{view}-idle.png"
                pg.screenshot(path=str(idle_path))
                # mid-run minute 12 (3 lit)
                pg.evaluate("""(st)=>{localStorage.setItem('pomodoro.v1', JSON.stringify(st));}""",
                            {"startedAt": NOW - (12 * M + 5000), "start": 10, "dir": 1})
                pg.reload(); pg.wait_for_timeout(200)
                pg.evaluate("""(n)=>{for(let i=0;i<40;i++){window.__fakeNow=n+i*40; window.__pomodoro.tick();}}""", NOW)
                mid_path = PREV / f"fix-{engine}-{view}-mid-run.png"
                pg.screenshot(path=str(mid_path))
                im = Image.open(mid_path).convert("RGB")
                check_midrun(im, f"{engine} {view}")
                if view == "1180x820":
                    # reveal "I got distracted" and assert it sits horizontally at the bottom
                    pg.touchscreen.tap(w // 2, h // 2)
                    pg.wait_for_timeout(700)
                    box = pg.evaluate("""() => {
                      const e = document.getElementById('distract');
                      const r = e.getBoundingClientRect();
                      const cs = getComputedStyle(e);
                      return {
                        x: r.x, y: r.y, w: r.width, h: r.height,
                        writingMode: cs.writingMode, transform: cs.transform,
                        revealed: e.classList.contains('reveal'),
                        vw: innerWidth, vh: innerHeight,
                      };
                    }""")
                    print(f"{engine} {view} distract:", box)
                    ok = (box["revealed"] and box["w"] > box["h"] * 2
                          and box["y"] > box["vh"] * 0.8
                          and box["x"] > box["vw"] * 0.2
                          and "horizontal" in (box["writingMode"] or "horizontal-tb"))
                    if not ok:
                        fails.append(f"{engine} {view} distract placement: {box}")
                    pg.screenshot(path=str(PREV / f"fix-{engine}-{view}-distracted.png"))
                # optional black-bg comparison, phone mid-run only once
                if engine == "chromium" and view == "390x844":
                    pg.goto(BASE + "?bg=black")
                    pg.evaluate("""(st)=>{localStorage.setItem('pomodoro.v1', JSON.stringify(st));}""",
                                {"startedAt": NOW - (12 * M + 5000), "start": 10, "dir": 1})
                    pg.reload(); pg.wait_for_timeout(200)
                    pg.evaluate("""(n)=>{for(let i=0;i<40;i++){window.__fakeNow=n+i*40; window.__pomodoro.tick();}}""", NOW)
                    pg.screenshot(path=str(PREV / "fix-chromium-390x844-mid-run-black.png"))
                ctx.close()
            browser.close()

run()
if fails:
    print("FAILURES:")
    for f in fails:
        print(" -", f)
    raise SystemExit(1)
print("all color/layout checks passed")
