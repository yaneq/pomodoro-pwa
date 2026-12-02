"""Record previews/demo.gif from ?demo=1 using the page's virtual clock."""
import io, threading, http.server, socketserver, functools
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 8769
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT)); h.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(("127.0.0.1", PORT), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
T0 = 1_700_000_000_000
frames = []

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(service_workers="block", viewport={"width": 390, "height": 844}, device_scale_factor=1,
                        is_mobile=True, has_touch=True)
    ctx.add_init_script("window.__fakeNow = %d" % T0)
    pg = ctx.new_page()
    pg.goto(f"http://127.0.0.1:{PORT}/?demo=1"); pg.wait_for_timeout(300)
    def grab(t):
        pg.evaluate("(t)=>{window.__fakeNow=t; window.__pomodoro.tick();}", t)
        im = Image.open(io.BytesIO(pg.screenshot())).convert("RGB").resize((234, 506), Image.LANCZOS)
        frames.append(im)
    t = T0
    for i in range(8):                      # idle, breathing hint
        grab(t); t += 250
    pg.evaluate("localStorage.setItem('pomodoro.lastHue','200')")
    pg.touchscreen.tap(200, 420)            # start
    # force a pleasing red->yellow scheme, keep the real start time
    pg.evaluate("(t)=>{const r=JSON.parse(localStorage.getItem('pomodoro.v1.demo')); r.start=10; r.dir=1; r.startedAt=1700000000000; localStorage.setItem('pomodoro.v1.demo', JSON.stringify(r));}", t)
    pg.reload(); pg.wait_for_timeout(300)
    t = T0; start = t
    for i in range(int(60_000 / 700)):      # work phase timelapse (700 ms of demo time per frame)
        grab(t); t += 700
        if t - start >= 60_000: break
    # disco starts at +60 s; step 40 ms (25 fps) for 5 s
    t = start + 60_000
    for i in range(125):
        grab(t); t += 40
    b.close()

out = ROOT / "previews" / "demo.gif"
dur = [250] * 8 + [100] * (len(frames) - 8 - 125) + [40] * 125
sample = frames[::6]
mont = Image.new("RGB", (frames[0].width, frames[0].height * len(sample)))
for i, f in enumerate(sample): mont.paste(f, (0, i * f.height))
pal = mont.quantize(colors=200, method=Image.Quantize.MEDIANCUT)
q = [f.quantize(colors=200, palette=pal, dither=Image.Dither.NONE) for f in frames]
q[0].save(out, save_all=True, append_images=q[1:], duration=dur, loop=0, optimize=True, disposal=1)
print(out, out.stat().st_size // 1024, "KB", len(frames), "frames")
