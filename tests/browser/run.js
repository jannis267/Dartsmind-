// End-to-End-Test im Chromium mit zwei simulierten Handys. Aufruf: node tests/browser/run.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const mocks = require('./mocks.js');

const ROOT = path.resolve(__dirname, '../..');
const OUT = process.env.SHOTS || '/tmp/dv-shots';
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
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + path.join(__dirname, 'fake.y4m')],
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['camera'] });
  await ctx.route('**/peerjs.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.peer }));
  await ctx.route('**/qrcode.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.qr }));
  await ctx.route('**/jsQR.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: mocks.jsqr }));

  const errors = [];
  const host = await ctx.newPage();
  host.on('pageerror', (e) => errors.push('host: ' + e.message));
  host.on('console', (m) => { if (m.type() === 'error') errors.push('host console: ' + m.text()); });
  await host.goto(base);
  await host.waitForSelector('.hero');
  await host.screenshot({ path: OUT + '/01-home.png' });
  check('Startseite lädt ohne Fehler', errors.length === 0, errors.join(' | '));

  // Kopplung
  await host.click('[data-act=go][data-to=pairing]');
  await host.waitForSelector('.bigcode');
  await host.waitForFunction(() => /^\d{6}$/.test(document.querySelector('.bigcode').textContent));
  const code = await host.evaluate(() => window.__dv.S.link.code);
  check('Host zeigt 6-stelligen Code', /^\d{6}$/.test(code), code);
  await host.screenshot({ path: OUT + '/02-pairing-host.png' });

  const cam = await ctx.newPage();
  cam.on('pageerror', (e) => errors.push('cam: ' + e.message));
  cam.on('console', (m) => { if (m.type() === 'error') errors.push('cam console: ' + m.text()); });
  await cam.goto(base);
  await cam.click('[data-act=go][data-to=pairing]');
  await cam.click('[data-act=role][data-v=camera]');
  await cam.fill('#joincode', code);
  await cam.click('[data-act=join]');
  await host.waitForFunction(() => window.__dv.Link.connected(), null, { timeout: 8000 });
  await cam.waitForFunction(() => window.__dv.Link.connected(), null, { timeout: 8000 });
  check('Kamera 2 verbindet sich mit dem Host', true);
  await cam.waitForSelector('text=Kamera 2 aktiv');
  await cam.screenshot({ path: OUT + '/03-pairing-camera.png' });

  // Uhrenabgleich: beide Seiten haben unterschiedliche performance.now()-Nullpunkte
  await sleep(1200);
  const offset = await cam.evaluate(() => window.__dv.Link.offset);
  const diff = await Promise.all([host.evaluate(() => performance.now() / 1000), cam.evaluate(() => performance.now() / 1000)]);
  check('Uhrenabgleich stimmt auf <100 ms', Math.abs(diff[0] - (diff[1] + offset)) < 0.1, 'Versatz ' + offset.toFixed(3) + ' s');

  // Kalibrierung per UI: vier Punkte antippen
  await host.click('[data-act=go][data-to=calibration]');
  await host.waitForSelector('#calcvs');
  await host.waitForSelector('#calbox video');
  await sleep(500);
  const box = await host.locator('#calbox').boundingBox();
  const pts = [[0.55, 0.2], [0.8, 0.5], [0.45, 0.85], [0.2, 0.45]];
  for (const [nx, ny] of pts) { await host.mouse.click(box.x + nx * box.width, box.y + ny * box.height); await sleep(60); }
  check('Vier Kalibrierpunkte gesetzt', await host.evaluate(() => window.__dv.S.calUi.points.length) === 4);
  const saveEnabled = await host.evaluate(() => !document.querySelector('[data-act=calsave]').disabled);
  check('Speichern erst nach vier Punkten aktiv', saveEnabled);
  await host.screenshot({ path: OUT + '/04-calibration.png' });
  // Kamera 2 im Kalibrierbild: Vorschau muss ankommen
  await host.click('[data-act=calcam][data-v="1"]');
  await host.waitForFunction(() => !!window.__dv.S.remoteUrl, null, { timeout: 8000 });
  check('Vorschaubild von Kamera 2 kommt beim Host an', true);
  await host.screenshot({ path: OUT + '/05-calibration-cam2.png' });

  // Für die Erkennung eine bekannte Kalibrierung setzen (wie im Engine-Test)
  const cal = { h: [340, 0, -170, 0, -340, 170, 0, 0, 1], toward: { x: 0, y: -1 }, imagePoints: pts.map(([x, y]) => ({ x, y })), side: 'bottom', thumb: null, createdAt: Date.now() };
  await host.evaluate((c) => {
    const { S, Link, detector } = window.__dv;
    S.calLocal = c; detector.setCalibration(c); S.calRemote = c; Link.send({ t: 'cal', cal: c });
  }, cal);
  await sleep(600);
  check('Kamera 2 erhält die Kalibrierung vom Host', await cam.evaluate(() => !!window.__dv.S.calLocal));
  await sleep(2500);
  check('Host weiß, dass Kamera 2 kalibriert ist', await host.evaluate(() => window.__dv.S.remote.calibrated));
  check('Fusion erwartet zwei Kameras', await host.evaluate(() => window.__dv.fuser.expectsTwo));

  // Spiel starten
  await host.evaluate(() => { window.__dv.S.stack = ['home']; window.__dv.go('home', true); });
  await host.click('[data-act=go][data-to=setup]');
  await host.waitForSelector('.mode');
  await host.screenshot({ path: OUT + '/06-setup.png' });
  await host.click('[data-act=start]');
  await host.waitForSelector('.scorecard');
  await host.screenshot({ path: OUT + '/07-game-start.png' });

  // Erkennung: das Video zeigt irgendwann den Pfeil. Erwartet wird S20 (x≈0, y≈93 mm, Videorechteck endet bei Bildzeile 82).
  const got = await host.waitForFunction(() => {
    const g = window.__dv.S.game; return g && g.turn.length ? g.turn.map((t) => ({ seg: t.segment, ring: t.ring, conf: t.confidence, x: t.x, y: t.y, review: t.review })) : null;
  }, null, { timeout: 30000 }).then((h) => h.jsonValue()).catch(() => null);
  check('Pfeil wird automatisch erkannt', !!got, JSON.stringify(got));
  if (got) {
    check('Erkannter Wurf ist S20', got[0].seg === 20 && got[0].ring === 'single', `x=${got[0].x.toFixed(1)} y=${got[0].y.toFixed(1)} conf=${got[0].conf.toFixed(2)}`);
    check('Genau ein Wurf (kein Doppelzählen durch zwei Kameras)', got.length === 1);
    check('Wurf ist nicht als unsicher markiert', got[0].review === false);
  }
  await host.waitForSelector('.throw:not(.empty)');
  await host.screenshot({ path: OUT + '/08-game-detected.png' });
  check('Punktestand sinkt um 20', got && await host.evaluate(() => window.__dv.S.game.players[0].score) <= 481);

  // Pfeil wird im Video wieder entfernt -> Entnahme wird erkannt
  const removed = await host.waitForFunction(() => window.__dv.detector.knownCount === 0, null, { timeout: 20000 }).then(() => true).catch(() => false);
  check('Entnahme des Pfeils wird erkannt', removed);

  // Das Testvideo läuft in Schleife. Für die manuellen Tests die Erkennung abschalten und neu beginnen.
  for (const pg of [host, cam]) await pg.evaluate(() => window.__dv.detector.calibration = null);
  await host.evaluate(() => { const g = window.__dv.S.game; while (g.canUndo) g.undo(); window.__dv.refresh(); });
  check('Spiel zurückgesetzt auf 501', await host.evaluate(() => window.__dv.S.game.player.score) === 501);

  // Fehlenden Pfeil per Tipp auf die Scheibe ergänzen (T20), dann korrigieren (D20), dann rückgängig
  let svg = await host.locator('svg.board').boundingBox();
  const k = svg.width / 392;
  const tapMM = async (x, y) => { svg = await host.locator('svg.board').boundingBox(); await host.mouse.click(svg.x + svg.width / 2 + x * k, svg.y + svg.height / 2 - y * k); };
  await tapMM(0, 103);
  check('Tipp auf die Scheibe fügt T20 hinzu (Rest 441)', await host.evaluate(() => window.__dv.S.game.player.score) === 441);
  await host.click('.throw:not(.empty)');
  await tapMM(0, 166);
  const s = await host.evaluate(() => window.__dv.S.game.player.score);
  check('Korrektur des Wurfs zu D20 (Rest 461)', s === 461, 'Rest ' + s);
  await host.screenshot({ path: OUT + '/09-game-corrected.png' });
  await host.click('[data-act=undo]');
  check('Rückgängig stellt 501 wieder her', await host.evaluate(() => window.__dv.S.game.player.score) === 501);

  // Beenden-Dialog bleibt bei Neuzeichnen offen
  await host.click('[data-act=exit]');
  await host.evaluate(() => window.__dv.refresh());
  check('Beenden-Dialog bleibt offen', await host.locator('.dialog h2').count() === 1);
  await host.screenshot({ path: OUT + '/10-exit.png' });
  await host.click('[data-act=endgame]');
  await host.waitForSelector('.hero');
  check('Zurück auf der Startseite, Dialog weg', await host.locator('#overlay').isHidden());

  // Einstellungen und Spieler
  await host.click('[data-act=go][data-to=settings]');
  await host.waitForSelector('.seg');
  await host.screenshot({ path: OUT + '/11-settings.png' });
  await host.click('[data-act=setseg][data-key=theme][data-v=light]');
  await host.screenshot({ path: OUT + '/12-settings-light.png' });
  check('Heller Modus wird gesetzt', await host.evaluate(() => document.documentElement.dataset.theme) === 'light');

  // Hash-Beitritt (QR-Code öffnet die Seite mit #join=CODE)
  const third = await ctx.newPage();
  await third.goto(base + '#join=123456');
  await third.waitForSelector('.codeinput');
  check('Link mit #join= öffnet den Kamera-Beitritt', await third.evaluate(() => window.__dv.S.role) === 'camera');

  check('Keine JavaScript-Fehler im gesamten Ablauf', errors.length === 0, errors.join(' | '));
  await browser.close(); server.close();
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' bestanden');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
