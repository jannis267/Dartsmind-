const test = require('node:test');
const assert = require('node:assert/strict');
const DV = require('../engine.js');

const T = (n, ring) => DV.makeThrow(n, ring);

test('alle 20 Segmente und Ringe', () => {
  DV.ORDER.forEach((n, i) => {
    const p = DV.pointAt(i * 18, 130);
    const t = DV.classify(p.x, p.y);
    assert.equal(t.segment, n);
    assert.equal(t.ring, 'single');
  });
  const ring = (r) => { const p = DV.pointAt(0, r); return DV.classify(p.x, p.y).ring; };
  assert.equal(ring(50), 'single');
  assert.equal(ring(103), 'triple');
  assert.equal(ring(130), 'single');
  assert.equal(ring(166), 'double');
  assert.equal(ring(175), 'miss');
  assert.equal(DV.classify(0, 0).ring, 'bullseye');
  assert.equal(DV.classify(10, 0).ring, 'outerBull');
  assert.equal(DV.score(DV.classify(0, 103)), 60);
  assert.equal(DV.score(DV.classify(0, 0)), 50);
});

test('Homographie trifft die vier Kalibrierpunkte', () => {
  const pts = [{ x: 0.55, y: 0.2 }, { x: 0.8, y: 0.5 }, { x: 0.45, y: 0.85 }, { x: 0.2, y: 0.45 }];
  const cal = DV.makeCalibration(pts, 'bottom');
  DV.CAL_TARGETS.slice(0, 4).forEach((t, i) => {
    const r = DV.applyH(cal.h, pts[i].x, pts[i].y);
    assert.ok(Math.abs(r.x - t.x) < 0.01 && Math.abs(r.y - t.y) < 0.01);
  });
  const inv = DV.invertH(cal.h);
  const back = DV.applyH(inv, ...Object.values(DV.applyH(cal.h, 0.5, 0.5)));
  assert.ok(Math.abs(back.x - 0.5) < 1e-6 && Math.abs(back.y - 0.5) < 1e-6);
});

const mk = (mode, doubleOut = true, n = 2) =>
  new DV.Game({ mode, doubleOut }, Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + (i + 1) })));

test('X01: Wertung, Sperre nach 3 Darts, Spielerwechsel', () => {
  const g = mk('x501');
  g.apply(T(20, 'triple')); g.apply(T(20, 'triple')); g.apply(T(20, 'triple'));
  assert.equal(g.player.score, 321);
  assert.ok(g.locked);
  assert.equal(g.apply(T(1, 'single')), false);
  g.endTurn();
  assert.equal(g.current, 1);
  assert.equal(g.players[0].turns.at(-1).scored, 180);
});

test('X01: Bust stellt Rest wieder her', () => {
  const g = mk('x301');
  [1, 2, 3].forEach(() => g.apply(T(20, 'triple')));
  g.endTurn(); g.endTurn();
  g.apply(T(20, 'triple')); g.apply(T(20, 'triple'));
  assert.ok(g.busted);
  assert.equal(g.player.score, 121);
  g.endTurn();
  assert.equal(g.players[0].turns.at(-1).scored, 0);
});

test('X01: Double Out Sieg, Straight Out Sieg', () => {
  const g = mk('x301');
  [1, 2, 3].forEach(() => g.apply(T(20, 'triple')));
  g.endTurn(); g.endTurn();
  g.apply(T(20, 'triple')); g.apply(T(19, 'triple')); g.apply(T(2, 'double'));
  assert.equal(g.winner, 0);

  const s = mk('x301', false, 1);
  [1, 2, 3].forEach(() => s.apply(T(20, 'triple')));
  s.endTurn();
  s.apply(T(20, 'triple')); s.apply(T(20, 'triple'));
  assert.ok(!s.busted);
  s.apply(T(1, 'single'));
  assert.equal(s.winner, 0);
});

