"""Headless mobile checks + previews. Usage: python tools/shoot.py"""
import json, subprocess, sys, time, threading, http.server, socketserver, functools
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PREV = ROOT / "previews"
PORT = 8765

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    h.log_message = lambda *a, **k: None
    socketserver.TCPServer.allow_reuse_address = True
    s = socketserver.TCPServer(("127.0.0.1", PORT), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s

START, DIR = 10.0, 1   # red-orange-yellow scheme (like the original)

def main():
    srv = serve()
    base = f"http://127.0.0.1:{PORT}/"
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(service_workers="block", viewport={"width": 390, "height": 844}, device_scale_factor=2,
                            is_mobile=True, has_touch=True)
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)

        def set_state(started_ago_ms, now=1_700_000_000_000, key="pomodoro.v1"):
            page.evaluate("""([key, st, now]) => { window.__fakeNow = now; localStorage.setItem(key, JSON.stringify(st)); }""",
                          [key, {"startedAt": now - started_ago_ms, "start": START, "dir": DIR}, now])
        def at(elapsed_ms, key="pomodoro.v1", now=1_700_000_000_000):
            set_state(elapsed_ms, now, key)
            page.reload(); page.wait_for_timeout(300)
            page.evaluate("([n]) => { window.__fakeNow = n; window.__pomodoro.tick(); }", now)

        # --- idle
        page.goto(base); page.wait_for_timeout(400)
        page.evaluate("window.__fakeNow = 1700000001100; window.__pomodoro.tick()")  # breathing peak-ish
        page.screenshot(path=str(PREV / "idle.png"))
        # --- mid-run: minute 12 (3 rings), minute 22 (countdown)
        M = 60000
        def shot(name, elapsed, fresh=True):
            now = 1_700_000_000_000
            page.evaluate("""([st]) => { localStorage.setItem('pomodoro.v1', JSON.stringify(st)); }""",
                          [{"startedAt": now - elapsed, "start": START, "dir": DIR}])
            page.evaluate("(n)=>{window.__fakeNow=n}", now)
            page.reload(); page.wait_for_timeout(250)
            page.evaluate("(n)=>{for(let i=0;i<30;i++){window.__fakeNow=n+i*40; window.__pomodoro.tick();}}", now)
            print(name, page.evaluate("JSON.stringify(window.__pomodoro.dbg())"))
            page.screenshot(path=str(PREV / name))
            print(name, page.evaluate("JSON.stringify(window.__pomodoro.dbg())"))
        shot("mid-run.png", 12 * M + 5000)
        shot("mid-countdown.png", 22 * M + 5000)
        # --- disco (WARP): step the virtual clock so afterglow state is realistic
        now0 = 1_700_000_000_000
        page.evaluate("""([st]) => { localStorage.setItem('pomodoro.v1', JSON.stringify(st)); }""",
                      [{"startedAt": now0 - 25 * M, "start": START, "dir": DIR}])
        page.reload(); page.wait_for_timeout(250)
        def disco_frame(ms, name=None):
            t = now0 + ms
            page.evaluate("(t)=>{window.__fakeNow=t; window.__pomodoro.tick();}", t)
            if name: page.screenshot(path=str(PREV / name))
        for ms in range(0, 3000, 17): disco_frame(ms)   # warm up 3 s, ~60 fps
        # shot at a moment with several rings glowing
        for ms in range(3000, 3500, 17):
            disco_frame(ms)
        disco_frame(3500, "disco-warp.png")
        print("errors:", errs)
        b.close()
    srv.shutdown()

main()
