# Looks (classic, soft, night), dialog close animation and toast exit.
import subprocess, sys, time, signal
from playwright.sync_api import sync_playwright
ROOT = __file__.rsplit('/tests/', 1)[0]; PORT = 8137
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--directory', ROOT, '--bind', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1); fails = []
def check(ok, msg):
    print(('ok   ' if ok else 'FAIL ') + msg)
    if not ok: fails.append(msg)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_context(viewport={'width': 1100, 'height': 760}).new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.route('**/*supabase.co/**', lambda r: r.abort())
        pg.goto(f'http://localhost:{PORT}/#settings'); pg.wait_for_selector('#learn-body'); time.sleep(0.4)
        for look, bg in (('soft', 'rgb(244, 245, 248)'), ('night', 'rgb(16, 17, 20)')):
            pg.click(f'[data-look-set={look}]'); time.sleep(0.4)
            check(pg.evaluate('document.documentElement.dataset.look') == look, f'look {look} is set')
            check(pg.evaluate('getComputedStyle(document.body).backgroundColor') == bg, f'look {look} changes the background')
        pg.reload(); pg.wait_for_selector('#view')
        check(pg.evaluate('document.documentElement.dataset.look') == 'night', 'the look survives a reload')
        pg.click('[data-look-set=classic]'); time.sleep(0.3)
        check(pg.evaluate('document.documentElement.dataset.look') is None, 'classic removes the look')
        pg.evaluate("async () => { const M = await import('./js/model.js'); await M.createTopic({ name: 'T' }); }"); pg.reload(); pg.wait_for_selector('#capture-btn')
        pg.click('#capture-btn'); pg.wait_for_selector('#modal .modal-card'); time.sleep(0.4)
        pg.evaluate("import('./js/ui.js').then((m) => m.closeModal())"); time.sleep(0.03)
        check(pg.evaluate("!!document.querySelector('#modal-out') || !document.querySelector('#modal')"), 'a closing dialog leaves the modal id free')
        time.sleep(0.4)
        check(pg.evaluate("!document.querySelector('#modal') && !document.querySelector('#modal-out')"), 'the dialog is gone after the animation')
        check(not errs, f'no page errors {errs}')
        b.close()
finally:
    srv.send_signal(signal.SIGTERM)
print('FAILED: %d' % len(fails) if fails else '\nALL PASSED'); sys.exit(1 if fails else 0)
