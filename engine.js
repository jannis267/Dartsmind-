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

  /** Vier Drähte außen am Doppelring, jeweils 90° versetzt. */
  const CAL_TARGETS = [
    { name: 'Draht zwischen 20 und 1', angle: 9 },
    { name: 'Draht zwischen 6 und 10', angle: 99 },
    { name: 'Draht zwischen 3 und 19', angle: 189 },
    { name: 'Draht zwischen 11 und 14', angle: 279 },
  ].map((t) => Object.assign(t, pointAt(t.angle, R.doubleOut)));

  const SIDE_VECTORS = { top: [0, 1], right: [1, 0], bottom: [0, -1], left: [-1, 0] };

  /** imagePoints: 4 × {x,y} (normiert 0..1). side: auto|top|right|bottom|left */
  function makeCalibration(imagePoints, side) {
    if (imagePoints.length !== CAL_TARGETS.length) return null;
    const h = solveHomography(imagePoints, CAL_TARGETS.map((t) => ({ x: t.x, y: t.y })));
    if (!h) return null;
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
      side: side || 'auto', thumb: null, createdAt: Date.now(),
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

  class Detector {
    constructor() {
      this.cameraId = 1;
      this.cfg = {
        diffThreshold: 28, motionThreshold: 20, motionFraction: 0.002, stableFrames: 6,
        minArea: 45, maxArea: 5000, largeChangeFraction: 0.06, rebaselineAfterStableFrames: 40,
      };
      this.timeConverter = (t) => t;
      this.onEvent = null;
      this.calibration = null;
      this.known = [];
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
    }

    setCalibration(cal) { this.calibration = cal; this._reset(); }
    resetBaseline() { this._reset(); }
    setSensitivity(level) { this.cfg.diffThreshold = level === 0 ? 38 : level === 2 ? 20 : 28; }
    get knownCount() { return this.known.length; }
    _emit(e) { if (this.onEvent) this.onEvent(e); }

    process(frame) {
      const cal = this.calibration;
      if (!cal) return;
      const cfg = this.cfg;
      const ref = this.reference, prev = this.previous;
      if (!ref || !prev || ref.w !== frame.w || ref.h !== frame.h) {
        this.reference = frame; this.previous = frame;
        return;
      }
      const moving = this._changedFraction(prev, frame, cfg.motionThreshold) > cfg.motionFraction;
      this.previous = frame;
      if (moving) { this.stable = 0; this.sawMotion = true; return; }
      this.stable += 1;

      if (this.pendingLarge && this.stable === cfg.rebaselineAfterStableFrames) {
        this.reference = frame;
        this.known = [];
        this.pendingLarge = false;
        this._maybeMoved(frame, cal, true);
        return;
      }
      if (this.stable === cfg.stableFrames && this.sawMotion) {
        this.sawMotion = false;
        this._evaluate(frame, ref, cal);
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
      const mask = new Uint8Array(count);
      let changed = 0;
      for (let i = 0; i < count; i++) {
        if (Math.abs(frame.px[i] - ref.px[i]) > cfg.diffThreshold) { mask[i] = 1; changed++; }
      }
      if (changed / count > cfg.largeChangeFraction) { this.pendingLarge = true; return; }
      this.pendingLarge = false;

      const cleaned = this._erode(mask, w, h);
      const blobs = this._blobs(cleaned, w, h, cfg.maxArea * 2)
        .filter((b) => b.pixels.length >= cfg.minArea && b.pixels.length <= cfg.maxArea)
        .sort((a, b) => b.pixels.length - a.pixels.length);

      let removals = 0;
      const accepted = [];
      for (const blob of blobs) {
        const k = this._knownIndex(blob);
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
        const tip = this.estimateTip(item.blob, w, h, cal);
        if (!tip) continue;
        let conf = tip.confidence;
        if (item.overlap) conf *= 0.7;
        this.known.push({ minX: item.blob.minX, maxX: item.blob.maxX, minY: item.blob.minY, maxY: item.blob.maxY, area: item.blob.pixels.length });
        this._emit({
          type: 'obs',
          obs: { cam: this.cameraId, x: tip.x, y: tip.y, conf, ts: this.timeConverter(frame.ts), area: item.blob.pixels.length, overlap: item.overlap },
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

    _knownIndex(blob) {
      const pad = 4;
      const cx = (blob.minX + blob.maxX) / 2, cy = (blob.minY + blob.maxY) / 2;
      for (let i = 0; i < this.known.length; i++) {
        const k = this.known[i];
        if (cx >= k.minX - pad && cx <= k.maxX + pad && cy >= k.minY - pad && cy <= k.maxY + pad) return i;
      }
      return -1;
    }

    /** Spitze = Punkt des Objekts, der der Kamera in der Scheibenebene am nächsten liegt. */
    estimateTip(blob, w, h, cal) {
      const n = blob.pixels.length;
      if (!n) return null;
      const c = cal.toward;
      const proj = new Array(n);
      for (let i = 0; i < n; i++) {
        const p = blob.pixels[i];
        const b = applyH(cal.h, ((p % w) + 0.5) / w, (Math.floor(p / w) + 0.5) / h);
        proj[i] = { s: b.x * c.x + b.y * c.y, x: b.x, y: b.y };
      }
      proj.sort((a, b) => b.s - a.s);
      const k = Math.max(4, Math.floor(n / 25));
      let sx = 0, sy = 0;
      for (let i = 0; i < k; i++) { sx += proj[i].x; sy += proj[i].y; }
      const x = sx / k, y = sy / k;
      let conf = 0.95;
      if (n < 90) conf *= 0.7;
      if (n > 3000) conf *= 0.75;
      conf *= this._elongation(blob, w);
      if (Math.hypot(x, y) > R.doubleOut + 8) conf *= 0.4;
      return { x, y, confidence: Math.max(0.05, Math.min(0.99, conf)) };
    }

    _elongation(blob, w) {
      const n = blob.pixels.length;
      let mx = 0, my = 0;
      for (const p of blob.pixels) { mx += p % w; my += Math.floor(p / w); }
      mx /= n; my /= n;
      let sxx = 0, syy = 0, sxy = 0;
      for (const p of blob.pixels) {
        const dx = (p % w) - mx, dy = Math.floor(p / w) - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      sxx /= n; syy /= n; sxy /= n;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
      const ratio = Math.sqrt(l1 / l2);
      if (ratio >= 2.5) return 1.0;
      if (ratio >= 1.6) return 0.85;
      return 0.65;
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
      if (!this.expectsTwo) { this._out(obs.x, obs.y, obs.conf, false); return; }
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
        if (i >= 0) { this.pending.splice(i, 1); this._out(obs.x, obs.y, obs.conf * 0.85, false); }
      }, this.window);
      this.pending.push(entry);
    }

    reset() { this.pending.forEach((p) => clearTimeout(p.timer)); this.pending = []; }

    _fuse(a, b) {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d <= this.agreementMM) {
        const wa = Math.max(0.05, a.conf), wb = Math.max(0.05, b.conf);
        this._out((a.x * wa + b.x * wb) / (wa + wb), (a.y * wa + b.y * wb) / (wa + wb), Math.min(0.99, (a.conf + b.conf) / 2 + 0.12), false);
      } else {
        const best = a.conf >= b.conf ? a : b;
        this._out(best.x, best.y, best.conf * 0.6, true);
      }
    }

    _out(x, y, confidence, forceReview) {
      let conf = confidence;
      if (boundaryDistance(x, y) < 1.5) conf *= 0.8;
      conf = Math.max(0.05, Math.min(0.99, conf));
      const t = classify(x, y, conf);
      t.review = forceReview || conf < this.minConfidence;
      if (this.onThrow) this.onThrow(t);
    }
  }

  return {
    ORDER, R, RING_RADII, MODES, CRICKET_NUMBERS, CAL_TARGETS,
    angleDeg, pointAt, classify, makeThrow, score, isDouble, numberOf, label, boundaryDistance,
    solveHomography, applyH, invertH, makeCalibration, suggestCheckout,
    Game, playerStats, Detector, Fuser, thumbnail, thumbDiff, meanLuma,
  };
});
