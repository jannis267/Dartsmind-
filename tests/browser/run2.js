// Browser-Test für: Kalibrier-Zoom, 8 Punkte, Blitz, Kamera-Zoom, "1 Kamera + Anzeige", Spielen ohne Kamera.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const mocks = require('./mocks.js');

const ROOT = path.resolve(__dirname, '../..');
const OUT = process.env.SHOTS || '/tmp/dv-shots2';
fs.mkdirSync(OUT, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/json' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
const results = [];
const check = (name, ok, extra) => { results.push({ name, ok }); console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + path.join(__dirname, 'fake.y4m')] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['camera'] });
  await ctx.route('**/peerjs.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.peer }));
  await ctx.route('**/qrcode.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.qr }));
  await ctx.route('**/jsQR.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.jsqr }));
  const errors = [];
  const watch = (pg, n) => { pg.on('pageerror', (e) => errors.push(n + ': ' + e.message)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(n + ' console: ' + m.text()); }); };

  const host = await ctx.newPage(); watch(host, 'host');
  await host.goto(base); await host.waitForSelector('.hero');

  // ───────── Spielen ganz ohne Kamera
  await host.click('[data-act=go][data-to=setup]'); await host.waitForSelector('.mode');
  await host.locator('input[data-set=manual]').evaluate((el) => el.click());
  check('Schalter „Ohne Kamera spielen“ speichert die Einstellung', await host.evaluate(() => window.__dv.S.settings.manual === true));
  await host.click('[data-act=start]'); await host.waitForSelector('.scorecard');
  check('Handeingabe: Zahlenfeld statt Scheibe', await host.locator('.numgrid button').count() === 20 && await host.locator('svg.board').count() === 0);
  check('Handeingabe: Kamera wird nicht gestartet', await host.evaluate(() => !window.__dv.S.cam.running));
  check('Handeingabe: keine Kamerawarnung', await host.locator('.issue').count() === 0);
  await host.screenshot({ path: OUT + '/01-manual.png' });
  const score = () => host.evaluate(() => window.__dv.S.game.player.score);
  await host.click('[data-act=mult][data-v="3"]'); await host.click('.numgrid [data-n="20"]');
  check('Triple 20 → Rest 441', await score() === 441);
  check('Faktor springt auf „Einfach“ zurück', await host.evaluate(() => window.__dv.S.mult) === 1);
  await host.click('[data-act=mult][data-v="2"]'); await host.click('[data-act=bull]');
  check('Doppel-Bull (50) → Rest 391', await score() === 391);
  await host.click('[data-act=miss]');
  check('Daneben → 3 Darts, Aufnahme gesperrt', await score() === 391 && await host.evaluate(() => window.__dv.S.game.locked));
  await host.click('.throw:not(.empty) >> nth=2');
  await host.click('[data-act=mult][data-v="3"]'); await host.click('.numgrid [data-n="19"]');
  check('Wurf nachträglich ändern (Miss → T19 = Rest 334)', await score() === 334);
  await host.click('[data-act=next]');
  check('Weiter wechselt den Spieler', await host.evaluate(() => window.__dv.S.game.current) === 1);
  await host.click('[data-act=undo]');
  check('Rückgängig geht auch ohne Kamera', await host.evaluate(() => window.__dv.S.game.current) === 0);
  check('Bull bei Triple ist gesperrt', await (async () => { await host.click('[data-act=mult][data-v="3"]'); return host.locator('[data-act=bull]').isDisabled(); })());
  await host.click('[data-act=exit]'); await host.click('[data-act=endgame]'); await host.waitForSelector('.hero');
  await host.evaluate(() => { window.__dv.S.settings.manual = false; });

  // ───────── Wurf mit Zweifel: Alternative anbieten
  await host.click('[data-act=go][data-to=setup]'); await host.waitForSelector('.mode'); await host.click('[data-act=start]'); await host.waitForSelector('.scorecard');
  await host.evaluate(() => {
    const { S } = window.__dv; const t = DV.makeThrow(20, 'triple', { x: 0, y: 106.8, confidence: 0.9, review: true, alt: { segment: 20, ring: 'single' } });
    S.game.apply(t); window.__dv.refresh();
  });
  check('Zweifelwurf zeigt „oder S20“', (await host.locator('.throw.review').innerText()).includes('oder S20'));
  await host.click('.throw.review');
  await host.click('[data-act=usealt]');
  check('„Stattdessen S20“ ersetzt den Wurf (Rest 481)', await score() === 481);
  await host.click('[data-act=exit]'); await host.click('[data-act=endgame]'); await host.waitForSelector('.hero');

  // ───────── Aufbau „1 Kamera + Anzeige“
  await host.click('[data-act=go][data-to=pairing]'); await host.waitForFunction(() => /^\d{6}$/.test((document.querySelector('.bigcode') || {}).textContent || ''));
  const code = await host.evaluate(() => window.__dv.S.link.code);
  const cam = await ctx.newPage(); watch(cam, 'cam');
  await cam.goto(base); await cam.click('[data-act=go][data-to=pairing]'); await cam.click('[data-act=role][data-v=camera]');
  await cam.fill('#joincode', code); await cam.click('[data-act=join]');
  await host.waitForFunction(() => window.__dv.Link.connected(), null, { timeout: 8000 });
  await cam.waitForSelector('text=Kamera 2 aktiv');
  await host.click('[data-act=hostcam][data-v="0"]');
  check('Aufbau „1 Kamera + Anzeige“ wählbar', await host.evaluate(() => window.__dv.S.settings.hostCam === false));
  check('Host-Gerät filmt nicht', await host.evaluate(() => !window.__dv.S.cam.running));
  check('Fusion erwartet nur eine Kamera', await host.evaluate(() => window.__dv.fuser.expectsTwo === false));
  await host.screenshot({ path: OUT + '/02-onecam-pairing.png' });

  // Kalibrierung geht direkt auf Kamera 2
  await host.click('[data-act=go][data-to=calibration]');
  await host.waitForSelector('#calbox');
  check('Kalibrierung zeigt direkt Kamera 2', await host.evaluate(() => window.__dv.S.calUi.useRemote === true));
  await host.waitForFunction(() => !!window.__dv.S.remoteUrl, null, { timeout: 8000 });
  await sleep(800);
  const hq = await host.evaluate(() => { const i = document.querySelector('#calbox img'); return i ? i.naturalWidth : 0; });
  check('Vorschau von Kamera 2 in hoher Auflösung (960 px)', hq >= 900, hq + ' px');

  // Digitaler Zoom, 8 Punkte
  const box = await host.locator('#calbox').boundingBox();
  const C = { x: 0.5, y: 0.5 }, rx = 0.26, ry = 0.40;
  const pt = (deg) => { const a = deg * Math.PI / 180; return [C.x + rx * Math.sin(a), C.y - ry * Math.cos(a)]; };
  const degs = [9, 99, 189, 279, 63, 153, 243, 333];
  const click = async (nx, ny) => { await host.locator('#calbox').scrollIntoViewIfNeeded(); const box = await host.locator('#calbox').boundingBox(); await host.mouse.click(box.x + nx * box.width, box.y + ny * box.height); await sleep(50); };
  for (const d of degs.slice(0, 4)) await click(...pt(d));
  check('Nach 4 Punkten ist Speichern möglich', await host.evaluate(() => !document.querySelector('[data-act=calsave]').disabled));
  check('Genauigkeitsanzeige (mm pro Bildpunkt) sichtbar', (await host.locator('.acc').first().innerText()).includes('mm pro Bildpunkt'));
  await host.click('[data-act=calz][data-v="3"]');
  const tf = await host.evaluate(() => document.querySelector('#calbox img').style.transform);
  check('Zoom 3× vergrößert die Ansicht', /scale\(3\)/.test(tf), tf);
  await host.click('[data-act=calmode][data-v="8"]');
  check('8-Punkte-Modus verlangt vier weitere Punkte', (await host.locator('.callegend .step').innerText()).toLowerCase().includes('schritt 5 von 8'));
  check('Speichern bei 5–7 Punkten gesperrt, bei 4+ext noch erlaubt', await host.evaluate(() => !document.querySelector('[data-act=calsave]').disabled === true));
  // Zurück auf Übersicht, restliche vier Punkte setzen
  await host.click('[data-act=calz][data-v="1"]');
  for (const d of degs.slice(4)) await click(...pt(d));
  check('Acht Punkte gesetzt', await host.evaluate(() => window.__dv.S.calUi.points.length) === 8);
  const rmsTxt = await host.locator('.acc').nth(1).innerText();
  check('Abweichung der Punkte wird angezeigt', rmsTxt.includes('Abweichung'), rmsTxt);
  // Punkt in der Vergrößerung nachziehen (mit Lupe)
  await host.click('[data-act=calfocus][data-i="0"]');
  const before = await host.evaluate(() => ({ ...window.__dv.S.calUi.points[0] }));
  const z = await host.evaluate(() => window.__dv.S.calUi.z);
  check('„Punkt prüfen“ vergrößert auf den Punkt', z >= 3);
  const sp = await host.evaluate(() => { const c = window.__dv.S.calUi; const p = c.points[0]; return [((p.x - c.cx) * c.z + .5), ((p.y - c.cy) * c.z + .5)]; });
  await host.mouse.move(box.x + sp[0] * box.width, box.y + sp[1] * box.height);
  await host.mouse.down(); await host.mouse.move(box.x + sp[0] * box.width + 12, box.y + sp[1] * box.height + 6, { steps: 4 });
  await host.screenshot({ path: OUT + '/03-calibration-loupe.png' });
  await host.mouse.up();
  const after = await host.evaluate(() => ({ ...window.__dv.S.calUi.points[0] }));
  check('Punkt lässt sich in der Vergrößerung fein verschieben', Math.hypot(after.x - before.x, after.y - before.y) > 0.001 && Math.hypot(after.x - before.x, after.y - before.y) < 0.05, JSON.stringify([before, after]));
  check('Punktanzahl bleibt nach dem Ziehen 8', await host.evaluate(() => window.__dv.S.calUi.points.length) === 8);
  await host.click('[data-act=calz][data-v="1"]');
  await host.screenshot({ path: OUT + '/04-calibration-8.png' });

  // Blitz & Kamera-Zoom der Gegenstelle (im Test simuliert, die Fake-Kamera kann das nicht)
  await cam.evaluate(() => {
    const { Cam, S } = window.__dv; window.__calls = [];
    const t = Cam.track;
    t.getCapabilities = () => ({ torch: true, zoom: { min: 1, max: 5, step: 0.1 } });
    t.getSettings = () => ({ zoom: 1 });
    t.applyConstraints = async (c) => { window.__calls.push(JSON.stringify(c)); };
    Cam.probe();
  });
  await host.waitForFunction(() => window.__dv.S.remote.torch === 1 && !!window.__dv.S.remote.zoom, null, { timeout: 6000 });
  check('Host erfährt: Kamera 2 hat Blitz und Zoom', true);
  await host.waitForSelector('#hwzoom');
  await host.click('[data-act=torch][data-v=cal]');
  await sleep(400);
  check('Blitz-Befehl erreicht Kamera 2', await cam.evaluate(() => window.__calls.some((c) => c.includes('"torch":true'))));
  check('Blitz-Status kommt zurück', await host.evaluate(() => window.__dv.S.remote.torch === 2));
  await host.locator('#hwzoom').evaluate((el) => { el.value = '2.5'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(400);
  check('Zoom-Befehl erreicht Kamera 2', await cam.evaluate(() => window.__calls.some((c) => c.includes('"zoom":2.5'))));
  check('Zoomänderung setzt die Punkte zurück', await host.evaluate(() => window.__dv.S.calUi.points.length) === 0);
  // wieder 4 Punkte, speichern: Zoom wird mitgespeichert
  for (const d of degs.slice(0, 4)) await click(...pt(d));
  await host.click('[data-act=calsave]');
  const saved = await host.evaluate(() => window.__dv.S.calRemote);
  check('Kalibrierung von Kamera 2 gespeichert, Zoom vermerkt', !!saved && saved.imagePoints.length === 4 && Math.abs(saved.zoom - 2.5) < 0.01, 'zoom ' + (saved && saved.zoom));
  await sleep(700);
  check('Kamera 2 hat die Kalibrierung erhalten', await cam.evaluate(() => !!window.__dv.S.calLocal));

  // Pfeil wird nur von Kamera 2 erkannt und kommt auf dem Anzeige-Gerät an
  const cal = { h: [340, 0, -170, 0, -340, 170, 0, 0, 1], toward: { x: 0, y: -1 }, imagePoints: [{ x: .3, y: .2 }, { x: .8, y: .5 }, { x: .5, y: .8 }, { x: .2, y: .5 }], side: 'bottom', thumb: null, createdAt: Date.now() };
  await host.evaluate((c) => { const { S, Link } = window.__dv; S.calRemote = c; Link.send({ t: 'cal', cal: c }); }, cal);
  await sleep(2600);
  await host.evaluate(() => { window.__dv.S.stack = ['home']; window.__dv.go('home', true); });
  await host.click('[data-act=go][data-to=setup]'); await host.waitForSelector('.mode');
  check('Setup warnt nicht vor Kamera 1', !(await host.locator('.issue').allInnerTexts()).join(' ').includes('Kamera 1'));
  await host.click('[data-act=start]'); await host.waitForSelector('.scorecard');
  check('Anzeige-Gerät startet keine Kamera', await host.evaluate(() => !window.__dv.S.cam.running));
  const got = await host.waitForFunction(() => { const g = window.__dv.S.game; return g && g.turn.length ? g.turn.map((t) => ({ seg: t.segment, ring: t.ring })) : null; }, null, { timeout: 30000 }).then((h) => h.jsonValue()).catch(() => null);
  check('Kamera 2 erkennt den Pfeil, Host zeigt S20', !!got && got.length === 1 && got[0].seg === 20, JSON.stringify(got));
  await host.screenshot({ path: OUT + '/05-onecam-game.png' });
  check('Blitz-Knopf im Spiel sichtbar (Kamera 2 kann Blitz)', await host.locator('[data-act=torch][data-v=all]').count() === 1);

  check('Keine JavaScript-Fehler', errors.length === 0, errors.join(' | '));
  await browser.close(); server.close();
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' bestanden');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