test('Undo, Korrektur, Löschen', () => {
  const g = mk('x501');
  g.apply(T(20, 'single')); g.apply(T(5, 'single'));
  g.replace(1, T(20, 'triple'));
  assert.equal(g.player.score, 501 - 20 - 60);
  g.remove(0);
  assert.equal(g.player.score, 441);
  g.undo();
  assert.equal(g.player.score, 501);
  assert.ok(!g.canUndo);

  g.apply(T(20, 'single')); g.endTurn();
  assert.equal(g.current, 1);
  g.undo();
  assert.equal(g.current, 0);
  assert.equal(g.player.score, 501);
});

test('Cricket und Around the Clock', () => {
  const c = mk('cricket');
  c.apply(T(20, 'triple')); c.apply(T(20, 'single'));
  assert.equal(c.player.marks[20], 3);
  assert.equal(c.player.points, 20);
  const a = mk('atc', true, 1);
  a.apply(T(1, 'single')); a.apply(T(5, 'single')); a.apply(T(2, 'double'));
  assert.equal(a.player.target, 3);
});

test('Checkout-Vorschläge entsprechen den Darts-Regeln', () => {
  assert.deepEqual(DV.suggestCheckout(40, 3, true), ['D20']);
  assert.deepEqual(DV.suggestCheckout(50, 3, true), ['Bull']);
  assert.deepEqual(DV.suggestCheckout(100, 3, true), ['T20', 'D20']);
  assert.equal(DV.suggestCheckout(1, 3, true), null);
  assert.equal(DV.suggestCheckout(100, 1, true), null);
  const bad = [];
  for (let r = 2; r <= 170; r++) if (!DV.suggestCheckout(r, 3, true)) bad.push(r);
  assert.deepEqual(bad, [159, 162, 163, 165, 166, 168, 169]);
});

/** Synthetisches Kamerabild: graue Fläche mit hellem Pfeil. */
function frame(w, h, ts, dart) {
  const px = new Uint8Array(w * h).fill(90);
  if (dart) for (let y = dart.y; y < dart.y + dart.len; y++) for (let x = dart.x; x < dart.x + 5; x++) px[y * w + x] = 230;
  return { w, h, px, ts };
}

test('Detektor findet einen neu eingesteckten Pfeil und dessen Entnahme', () => {
  const w = 320, h = 180;
  const d = new DV.Detector();
  const events = [];
  d.onEvent = (e) => events.push(e);
  d.setCalibration({ h: [340, 0, -170, 0, -340, 170, 0, 0, 1], toward: { x: 0, y: -1 }, imagePoints: [], thumb: null });

  let t = 0;
  const feed = (dart, n) => { for (let i = 0; i < n; i++) { d.process(frame(w, h, t, dart)); t += 0.05; } };
  feed(null, 5);
  feed({ x: 100, y: 60, len: 30 }, 1);   // Bewegung
  feed({ x: 160, y: 80, len: 40 }, 10);  // ruhig -> Auswertung
  const obs = events.filter((e) => e.type === 'obs');
  assert.equal(obs.length, 1);
  assert.ok(obs[0].obs.conf > 0.3);
  assert.equal(d.knownCount, 1);
  // Spitze unten (nächster Punkt zur Kamera, Kamera unten): y des Bildes ~ (80+40)/180
  const expectedY = -340 * (120 / 180) + 170;
  assert.ok(Math.abs(obs[0].obs.y - expectedY) < 12, `y=${obs[0].obs.y} erwartet ~${expectedY}`);

  // Pfeil wird entnommen
  feed({ x: 100, y: 60, len: 1 }, 1);
  feed(null, 10);
  assert.equal(events.filter((e) => e.type === 'removed').length, 1);
  assert.equal(d.knownCount, 0);
});

