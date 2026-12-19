/* DartVision Engine: Geometrie, Kalibrierung, Spiellogik, Checkout, Pfeil-Detektor, Wurf-Fusion.
   Reines JavaScript ohne Browser-Abhängigkeiten, läuft im Browser (window.DV) und in Node (Tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DV = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ───────────────────────── Scheibengeometrie (mm, Mitte 0/0, y nach oben, 20 oben)

  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, outerBull: 15.9, tripleIn: 99, tripleOut: 107, doubleIn: 162, doubleOut: 170 };
  const RING_RADII = [R.bull, R.outerBull, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut];
  const MULT = { miss: 0, single: 1, double: 2, triple: 3, outerBull: 1, bullseye: 2 };

  function angleDeg(x, y) {
    let d = Math.atan2(x, y) * 180 / Math.PI;
    if (d < 0) d += 360;
    return d;
  }

  function pointAt(angle, radius) {
    const t = angle * Math.PI / 180;
    return { x: radius * Math.sin(t), y: radius * Math.cos(t) };
  }

  let idCounter = 0;
  function newId() { idCounter += 1; return Date.now().toString(36) + '-' + idCounter; }

  function makeThrow(segment, ring, extra) {
    return Object.assign({ id: newId(), segment, ring, x: null, y: null, confidence: 1, manual: false, review: false }, extra || {});
  }

  function classify(x, y, confidence, manual) {
    const t = makeThrow(0, 'miss', { x, y, confidence: confidence === undefined ? 1 : confidence, manual: !!manual });
    const r = Math.hypot(x, y);
    if (r > R.doubleOut) return t;
    if (r <= R.bull) { t.segment = 25; t.ring = 'bullseye'; return t; }
    if (r <= R.outerBull) { t.segment = 25; t.ring = 'outerBull'; return t; }
    const deg = angleDeg(x, y);
    const idx = Math.floor(((deg + 9) % 360) / 18) % 20;
    t.segment = ORDER[idx];
    if (r <= R.tripleIn) t.ring = 'single';
    else if (r <= R.tripleOut) t.ring = 'triple';
    else if (r <= R.doubleIn) t.ring = 'single';
    else t.ring = 'double';
    return t;
  }

  function score(t) {
    switch (t.ring) {
      case 'miss': return 0;
      case 'outerBull': return 25;
      case 'bullseye': return 50;
      default: return t.segment * MULT[t.ring];
    }
  }
  const isDouble = (t) => t.ring === 'double' || t.ring === 'bullseye';
  function numberOf(t) {
    if (t.ring === 'miss') return 0;
    if (t.ring === 'outerBull' || t.ring === 'bullseye') return 25;
    return t.segment;
  }
  function label(t) {
    switch (t.ring) {
      case 'miss': return 'Miss';
      case 'outerBull': return '25';
      case 'bullseye': return 'Bull';
      case 'single': return 'S' + t.segment;
      case 'double': return 'D' + t.segment;
      default: return 'T' + t.segment;
    }
  }

  /** Abstand (mm) zum nächsten Draht (Ring oder Segmentgrenze). */
  function boundaryDistance(x, y) {
    const r = Math.hypot(x, y);
    let best = Infinity;
    for (const radius of RING_RADII) best = Math.min(best, Math.abs(r - radius));
    if (r > R.outerBull && r <= R.doubleOut) {
      const deg = angleDeg(x, y);
      let off = (deg - 9) % 18;
      if (off < 0) off += 18;
      best = Math.min(best, Math.min(off, 18 - off) * Math.PI / 180 * r);
    }
    return best;
  }

  // ───────────────────────── Homographie

  function gaussSolve(matrix, rhs) {
    const n = rhs.length;
    const a = matrix.map((row) => row.slice());
    const b = rhs.slice();
    for (let col = 0; col < n; col++) {
      let pivot = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
      if (Math.abs(a[pivot][col]) < 1e-12) return null;
      if (pivot !== col) { [a[pivot], a[col]] = [a[col], a[pivot]]; [b[pivot], b[col]] = [b[col], b[pivot]]; }
      for (let r = col + 1; r < n; r++) {
        const f = a[r][col] / a[col][col];
        if (f === 0) continue;
        for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
        b[r] -= f * b[col];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let c = r + 1; c < n; c++) s -= a[r][c] * x[c];
      x[r] = s / a[r][r];
    }
    return x;
  }

  /** src, dst: Arrays von {x,y}. Gibt 9 Werte (zeilenweise) oder null zurück. */
  function solveHomography(src, dst) {
    const n = src.length;
    if (n < 4 || dst.length !== n) return null;
    const scale = 100;
    const ata = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const atb = new Array(8).fill(0);
    const acc = (row, rhs) => {
      for (let r = 0; r < 8; r++) {
        atb[r] += row[r] * rhs;
        for (let c = 0; c < 8; c++) ata[r][c] += row[r] * row[c];
      }
    };
    for (let k = 0; k < n; k++) {
      const x = src[k].x, y = src[k].y;
      const u = dst[k].x / scale, v = dst[k].y / scale;
      acc([x, y, 1, 0, 0, 0, -x * u, -y * u], u);
      acc([0, 0, 0, x, y, 1, -x * v, -y * v], v);
    }
    const sol = gaussSolve(ata, atb);
    if (!sol) return null;
    const h = sol.concat([1]);
    for (let i = 0; i < 6; i++) h[i] *= scale;
    return h;
  }

  function applyH(h, x, y) {
    const w = h[6] * x + h[7] * y + h[8];
    const d = Math.abs(w) < 1e-12 ? 1e-12 : w;
    return { x: (h[0] * x + h[1] * y + h[2]) / d, y: (h[3] * x + h[4] * y + h[5]) / d };
  }

  function invertH(h) {
    const [a, b, c, d, e, f, g, i, j] = h;
    const det = a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
    if (Math.abs(det) < 1e-14) return null;
    const inv = [
      e * j - f * i, c * i - b * j, b * f - c * e,
      f * g - d * j, a * j - c * g, c * d - a * f,
      d * i - e * g, b * g - a * i, a * e - b * d,
    ].map((v) => v / det);
    const nrm = inv[8];
    return Math.abs(nrm) < 1e-14 ? inv : inv.map((v) => v / nrm);
  }

  // ───────────────────────── Kalibrierung

  /** Beschriftung des Drahts zwischen zwei Segmenten bei Winkel 9 + 18·k Grad. */
  function wireName(angle) {
    const k = Math.round((angle - 9) / 18);
    return 'Draht zwischen ' + ORDER[((k % 20) + 20) % 20] + ' und ' + ORDER[(((k + 1) % 20) + 20) % 20];
  }

  /** Außen am Doppelring. Die ersten vier ergeben die Grundkalibrierung, alle acht die genaue. */
  const CAL_TARGETS = [9, 99, 189, 279, 63, 153, 243, 333].map((angle) =>
    Object.assign({ name: wireName(angle), angle }, pointAt(angle, R.doubleOut)));

  const SIDE_VECTORS = { top: [0, 1], right: [1, 0], bottom: [0, -1], left: [-1, 0] };

  /** Größe eines Bildpunktes auf der Scheibe in mm (Mittel aus Breite und Höhe) an der Bildstelle (nx, ny). */
  function mmPerPixel(h, w, hgt, nx, ny) {
    const a = applyH(h, nx, ny), b = applyH(h, nx + 1 / w, ny), c = applyH(h, nx, ny + 1 / hgt);
    return (Math.hypot(a.x - b.x, a.y - b.y) + Math.hypot(a.x - c.x, a.y - c.y)) / 2;
  }

  /** Bildpunktgröße im Scheibenmittelpunkt für ein Analysebild der Größe w × h. */
  function boardPixelSize(cal, w, h) {
    const inv = invertH(cal.h);
    if (!inv) return 1;
    const c = applyH(inv, 0, 0);
    return mmPerPixel(cal.h, w, h, c.x, c.y);
  }

  /** imagePoints: 4 bis 8 × {x,y} (normiert 0..1), in der Reihenfolge von CAL_TARGETS. side: auto|top|right|bottom|left. */
  function makeCalibration(imagePoints, side, zoom) {
    const n = imagePoints.length;
    if (n < 4 || n > CAL_TARGETS.length) return null;
    const targets = CAL_TARGETS.slice(0, n);
    const h = solveHomography(imagePoints, targets.map((t) => ({ x: t.x, y: t.y })));
    if (!h) return null;
    // Passgenauigkeit: Abweichung (mm) zwischen Sollpunkt und abgebildetem Punkt. Bei genau 4 Punkten immer ~0.
    let sum = 0;
    imagePoints.forEach((p, i) => { const r = applyH(h, p.x, p.y); sum += Math.pow(r.x - targets[i].x, 2) + Math.pow(r.y - targets[i].y, 2); });
    const rms = Math.sqrt(sum / n);
    let dir = SIDE_VECTORS[side] || [0, -1];
    if (!SIDE_VECTORS[side]) {
      const near = applyH(h, 0.5, 0.9);
      const far = applyH(h, 0.5, 0.1);
      const vx = near.x - far.x, vy = near.y - far.y;
      const len = Math.hypot(vx, vy);
      if (len > 1e-6) dir = [vx / len, vy / len];
    }
    return {
      h, toward: { x: dir[0], y: dir[1] },
      imagePoints: imagePoints.map((p) => ({ x: p.x, y: p.y })),
      side: side || 'auto', thumb: null, createdAt: Date.now(), n, rms, zoom: zoom || null,
    };
  }

  // ───────────────────────── Checkout

  const pref = [20, 16, 8, 10, 12, 18, 14, 6, 4, 2, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const range = (a, b, step) => { const o = []; for (let i = a; step > 0 ? i <= b : i >= b; i += step) o.push(i); return o; };
  const TRIPLES = range(20, 1, -1).map((n) => ({ label: 'T' + n, value: 3 * n }));
  const SINGLES = range(20, 1, -1).map((n) => ({ label: 'S' + n, value: n }));
  const DOUBLES = pref.map((n) => ({ label: 'D' + n, value: 2 * n }));
  const BULL = { label: 'Bull', value: 50 };
  const OUTER = { label: '25', value: 25 };
  const OPENERS = TRIPLES.concat([BULL, OUTER], SINGLES);
  const FINALS_DOUBLE = DOUBLES.concat([BULL]);
  const FINALS_STRAIGHT = TRIPLES.concat(DOUBLES, [BULL, OUTER], SINGLES);

  function suggestCheckout(remaining, dartsLeft, doubleOut) {
    if (dartsLeft < 1 || remaining < 1) return null;
    const finals = doubleOut ? FINALS_DOUBLE : FINALS_STRAIGHT;
    if (doubleOut && remaining < 2) return null;
    let f = finals.find((d) => d.value === remaining);
    if (f) return [f.label];
    if (dartsLeft >= 2) {
      for (const a of OPENERS) {
        if (a.value >= remaining) continue;
        f = finals.find((d) => d.value === remaining - a.value);
        if (f) return [a.label, f.label];
      }
    }
    if (dartsLeft >= 3) {
      for (const a of OPENERS) {
        if (a.value >= remaining) continue;
        for (const b of OPENERS) {
          if (a.value + b.value >= remaining) continue;
          f = finals.find((d) => d.value === remaining - a.value - b.value);
          if (f) return [a.label, b.label, f.label];
        }
      }
    }
    return null;
  }

  // ───────────────────────── Spiel

  const MODES = {
    x301: { title: '301', x01: true, start: 301 },
    x501: { title: '501', x01: true, start: 501 },
    cricket: { title: 'Cricket', x01: false, start: 0 },
    atc: { title: 'Around the Clock', x01: false, start: 0 },
  };
  const CRICKET_NUMBERS = [20, 19, 18, 17, 16, 15, 25];
  const clone = (o) => JSON.parse(JSON.stringify(o));

  class Game {
    /** config: {mode, doubleOut}, players: [{id, name}] */
    constructor(config, players) {
      this.config = { mode: config.mode, doubleOut: config.doubleOut !== false };
      this.players = players.map((p) => ({
        id: p.id, name: p.name,
        score: MODES[config.mode].x01 ? MODES[config.mode].start : 0,
        marks: {}, points: 0, target: 1, turns: [],
      }));
      this.current = 0;
      this.turn = [];
      this.locked = false;
      this.busted = false;
      this.winner = null;
      this.turnStart = clone(this.players);
      this.completed = [];
    }

    get x01() { return MODES[this.config.mode].x01; }
    get player() { return this.players[this.current]; }
    get finished() { return this.winner !== null; }
    get dartsLeft() { return this.locked ? 0 : Math.max(0, 3 - this.turn.length); }
    get canUndo() { return this.turn.length > 0 || this.completed.length > 0; }

    /** Wertet einen Wurf. false, wenn Aufnahme beendet oder Spiel vorbei. */
    apply(t) {
      if (this.locked || this.winner !== null) return false;
      this._applyInternal(t);
      return true;
    }

    replace(index, t) {
      if (index < 0 || index >= this.turn.length) return;
      const list = this.turn.slice();
      list[index] = Object.assign({}, t, { id: this.turn[index].id });
      this._rebuild(list);
    }

    remove(index) {
      if (index < 0 || index >= this.turn.length) return;
      const list = this.turn.slice();
      list.splice(index, 1);
      this._rebuild(list);
    }

    endTurn() {
      const scored = this.x01 && !this.busted ? this.turn.reduce((s, t) => s + score(t), 0) : 0;
      this.completed.push({ startPlayers: clone(this.turnStart), startCurrent: this.current, darts: this.turn.slice() });
      this.players[this.current].turns.push({
        darts: this.turn.slice(), scored, busted: this.busted,
        checkout: this.winner === this.current && this.x01,
      });
      if (this.winner === null) this.current = (this.current + 1) % this.players.length;
      this.turn = [];
      this.locked = false;
      this.busted = false;
      this.turnStart = clone(this.players);
    }

    undo() {
      if (this.turn.length === 0) {
        const last = this.completed.pop();
        if (!last) return;
        this.players = clone(last.startPlayers);
        this.current = last.startCurrent;
        this.turnStart = clone(last.startPlayers);
        this._rebuild(last.darts.slice(0, -1));
      } else {
        this._rebuild(this.turn.slice(0, -1));
      }
    }

    _rebuild(list) {
      this.players = clone(this.turnStart);
      this.winner = null;
      this.turn = [];
      this.locked = false;
      this.busted = false;
      for (const t of list) {
        if (this.locked || this.winner !== null) break;
        this._applyInternal(t);
      }
    }

    _applyInternal(t) {
      this.turn.push(t);
      if (this.x01) this._x01(t);
      else if (this.config.mode === 'cricket') this._cricket(t);
      else this._atc(t);
      if (this.turn.length >= 3) this.locked = true;
    }

    _x01(t) {
      const startOfTurn = this.turnStart[this.current].score;
      const remaining = this.players[this.current].score - score(t);
      let bust = remaining < 0;
      if (this.config.doubleOut) {
        if (remaining === 1) bust = true;
        if (remaining === 0 && !isDouble(t)) bust = true;
      }
      if (bust) {
        this.players[this.current].score = startOfTurn;
        this.busted = true;
        this.locked = true;
      } else {
        this.players[this.current].score = remaining;
        if (remaining === 0) { this.winner = this.current; this.locked = true; }
      }
    }

    _cricket(t) {
      const n = numberOf(t);
      if (!CRICKET_NUMBERS.includes(n)) return;
      const p = this.players[this.current];
      const existing = p.marks[n] || 0;
      const total = existing + MULT[t.ring];
      p.marks[n] = Math.min(3, total);
      if (total > 3) {
        const extra = total - Math.max(existing, 3);
        const opponentOpen = this.players.some((o, i) => i !== this.current && (o.marks[n] || 0) < 3);
        if (opponentOpen) p.points += extra * n;
      }
      if (this._cricketWon(this.current)) { this.winner = this.current; this.locked = true; }
    }

    _cricketWon(index) {
      const p = this.players[index];
      if (CRICKET_NUMBERS.some((n) => (p.marks[n] || 0) < 3)) return false;
      return !this.players.some((o, i) => i !== index && o.points > p.points);
    }

    _atc(t) {
      const p = this.players[this.current];
      const target = p.target;
      const hit = target <= 20
        ? (t.ring === 'single' || t.ring === 'double' || t.ring === 'triple') && t.segment === target
        : t.ring === 'outerBull' || t.ring === 'bullseye';
      if (hit) {
        p.target = target + 1;
        if (p.target > 21) { this.winner = this.current; this.locked = true; }
      }
    }
  }

  function playerStats(p) {
    const darts = p.turns.reduce((s, t) => s + t.darts.length, 0);
    const points = p.turns.reduce((s, t) => s + t.scored, 0);
    return { darts, points, average: darts === 0 ? 0 : points / darts * 3 };
  }

  // ───────────────────────── Pfeil-Detektor

  /** Frame: {w, h, px: Uint8Array|Uint8ClampedArray (Helligkeit), ts: Sekunden} */
  function thumbnail(frame, tw, th) {
    tw = tw || 32; th = th || 18;
    const out = new Uint8Array(tw * th);
    for (let ty = 0; ty < th; ty++) {
      const y0 = Math.floor(ty * frame.h / th);
      const y1 = Math.max(y0 + 1, Math.floor((ty + 1) * frame.h / th));
      for (let tx = 0; tx < tw; tx++) {
        const x0 = Math.floor(tx * frame.w / tw);
        const x1 = Math.max(x0 + 1, Math.floor((tx + 1) * frame.w / tw));
        let sum = 0, count = 0;
        for (let y = y0; y < y1; y++) {
          const row = y * frame.w;
          for (let x = x0; x < x1; x++) { sum += frame.px[row + x]; count++; }
        }
        out[ty * tw + tx] = count ? Math.floor(sum / count) : 0;
      }
    }
    return out;
  }

  function thumbDiff(a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }

  function meanLuma(frame) {
    let sum = 0, count = 0;
    for (let i = 0; i < frame.px.length; i += 7) { sum += frame.px[i]; count++; }
    return count ? sum / count : 0;
  }

  /**
   * Erkennt neu eingesteckte Pfeile per Differenzbild.
   * Referenz und Auswertebild sind Mittelwerte mehrerer Bilder (weniger Rauschen). Flächen- und Rundungswerte
   * gelten für 320 Pixel Breite und werden mit der echten Bildbreite skaliert.
   */
  class Detector {
    constructor() {
      this.cameraId = 1;
      this.cfg = {
        diffThreshold: 28, motionThreshold: 20, motionFraction: 0.002, stableFrames: 6,
        minArea: 45, maxArea: 5000, largeChangeFraction: 0.06, rebaselineAfterStableFrames: 40, refFrames: 4,
      };
      this.timeConverter = (t) => t;
      this.onEvent = null;
      this.calibration = null;
      this._reset();
      this._lastMovedWarning = -1e9;
    }

    _reset() {
      this.reference = null;
      this.previous = null;
      this.known = [];
      this.stable = 0;
      this.sawMotion = false;
      this.pendingLarge = false;
      this.acc = null;
      this.accN = 0;
    }

    setCalibration(cal) { this.calibration = cal; this._reset(); }
    resetBaseline() { this._reset(); }
    setSensitivity(level) { this.cfg.diffThreshold = level === 0 ? 38 : level === 2 ? 20 : 28; }
    get knownCount() { return this.known.length; }
    _emit(e) { if (this.onEvent) this.onEvent(e); }

    _accAdd(frame) {
      if (!this.acc || this.acc.length !== frame.px.length) { this.acc = new Uint16Array(frame.px.length); this.accN = 0; }
      const a = this.acc, p = frame.px;
      for (let i = 0; i < p.length; i++) a[i] += p[i];
      this.accN++;
    }
    _accReset() { this.accN = 0; if (this.acc) this.acc.fill(0); }
    _accFrame(frame) {
      if (!this.accN || !this.acc) return frame;
      const n = this.accN, out = new Uint8Array(this.acc.length);
      for (let i = 0; i < out.length; i++) out[i] = Math.round(this.acc[i] / n);
      return { w: frame.w, h: frame.h, px: out, ts: frame.ts };
    }

    process(frame) {
      const cal = this.calibration;
      if (!cal) return;
      const cfg = this.cfg;
      if (this.reference && (this.reference.w !== frame.w || this.reference.h !== frame.h)) this._reset();

      if (!this.reference) {
        // Referenzbild aus mehreren ruhigen Bildern mitteln
        if (this.previous && this._changedFraction(this.previous, frame, cfg.motionThreshold) > cfg.motionFraction) this._accReset();
        this._accAdd(frame);
        this.previous = frame;
        if (this.accN >= cfg.refFrames) { this.reference = this._accFrame(frame); this._accReset(); }
        return;
      }

      const moving = this._changedFraction(this.previous, frame, cfg.motionThreshold) > cfg.motionFraction;
      this.previous = frame;
      if (moving) { this.stable = 0; this.sawMotion = true; this._accReset(); return; }
      this.stable += 1;
      const accLimit = this.pendingLarge ? cfg.rebaselineAfterStableFrames : cfg.stableFrames;
      if (this.stable >= 2 && this.stable <= accLimit) this._accAdd(frame);

      if (this.pendingLarge && this.stable === cfg.rebaselineAfterStableFrames) {
        // Dauerhafte große Änderung (Licht, Kamera angestoßen): neu referenzieren
        const avg = this._accFrame(frame);
        this._accReset();
        this.reference = avg;
        this.known = [];
        this.pendingLarge = false;
        this._maybeMoved(avg, cal, true);
        return;
      }
      if (this.stable === cfg.stableFrames && this.sawMotion) {
        this.sawMotion = false;
        const avg = this._accFrame(frame);
        this._accReset();
        this._evaluate(avg, this.reference, cal);
      }
    }

    _changedFraction(a, b, threshold) {
      const count = a.w * a.h;
      if (!count) return 0;
      let changed = 0, n = 0;
      for (let i = 0; i < count; i += 2) {
        if (Math.abs(a.px[i] - b.px[i]) > threshold) changed++;
        n++;
      }
      return changed / n;
    }

    _evaluate(frame, ref, cal) {
      const cfg = this.cfg;
      const w = frame.w, h = frame.h, count = w * h;
      const sc2 = Math.pow(w / 320, 2);
      const diff = new Uint8Array(count);
      const mask = new Uint8Array(count);
      let changed = 0;
      for (let i = 0; i < count; i++) {
        const d = Math.abs(frame.px[i] - ref.px[i]);
        diff[i] = d > 255 ? 255 : d;
        if (d > cfg.diffThreshold) { mask[i] = 1; changed++; }
      }
      if (changed / count > cfg.largeChangeFraction) { this.pendingLarge = true; return; }
      this.pendingLarge = false;

      const cleaned = this._erode(mask, w, h);
      const blobs = this._blobs(cleaned, w, h, Math.round(cfg.maxArea * sc2 * 2))
        .filter((b) => b.pixels.length >= cfg.minArea * sc2 && b.pixels.length <= cfg.maxArea * sc2)
        .sort((a, b) => b.pixels.length - a.pixels.length);

      let removals = 0;
      const accepted = [];
      for (const blob of blobs) {
        const k = this._knownIndex(blob, Math.sqrt(sc2));
        if (k >= 0) {
          const ratio = blob.pixels.length / Math.max(1, this.known[k].area);
          if (ratio < 1.5) { this.known.splice(k, 1); removals++; continue; }
          accepted.push({ blob, overlap: true });
        } else {
          accepted.push({ blob, overlap: false });
        }
        if (accepted.length === 3) break;
      }
      if (removals > 0) this._emit({ type: 'removed', remaining: this.known.length });

      for (const item of accepted) {
        const grown = this._grow(item.blob.pixels, mask, w, h);
        const tip = this.estimateTip(item.blob, w, h, cal, diff, grown);
        if (!tip) continue;
        let conf = tip.confidence;
        if (item.overlap) conf *= 0.7;
        this.known.push({ minX: item.blob.minX, maxX: item.blob.maxX, minY: item.blob.minY, maxY: item.blob.maxY, area: item.blob.pixels.length });
        this._emit({
          type: 'obs',
          obs: { cam: this.cameraId, x: tip.x, y: tip.y, conf, ts: this.timeConverter(frame.ts), area: item.blob.pixels.length, overlap: item.overlap, dx: tip.dx, dy: tip.dy },
        });
      }
      if (accepted.length === 0 && removals === 0) this._maybeMoved(frame, cal, false);
      this.reference = frame;
    }

    _maybeMoved(frame, cal, force) {
      if (!cal.thumb) return;
      const diff = thumbDiff(Uint8Array.from(cal.thumb), thumbnail(frame));
      const now = frame.ts;
      if (now - this._lastMovedWarning <= 20) return;
      if (diff > 30 || (force && diff > 18)) {
        this._lastMovedWarning = now;
        this._emit({ type: 'moved' });
      }
    }

    _knownIndex(blob, scale) {
      const pad = 4 * scale;
      const cx = (blob.minX + blob.maxX) / 2, cy = (blob.minY + blob.maxY) / 2;
      for (let i = 0; i < this.known.length; i++) {
        const k = this.known[i];
        if (cx >= k.minX - pad && cx <= k.maxX + pad && cy >= k.minY - pad && cy <= k.maxY + pad) return i;
      }
      return -1;
    }

    /** Macht die Erosion (1 Pixel) rückgängig, damit die Kanten für die Spitzenbestimmung stimmen. */
    _grow(pixels, mask, w, h) {
      const seen = new Uint8Array(w * h);
      for (const p of pixels) seen[p] = 1;
      const out = pixels.slice();
      for (const p of pixels) {
        const x = p % w, y = (p - x) / w;
        if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; out.push(p - 1); }
        if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; out.push(p + 1); }
        if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; out.push(p - w); }
        if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; out.push(p + w); }
      }
      return out;
    }

    /**
     * Spitze = vorderster Punkt des Pfeils in Richtung Kamera, gemessen in der Scheibenebene.
     * Schaft und Flight ragen vor die Scheibe und landen in der Projektion auf der kameraabgewandten Seite.
     * Die Blickrichtung ergibt sich aus der Hauptachse des Pfeils, sonst aus der Kamerarichtung der Kalibrierung.
     */
    estimateTip(blob, w, h, cal, diff, pixels) {
      pixels = pixels || blob.pixels;
      const n = pixels.length;
      if (!n) return null;
      const toward = cal.toward;
      const P = new Array(n);
      let sw = 0, mx = 0, my = 0;
      for (let i = 0; i < n; i++) {
        const p = pixels[i];
        const b = applyH(cal.h, ((p % w) + 0.5) / w, (Math.floor(p / w) + 0.5) / h);
        const wt = diff ? Math.max(1, diff[p]) : 1;
        P[i] = { x: b.x, y: b.y, w: wt };
        sw += wt; mx += b.x * wt; my += b.y * wt;
      }
      mx /= sw; my /= sw;
      let sxx = 0, syy = 0, sxy = 0;
      for (const q of P) { const ax = q.x - mx, ay = q.y - my; sxx += q.w * ax * ax; syy += q.w * ay * ay; sxy += q.w * ax * ay; }
      sxx /= sw; syy /= sw; sxy /= sw;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const l1 = tr / 2 + disc, l2 = Math.max(1e-9, tr / 2 - disc);
      const ratio = Math.sqrt(l1 / l2);

      let ux = 1, uy = 0;
      if (Math.abs(sxy) > 1e-12) { ux = l1 - syy; uy = sxy; } else if (syy > sxx) { ux = 0; uy = 1; }
      const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
      let dx = toward.x, dy = toward.y;
      if (ratio >= 2.2) {
        if (ux * toward.x + uy * toward.y < 0) { ux = -ux; uy = -uy; }
        if (ux * toward.x + uy * toward.y > 0.5) { dx = ux; dy = uy; }
      }
      const qx = -dy, qy = dx;   // quer zur Blickrichtung

      const pxmm = mmPerPixel(cal.h, w, h, (blob.minX + blob.maxX + 1) / 2 / w, (blob.minY + blob.maxY + 1) / 2 / h);
      const S = P.map((q) => q.x * dx + q.y * dy).sort((a, b) => b - a);
      const sExt = S[Math.min(S.length - 1, Math.floor(S.length * 0.01))];
      let lat = 0, lw = 0;
      for (const q of P) {
        if (q.x * dx + q.y * dy >= sExt - 2 * pxmm) { lat += (q.x * qx + q.y * qy) * q.w; lw += q.w; }
      }
      lat = lw ? lat / lw : (mx * qx + my * qy);
      const sTip = sExt + 0.5 * pxmm;   // Kante liegt einen halben Bildpunkt vor dem äußersten Bildpunktmittelpunkt
      const x = dx * sTip + qx * lat, y = dy * sTip + qy * lat;

      const area = blob.pixels.length / Math.pow(w / 320, 2);
      let conf = 0.95;
      if (area < 90) conf *= 0.7;
      if (area > 3000) conf *= 0.75;
      conf *= ratio >= 2.5 ? 1.0 : ratio >= 1.6 ? 0.85 : 0.65;
      if (Math.hypot(x, y) > R.doubleOut + 8) conf *= 0.4;
      return { x, y, confidence: Math.max(0.05, Math.min(0.99, conf)), dx, dy };
    }

    _erode(mask, w, h) {
      const out = new Uint8Array(mask.length);
      if (w <= 2 || h <= 2) return out;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (mask[i] && mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) out[i] = 1;
        }
      }
      return out;
    }

    _blobs(mask, w, h, maxPixels) {
      const visited = new Uint8Array(mask.length);
      const result = [];
      const stack = [];
      for (let start = 0; start < mask.length; start++) {
        if (!mask[start] || visited[start]) continue;
        stack.length = 0;
        stack.push(start);
        visited[start] = 1;
        const pixels = [];
        let minX = w, maxX = 0, minY = h, maxY = 0, overflow = false;
        while (stack.length) {
          const p = stack.pop();
          if (pixels.length < maxPixels) pixels.push(p); else overflow = true;
          const x = p % w, y = (p - x) / w;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (x > 0 && mask[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; stack.push(p - 1); }
          if (x < w - 1 && mask[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; stack.push(p + 1); }
          if (y > 0 && mask[p - w] && !visited[p - w]) { visited[p - w] = 1; stack.push(p - w); }
          if (y < h - 1 && mask[p + w] && !visited[p + w]) { visited[p + w] = 1; stack.push(p + w); }
        }
        if (overflow) continue;
        result.push({ pixels, minX, maxX, minY, maxY });
      }
      return result;
    }
  }

  // ───────────────────────── Fusion beider Kameras

  /** Messunsicherheit (mm) bei voller Sicherheit: längs der Blickrichtung größer als quer dazu. */
  const SIG_ALONG = 2.5;
  const SIG_ACROSS = 1.2;

  /** Präzisionsmatrix einer Beobachtung als {p00, p01, p11}. */
  function obsPrecision(o) {
    const s = Math.max(0.3, Math.min(1, o.conf));
    const sa = SIG_ALONG / s, sc = SIG_ACROSS / s;
    if (o.dx === undefined || o.dx === null) { const p = 2 / (sa * sa + sc * sc); return { p00: p, p01: 0, p11: p }; }
    const ia = 1 / (sa * sa), ic = 1 / (sc * sc), k = ia - ic;
    return { p00: ic + k * o.dx * o.dx, p01: k * o.dx * o.dy, p11: ic + k * o.dy * o.dy };
  }

  /** Nächstes andere Feld innerhalb der Messunsicherheit (oder null). */
  function findAlternative(t, x, y, sigma) {
    if (t.ring === 'miss' && Math.hypot(x, y) > R.doubleOut + 3 * sigma) return null;
    const counts = {};
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      const c = classify(x + sigma * Math.cos(a), y + sigma * Math.sin(a));
      if (c.segment === t.segment && c.ring === t.ring) continue;
      const key = c.segment + '|' + c.ring;
      counts[key] = (counts[key] || 0) + 1;
    }
    let best = null, bn = 0;
    for (const key of Object.keys(counts)) if (counts[key] > bn) { bn = counts[key]; best = key; }
    if (!best) return null;
    const [seg, ring] = best.split('|');
    return { segment: Number(seg), ring };
  }

  class Fuser {
    constructor() {
      this.window = 1200;          // ms
      this.agreementMM = 22;
      this.minConfidence = 0.55;
      this.expectsTwo = false;
      this.onThrow = null;
      this.pending = [];
    }

    ingest(obs) {
      if (!this.expectsTwo) { this._out(obs.x, obs.y, obs.conf, false, this._single(obs)); return; }
      const idx = this.pending.findIndex((p) => p.obs.cam !== obs.cam && Math.abs(p.obs.ts - obs.ts) * 1000 < this.window);
      if (idx >= 0) {
        const other = this.pending.splice(idx, 1)[0];
        clearTimeout(other.timer);
        this._fuse(other.obs, obs);
        return;
      }
      const entry = { obs };
      entry.timer = setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) { this.pending.splice(i, 1); this._out(obs.x, obs.y, obs.conf * 0.85, false, this._single(obs) * 1.1); }
      }, this.window);
      this.pending.push(entry);
    }

    reset() { this.pending.forEach((p) => clearTimeout(p.timer)); this.pending = []; }

    _single(o) {
      const s = Math.max(0.3, Math.min(1, o.conf));
      return Math.sqrt((Math.pow(SIG_ALONG / s, 2) + Math.pow(SIG_ACROSS / s, 2)) / 2);
    }

    /** Beide Kameras: jede ist quer zu ihrer Blickrichtung genau, längs dazu ungenau. Gewichtet nach Präzision. */
    _fuse(a, b) {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > this.agreementMM) {
        const best = a.conf >= b.conf ? a : b;
        this._out(best.x, best.y, best.conf * 0.6, true, this._single(best));
        return;
      }
      const A = obsPrecision(a), B = obsPrecision(b);
      const m00 = A.p00 + B.p00, m01 = A.p01 + B.p01, m11 = A.p11 + B.p11;
      const r0 = A.p00 * a.x + A.p01 * a.y + B.p00 * b.x + B.p01 * b.y;
      const r1 = A.p01 * a.x + A.p11 * a.y + B.p01 * b.x + B.p11 * b.y;
      const det = m00 * m11 - m01 * m01;
      const x = (m11 * r0 - m01 * r1) / det, y = (-m01 * r0 + m00 * r1) / det;
      const sigma = Math.sqrt((m11 / det + m00 / det) / 2);
      this._out(x, y, Math.min(0.99, (a.conf + b.conf) / 2 + 0.12), false, sigma);
    }

    _out(x, y, confidence, forceReview, sigma) {
      const conf = Math.max(0.05, Math.min(0.99, confidence));
      const t = classify(x, y, conf);
      t.sigma = Math.round(sigma * 100) / 100;
      const alt = findAlternative(t, x, y, sigma);
      if (alt) t.alt = alt;
      // Zweifel am Draht: bei zwei Kameras nur als Hinweis, bei einer Kamera als Rückfrage
      t.review = forceReview || conf < this.minConfidence || (!!alt && sigma >= 1.6);
      if (this.onThrow) this.onThrow(t);
    }
  }

  return {
    ORDER, R, RING_RADII, MODES, CRICKET_NUMBERS, CAL_TARGETS,
    angleDeg, pointAt, classify, makeThrow, score, isDouble, numberOf, label, boundaryDistance,
    solveHomography, applyH, invertH, makeCalibration, mmPerPixel, boardPixelSize, wireName, suggestCheckout,
    Game, playerStats, Detector, Fuser, thumbnail, thumbDiff, meanLuma,
  };
});
