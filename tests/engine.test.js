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
  DV.CAL_TARGETS.forEach((t, i) => {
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