test('Fusion: zwei Kameras stimmen überein, nur eine Kamera, Widerspruch', async () => {
  const f = new DV.Fuser();
  f.window = 80;
  f.expectsTwo = true;
  const out = [];
  f.onThrow = (t) => out.push(t);
  f.ingest({ cam: 1, x: 0, y: 130, conf: 0.8, ts: 1 });
  f.ingest({ cam: 2, x: 4, y: 131, conf: 0.8, ts: 1.05 });
  assert.equal(out.length, 1);
  assert.equal(out[0].segment, 20);
  assert.ok(out[0].confidence > 0.8 && !out[0].review);

  f.ingest({ cam: 1, x: 0, y: 130, conf: 0.9, ts: 5 });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(out.length, 2);
  assert.ok(out[1].confidence < 0.9);

  f.ingest({ cam: 1, x: 0, y: 130, conf: 0.9, ts: 9 });
  f.ingest({ cam: 2, x: 80, y: 40, conf: 0.5, ts: 9.01 });
  assert.equal(out.length, 3);
  assert.ok(out[2].review);
});


// ───────── Neue Funktionen: Genauigkeit

function rng(seed) { // Mulberry32, damit die Tests wiederholbar sind
  let a = seed >>> 0;
  return () => { a += 0x6D2B79F5; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('Kalibrierung: acht Punkte sind genauer als vier, und rms spiegelt die Abweichung', () => {
  // echte Perspektive: Scheibe -> Bild über eine bekannte Homographie
  const boardPts = [{ x: -170, y: 170 }, { x: 170, y: 170 }, { x: 170, y: -170 }, { x: -170, y: -170 }];
  const imgPts = [{ x: 0.28, y: 0.25 }, { x: 0.74, y: 0.22 }, { x: 0.82, y: 0.78 }, { x: 0.2, y: 0.82 }];
  const hBI = DV.solveHomography(boardPts, imgPts);      // Scheibe -> Bild
  const toImg = (t) => DV.applyH(hBI, t.x, t.y);
  const rnd = rng(7);
  const noise = (s) => (rnd() - 0.5) * 2 * s;
  let err4 = 0, err8 = 0, trials = 40;
  const tests = Array.from({ length: 60 }, () => DV.pointAt(rnd() * 360, rnd() * 160));
  for (let k = 0; k < trials; k++) {
    const tap = DV.CAL_TARGETS.map((t) => { const p = toImg(t); return { x: p.x + noise(0.004), y: p.y + noise(0.004) }; });
    const c4 = DV.makeCalibration(tap.slice(0, 4), 'bottom');
    const c8 = DV.makeCalibration(tap, 'bottom');
    for (const bp of tests) {
      const ip = toImg(bp);
      const r4 = DV.applyH(c4.h, ip.x, ip.y), r8 = DV.applyH(c8.h, ip.x, ip.y);
      err4 += Math.hypot(r4.x - bp.x, r4.y - bp.y); err8 += Math.hypot(r8.x - bp.x, r8.y - bp.y);
    }
  }
  err4 /= trials * tests.length; err8 /= trials * tests.length;
  assert.ok(err8 < err4 * 0.85, `8 Punkte ${err8.toFixed(2)} mm, 4 Punkte ${err4.toFixed(2)} mm`);
  const clean = DV.makeCalibration(DV.CAL_TARGETS.map(toImg), 'bottom');
  assert.ok(clean.rms < 0.01, 'rms ohne Rauschen ~0, ist ' + clean.rms);
  const noisy = DV.makeCalibration(DV.CAL_TARGETS.map((t) => { const p = toImg(t); return { x: p.x + noise(0.004), y: p.y + noise(0.004) }; }), 'bottom');
  assert.ok(noisy.rms > 0.3 && noisy.rms < 6, 'rms mit Rauschen plausibel: ' + noisy.rms);
  assert.equal(clean.n, 8);
  assert.equal(DV.wireName(9), 'Draht zwischen 20 und 1');
  assert.equal(DV.wireName(333), 'Draht zwischen 12 und 5');
});

test('Bildpunktgröße wird kleiner, wenn die Scheibe das Bild mehr füllt (Zoom)', () => {
  const mk = (r) => DV.makeCalibration([0, 1, 2, 3].map((i) => { const a = (9 + 90 * i) * Math.PI / 180; return { x: 0.5 + r * Math.sin(a), y: 0.5 - r * Math.cos(a) * 0.56 }; }), 'bottom');
  const small = DV.boardPixelSize(mk(0.2), 640, 360), big = DV.boardPixelSize(mk(0.4), 640, 360);
  assert.ok(big < small * 0.6, `${big.toFixed(2)} vs ${small.toFixed(2)} mm/px`);
});

test('Spitze: genau auf <1 mm, auch mit Bildrauschen (640 Pixel Breite)', () => {
  const w = 640, h = 360;
  const rnd = rng(3);
  const mkFrame = (ts, dart) => {
    const px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 95 + (y * 20) / h + (rnd() - 0.5) * 16;
      if (dart && y >= 2 && y < 82 && x >= 314 && x < 326) v = 235 + (rnd() - 0.5) * 10;
      px[y * w + x] = Math.max(0, Math.min(255, v));
    }
    return { w, h, px, ts };
  };
  const d = new DV.Detector();
  const obs = [];
  d.onEvent = (e) => { if (e.type === 'obs') obs.push(e.obs); };
  d.setCalibration({ h: [340, 0, -170, 0, -340, 170, 0, 0, 1], toward: { x: 0, y: -1 }, imagePoints: [], thumb: null });
  let t = 0;
  for (let i = 0; i < 6; i++) { d.process(mkFrame(t, false)); t += 0.05; }
  d.process(mkFrame(t, true)); t += 0.05;
  for (let i = 0; i < 10; i++) { d.process(mkFrame(t, true)); t += 0.05; }
  assert.equal(obs.length, 1);
  const truthY = 170 - 340 * 82 / 360;    // Unterkante der Pfeilspitze bei Bildzeile 82
  assert.ok(Math.abs(obs[0].y - truthY) < 1.0, `y ${obs[0].y.toFixed(2)} statt ${truthY.toFixed(2)}`);
  assert.ok(Math.abs(obs[0].x) < 0.8, `x ${obs[0].x.toFixed(2)}`);
  assert.ok(obs[0].dy < -0.9, 'Blickrichtung zeigt zur Kamera');
});

test('Fusion: zwei Kameras im rechten Winkel sind genauer als eine', () => {
  const f = new DV.Fuser(); f.expectsTwo = true; f.window = 50;
  const out = [];
  f.onThrow = (t) => out.push(t);
  // Wahre Position (0, 130). Jede Kamera irrt vor allem längs ihrer Blickrichtung.
  f.ingest({ cam: 1, x: 0.2, y: 133, conf: 0.9, ts: 1, dx: 0, dy: 1 });     // Kamera oben: Fehler in y
  f.ingest({ cam: 2, x: 3, y: 130.2, conf: 0.9, ts: 1.01, dx: 1, dy: 0 });  // Kamera rechts: Fehler in x
  assert.equal(out.length, 1);
  const t = out[0];
  assert.ok(Math.hypot(t.x - 0, t.y - 130) < 1.2, `Fehler ${Math.hypot(t.x, t.y - 130).toFixed(2)} mm`);
  assert.ok(t.sigma < 1.5, 'Unsicherheit ' + t.sigma);
});

test('Wurf am Draht: Alternative wird genannt, eine Kamera fragt nach', () => {
  const f = new DV.Fuser(); f.expectsTwo = false;
  const out = [];
  f.onThrow = (t) => out.push(t);
  f.ingest({ cam: 1, x: 0, y: 106.8, conf: 0.9, ts: 1, dx: 0, dy: -1 });   // 0,2 mm vor der Triple-Außenkante
  const t = out[0];
  assert.equal(t.ring, 'triple');
  assert.ok(t.alt && t.alt.ring === 'single' && t.alt.segment === 20, JSON.stringify(t.alt));
  assert.ok(t.review, 'bei einer Kamera als Rückfrage');
  f.ingest({ cam: 1, x: 0, y: 130, conf: 0.9, ts: 2, dx: 0, dy: -1 });
  assert.ok(!out[1].alt && !out[1].review, 'mitten im Feld keine Rückfrage');
});
