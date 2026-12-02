"""Behavioural checks in a mobile-sized headless Chromium. Usage: python tools/test.py"""
import json, threading, http.server, socketserver, functools
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PREV = ROOT / "previews"
PORT = 8768
NOW = 1_700_000_000_000
M = 60000
results = []
def check(name, ok, extra=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name, extra)

h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT)); h.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(("127.0.0.1", PORT), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{PORT}/"

with sync_playwright() as p:
    b = p.chromium.launch()
    def newpage(sw="block", **kw):
        ctx = b.new_context(service_workers=sw, viewport={"width": 390, "height": 844}, device_scale_factor=2,
                            is_mobile=True, has_touch=True, **kw)
        ctx.add_init_script("{const n=localStorage.getItem('test.now'); if(n) window.__fakeNow=Number(n);}")
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        return ctx, pg, errs
    def state(pg): return json.loads(pg.evaluate("JSON.stringify(window.__pomodoro.dbg())"))
    def seed(pg, elapsed, extra=None):
        st = {"startedAt": NOW - elapsed, "start": 10, "dir": 1}; st.update(extra or {})
        pg.evaluate("(st)=>{localStorage.setItem('pomodoro.v1',JSON.stringify(st)); localStorage.setItem('test.now', %d)}" % NOW, st)
        pg.reload(); pg.wait_for_timeout(200)
    def at(pg, t):
        pg.evaluate("(t)=>{localStorage.setItem('test.now', t); window.__fakeNow=t; window.__pomodoro.tick();}", t)

    # ---- tap flow
    ctx, pg, errs = newpage()
    pg.goto(base); pg.wait_for_timeout(300)
    check("idle initially", state(pg)["mode"] == "idle")
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(200)
    check("tap starts run", state(pg)["mode"] == "work")
    check("run persisted", pg.evaluate("!!localStorage.getItem('pomodoro.v1')"))
    pg.reload(); pg.wait_for_timeout(200)
    check("run survives reload", state(pg)["mode"] == "work")
    # ---- long-press cancel w/ confirm
    box = pg.viewport_size
    pg.mouse.move(200, 400); pg.mouse.down(); pg.wait_for_timeout(1100); pg.mouse.up(); pg.wait_for_timeout(150)
    check("long-press shows confirm", pg.evaluate("document.getElementById('confirm').classList.contains('show')"))
    pg.screenshot(path=str(PREV / "confirm-cancel.png"))
    pg.click("#keep"); pg.wait_for_timeout(100)
    check("keep going keeps run", state(pg)["mode"] == "work")
    pg.mouse.move(200, 400); pg.mouse.down(); pg.wait_for_timeout(1100); pg.mouse.up(); pg.click("#stop"); pg.wait_for_timeout(150)
    check("stop cancels run", state(pg)["mode"] == "idle" and pg.evaluate("!localStorage.getItem('pomodoro.v1')"))
    # ---- short tap in work does nothing
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(150)
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(150)
    check("tap in work is ignored", state(pg)["mode"] == "work")
    # ---- tap during disco stops without restarting
    seed(pg, 25 * M + 2000); at(pg, NOW)
    check("disco after 25 min", state(pg)["mode"] == "disco")
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(150)
    check("tap stops disco -> idle", state(pg)["mode"] == "idle")
    check("no console errors", not errs, errs)
    ctx.close()

    # ---- webhook: nothing automatic; end screen decides
    def hookctx(fallback=False, dead=False):
        ctx, pg, errs = newpage(); calls = []
        def handler(route, req):
            ct = req.headers.get("content-type", ""); calls.append((ct, json.loads(req.post_data)))
            if dead or (fallback and ct.startswith("application/json")): return route.abort()
            route.fulfill(status=200, headers={"access-control-allow-origin": "*"}, body="ok")
        ctx.route("https://hook.test/**", handler)
        pg.goto(base); pg.wait_for_timeout(200)
        pg.evaluate("localStorage.setItem('pomodoro.webhook','https://hook.test/x')")
        return ctx, pg, errs, calls
    def vis(pg, sel): return pg.evaluate("(s)=>{const e=document.querySelector(s);return !!e && getComputedStyle(e).display!=='none'}", sel)

    # Count it
    ctx, pg, errs, calls = hookctx()
    seed(pg, 24 * M); at(pg, NOW)
    at(pg, NOW + 90_000); pg.wait_for_timeout(300)
    check("no webhook when disco starts", len(calls) == 0 and state(pg)["mode"] == "disco")
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(200)
    check("tap in disco -> end screen (tap did not hit a button)", state(pg)["mode"] == "end" and vis(pg, "#count") and len(calls) == 0)
    pg.wait_for_timeout(300); check("still nothing sent while unanswered", len(calls) == 0)
    pg.reload(); pg.wait_for_timeout(300); at(pg, NOW + 95_000)
    check("end screen survives reload, still nothing sent", state(pg)["mode"] == "end" and len(calls) == 0)
    pg.wait_for_timeout(1800); pg.screenshot(path=str(PREV / "end-screen.png"))
    pg.click("#count"); pg.wait_for_timeout(300)
    check("Count it sends once, focused:true", len(calls) == 1 and calls[0][1]["focused"] is True
          and calls[0][1]["event"] == "pomodoro_done" and calls[0][1]["duration_min"] == 25, calls)
    b0 = calls[0][1]
    import datetime as dt
    p_ = lambda s: dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    check("started/finished 25 min apart", (p_(b0["finished_at"]) - p_(b0["started_at"])).total_seconds() == 1500, b0)
    check("back to idle + Logged shown", state(pg)["mode"] == "idle" and pg.evaluate("document.getElementById('logged').classList.contains('show')"))
    pg.screenshot(path=str(PREV / "logged.png"))
    check("no errors (count)", not errs, errs)
    ctx.close()

    # Skip
    ctx, pg, errs, calls = hookctx()
    seed(pg, 25 * M + 3000); at(pg, NOW)
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(150)
    pg.wait_for_timeout(900); pg.click("#skip"); pg.wait_for_timeout(300)
    check("Skip sends nothing, returns to idle", len(calls) == 0 and state(pg)["mode"] == "idle")
    ctx.close()

    # No webhook configured: tap in disco just stops
    ctx, pg, errs = newpage(); pg.goto(base); seed(pg, 25 * M + 3000); at(pg, NOW)
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(150)
    check("no URL: disco tap goes straight to idle", state(pg)["mode"] == "idle")
    ctx.close()

    # I got distracted
    ctx, pg, errs, calls = hookctx()
    seed(pg, 8 * M); at(pg, NOW)
    check("distract button hidden until tapped", not pg.evaluate("document.getElementById('distract').classList.contains('reveal')"))
    pg.touchscreen.tap(200, 400); pg.wait_for_timeout(800)
    check("tap reveals distract button", pg.evaluate("document.getElementById('distract').classList.contains('reveal')"))
    pg.screenshot(path=str(PREV / "distracted-reveal.png"))
    pg.click("#distract"); pg.wait_for_timeout(300)
    check("distracted ends run + sends focused:false", state(pg)["mode"] == "idle" and len(calls) == 1
          and calls[0][1]["focused"] is False and calls[0][1]["event"] == "pomodoro_done", calls)
    ctx.close()
    # distraction reporting off
    ctx, pg, errs, calls = hookctx()
    pg.evaluate("localStorage.setItem('pomodoro.hook.distract','0')")
    seed(pg, 8 * M); at(pg, NOW); pg.touchscreen.tap(200, 400); pg.wait_for_timeout(800)
    pg.click("#distract"); pg.wait_for_timeout(300)
    check("distract report can be turned off", len(calls) == 0 and state(pg)["mode"] == "idle")
    ctx.close()

    # fallback + dead
    ctx, pg, errs, calls = hookctx(fallback=True)
    seed(pg, 25 * M + 3000); at(pg, NOW); pg.touchscreen.tap(200, 400); pg.wait_for_timeout(1000); pg.click("#count"); pg.wait_for_timeout(400)
    check("CORS failure -> no-cors text/plain fallback", [c[0] for c in calls] == ["application/json", "text/plain;charset=UTF-8"], [c[0] for c in calls])
    ctx.close()
    ctx, pg, errs, calls = hookctx(dead=True)
    seed(pg, 25 * M + 3000); at(pg, NOW); pg.touchscreen.tap(200, 400); pg.wait_for_timeout(1000); pg.click("#count"); pg.wait_for_timeout(400)
    check("dead webhook is silent", state(pg)["mode"] == "idle" and not errs, errs)
    ctx.close()

    # settings panel + test button
    ctx, pg, errs = newpage()
    calls = []
    ctx.route("https://hook.test/**", lambda r, q: (calls.append(q.post_data), r.fulfill(status=200, headers={"access-control-allow-origin": "*"}, body="ok")))
    pg.goto(base); pg.wait_for_timeout(300)
    pg.touchscreen.tap(25, 28); pg.wait_for_timeout(200)
    check("gear opens settings", pg.evaluate("document.getElementById('settings').classList.contains('show')"))
    pg.fill("#wh-url", "https://hook.test/abc")
    pg.screenshot(path=str(PREV / "settings.png"))
    pg.click("#wh-test"); pg.wait_for_timeout(400)
    c0 = json.loads(calls[0]) if calls else {}
    check("test button posts", len(calls) == 1 and c0.get("event") == "pomodoro_done" and c0.get("test") is True and c0.get("focused") is True, calls)
    check("test button reports", "Delivered" in pg.inner_text("#wh-status"), pg.inner_text("#wh-status"))
    check("url saved", pg.evaluate("localStorage.getItem('pomodoro.webhook')") == "https://hook.test/abc")
    pg.click("#wh-close")
    check("no errors (settings)", not errs, errs)
    ctx.close()

    # ---- manifest / SW / offline
    ctx, pg, errs = newpage(sw="allow")
    pg.goto(base); pg.wait_for_timeout(1200)
    check("service worker active", pg.evaluate("navigator.serviceWorker.getRegistration().then(r=>!!(r&&r.active))"))
    man = pg.evaluate("fetch('manifest.webmanifest').then(r=>r.json())")
    check("manifest standalone + icons", man["display"] == "standalone" and len(man["icons"]) >= 3)
    pg.reload(); pg.wait_for_timeout(500)
    ctx.set_offline(True)
    pg.goto(base + "?demo=1", wait_until="load"); pg.wait_for_timeout(400)
    check("loads offline (?demo=1)", pg.evaluate("window.__pomodoro.DEMO === true"))
    ctx.close()
    b.close()

print(f"{sum(results)}/{len(results)} passed")
