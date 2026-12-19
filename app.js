/* DartVision Web-App: Kamera, Kopplung (WebRTC über PeerJS), Spielsteuerung und Oberfläche. */
(() => {
  'use strict';

  // ───────────────────────── Hilfen

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nowSec = () => performance.now() / 1000;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('dv.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('dv.' + k, JSON.stringify(v)); } catch (e) { /* voll oder gesperrt */ } },
    del(k) { try { localStorage.removeItem('dv.' + k); } catch (e) { /* egal */ } },
  };
  const uid = () => Math.random().toString(36).slice(2, 10);
  const emptyStats = () => ({ games: 0, wins: 0, darts: 0, x01Darts: 0, x01Points: 0, t100: 0, t140: 0, t180: 0, bestCheckout: 0, bestAvg: 0 });
  const newProfile = (name) => ({ id: uid(), name, stats: emptyStats() });

  // ───────────────────────── Zustand

  const emptyRemote = () => ({ name: '', running: false, calibrated: false, warning: null, known: 0, moved: false, torch: 0, zoom: null });
  const defaults = { sound: true, haptics: true, theme: 'dark', sensitivity: 1, autoAdvance: true, showCam: false, minConf: 0.55, doubleOut: true, res: 640, hostCam: true, manual: false };
  const S = {
    view: 'home', stack: [],
    settings: Object.assign({}, defaults, store.get('settings', {})),
    profiles: store.get('profiles', null) || [newProfile('Spieler 1'), newProfile('Spieler 2')],
    selected: [],
    config: { mode: 'x501', doubleOut: true },
    role: 'host',
    link: { state: 'idle', code: '', error: '' },
    calLocal: store.get('cal.local', null),
    calRemote: store.get('cal.remote', null),
    remote: emptyRemote(),
    cam: { running: false, denied: false, error: '', warning: null, known: 0, torch: 0, zoom: null },
    mult: 1,
    moved: false, game: null, sel: null, statsSaved: false, exitOpen: false,
    remoteUrl: null, calUi: { useRemote: false, points: [], side: 'auto', ext: false, z: 1, cx: 0.5, cy: 0.5 },
  };
  S.config.doubleOut = S.settings.doubleOut;
  S.selected = S.profiles.slice(0, 2).map((p) => p.id);
  const profile = (id) => S.profiles.find((p) => p.id === id);
  const saveProfiles = () => store.set('profiles', S.profiles);
  const saveSettings = () => store.set('settings', S.settings);

  // ───────────────────────── Rückmeldung (Ton, Vibration, Banner, Display an)

  let audioCtx = null;
  function beep(kind) {
    if (!S.settings.sound) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const seq = kind === 'warn' ? [[330, 0.16]] : kind === 'won' ? [[523, 0.12], [659, 0.12], [784, 0.2]] : [[880, 0.09]];
      let t = audioCtx.currentTime;
      for (const [f, d] of seq) {
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.frequency.value = f; o.type = 'sine';
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + d + 0.02);
        t += d;
      }
    } catch (e) { /* kein Ton möglich */ }
  }
  const buzz = (ms) => { if (S.settings.haptics && navigator.vibrate) try { navigator.vibrate(ms); } catch (e) { /* egal */ } };

  let bannerTimer = null;
  function show(text, kind) {
    const el = $('#banner');
    el.textContent = text; el.className = 'banner ' + (kind || 'info'); el.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }

  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && !wakeLock && navigator.wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* nicht unterstützt */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (S.view === 'game' || S.role === 'camera' && Link.connected())) keepAwake(true);
  });

  // ───────────────────────── Erkennung & Fusion

  const detector = new DV.Detector();
  const fuser = new DV.Fuser();
  fuser.minConfidence = S.settings.minConf;
  detector.setSensitivity(S.settings.sensitivity);
  if (S.calLocal) detector.setCalibration(S.calLocal);

  detector.onEvent = (e) => {
    if (S.role === 'host' && (S.settings.manual || !S.settings.hostCam)) return;   // dieses Gerät filmt nicht
    S.cam.known = detector.knownCount;
    if (e.type === 'obs') {
      if (S.role === 'host') fuser.ingest(e.obs); else Link.send({ t: 'obs', obs: e.obs });
    } else if (e.type === 'removed') onRemoval(e.remaining);
    else if (e.type === 'moved') { S.moved = true; sendStatus(); refresh(); }
  };
  fuser.onThrow = (t) => handleFused(t);

  function updateFusion() {
    fuser.expectsTwo = S.role === 'host' && S.settings.hostCam && !S.settings.manual && Link.connected() && S.remote.calibrated && S.remote.running && !!S.calLocal;
  }

  // ───────────────────────── Kamera

  const Cam = {
    stream: null, video: null, cvs: null, ctx: null, timer: null, latest: null, track: null, torchOn: false,
    pcvs: null, pctx: null, previewOn: false, previewHQ: false, lastJpeg: 0, lastBright: 0, busy: false,

    width() { return S.settings.res === 960 ? 960 : 640; },

    async start() {
      if (this.stream) return true;
      const hi = this.width() === 960;
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: hi ? 1920 : 1280 }, height: { ideal: hi ? 1080 : 720 }, frameRate: { ideal: 30 } },
          audio: false,
        });
      } catch (e) {
        S.cam.denied = true;
        S.cam.error = e && e.name === 'NotAllowedError' ? 'Kamerazugriff verweigert. Erlaube ihn in den Browser-Einstellungen.'
          : location.protocol !== 'https:' && location.hostname !== 'localhost' ? 'Die Kamera geht nur über eine https-Adresse.' : 'Kamera nicht verfügbar.';
        refresh();
        return false;
      }
      this.track = this.stream.getVideoTracks()[0] || null;
      this.video = $('#camvideo');
      this.video.srcObject = this.stream;
      try { await this.video.play(); } catch (e) { /* Autoplay wird gleich nachgeholt */ }
      this.cvs = document.createElement('canvas');
      this.ctx = this.cvs.getContext('2d', { willReadFrequently: true });
      this.pcvs = document.createElement('canvas');
      this.pctx = this.pcvs.getContext('2d');
      this.timer = setInterval(() => this.tick(), 50);
      S.cam.running = true; S.cam.denied = false;
      this.probe();
      keepAwake(true);
      refresh();
      return true;
    },

    /** Was kann diese Kamera im Browser (Blitz, Zoom)? iPhone-Safari kann beides meist nicht. */
    probe() {
      let torch = 0, zoom = null;
      try {
        const caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {};
        const st = this.track && this.track.getSettings ? this.track.getSettings() : {};
        if (caps.torch) torch = this.torchOn ? 2 : 1;
        if (caps.zoom && caps.zoom.max > caps.zoom.min) zoom = { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1, cur: st.zoom || caps.zoom.min };
      } catch (e) { /* nicht unterstützt */ }
      S.cam.torch = torch; S.cam.zoom = zoom;
      const want = S.calLocal && S.calLocal.zoom;
      if (zoom && want && Math.abs(want - zoom.cur) > 0.01) this.setZoom(want);
      if (torch && this.torchOn) this.setTorch(true);
    },

    async setTorch(on) {
      if (!this.track || !S.cam.torch) return false;
      try { await this.track.applyConstraints({ advanced: [{ torch: !!on }] }); this.torchOn = !!on; S.cam.torch = on ? 2 : 1; }
      catch (e) { show('Der Blitz ließ sich nicht schalten.', 'warning'); }
      sendStatus(); refresh();
      return true;
    },

    async setZoom(z) {
      if (!this.track || !S.cam.zoom) return;
      const zz = Math.min(S.cam.zoom.max, Math.max(S.cam.zoom.min, Number(z)));
      try { await this.track.applyConstraints({ advanced: [{ zoom: zz }] }); S.cam.zoom = Object.assign({}, S.cam.zoom, { cur: zz }); detector.resetBaseline(); }
      catch (e) { /* nicht unterstützt */ }
      sendStatus();
    },

    stop() {
      clearInterval(this.timer); this.timer = null;
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null; this.latest = null; this.track = null;
      S.cam.running = false; S.cam.torch = 0; S.cam.zoom = null;
      if (S.view !== 'game') keepAwake(false);
    },

    tick() {
      const v = this.video;
      if (!v || v.readyState < 2 || !v.videoWidth) return;
      const W = this.width();
      const H = Math.round(W * v.videoHeight / v.videoWidth);
      if (this.cvs.width !== W || this.cvs.height !== H) { this.cvs.width = W; this.cvs.height = H; }
      this.ctx.drawImage(v, 0, 0, W, H);
      const d = this.ctx.getImageData(0, 0, W, H).data;
      const px = new Uint8Array(W * H);
      for (let i = 0, j = 0; j < px.length; i += 4, j++) px[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      const frame = { w: W, h: H, px, ts: nowSec() };
      this.latest = frame;
      detector.process(frame);

      if (frame.ts - this.lastBright > 1) {
        this.lastBright = frame.ts;
        const m = DV.meanLuma(frame);
        const w = m < 45 ? 'Licht zu dunkel' : m > 215 ? 'Bild überbelichtet' : null;
        if (w !== S.cam.warning) { S.cam.warning = w; sendStatus(); refresh(); }
      }
      if (this.previewOn && S.role === 'camera' && frame.ts - this.lastJpeg > (this.previewHQ ? 0.25 : 0.3)) this.sendPreview(v, frame.ts);
    },

    sendPreview(v, ts) {
      if (this.busy || !Link.connected()) return;
      const dc = Link.conn && Link.conn.dataChannel;
      if (dc && dc.bufferedAmount > (this.previewHQ ? 250000 : 48000)) return;
      this.lastJpeg = ts; this.busy = true;
      const w = this.previewHQ ? 960 : 480, h = Math.round(w * v.videoHeight / v.videoWidth);
      this.pcvs.width = w; this.pcvs.height = h;
      this.pctx.drawImage(v, 0, 0, w, h);
      this.pcvs.toBlob(async (blob) => {
        try { if (blob) Link.send({ t: 'prev', d: await blob.arrayBuffer() }); } finally { this.busy = false; }
      }, 'image/jpeg', this.previewHQ ? 0.72 : 0.5);
    },

    /** Belichtung, Weißabgleich und Fokus festhalten (wo der Browser es erlaubt). */
    async lockExposure(locked) {
      const track = this.track;
      if (!track || !track.getCapabilities) return;
      try {
        const caps = track.getCapabilities(); const st = track.getSettings(); const adv = {};
        if (caps.exposureMode) adv.exposureMode = locked && caps.exposureMode.includes('manual') ? 'manual' : 'continuous';
        if (locked && caps.exposureTime && st.exposureTime) adv.exposureTime = st.exposureTime;
        if (caps.whiteBalanceMode) adv.whiteBalanceMode = locked && caps.whiteBalanceMode.includes('manual') ? 'manual' : 'continuous';
        if (caps.focusMode) adv.focusMode = locked && caps.focusMode.includes('manual') ? 'manual' : 'continuous';
        if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
      } catch (e) { /* nicht unterstützt, z. B. iOS */ }
    },
  };

  function setLocalCalibration(cal) {
    if (cal) {
      cal = Object.assign({}, cal);
      if (!cal.thumb && Cam.latest) cal.thumb = Array.from(DV.thumbnail(Cam.latest));
      if (cal.zoom && Cam.track) Cam.setZoom(cal.zoom);
    }
    S.calLocal = cal;
    if (cal) store.set('cal.local', cal); else store.del('cal.local');
    detector.setCalibration(cal);
    updateFusion();
  }

  // ───────────────────────── Verbindung zwischen den Geräten (WebRTC über PeerJS)

  const Link = {
    peer: null, conn: null, offset: 0, bestRtt: Infinity, timeout: null, statusTimer: null,

    connected() { return !!(this.conn && this.conn.open); },
    send(msg) { if (this.connected()) { try { this.conn.send(msg); } catch (e) { /* Verbindung weg */ } } },

    teardown() {
      clearTimeout(this.timeout); clearInterval(this.statusTimer);
      try { if (this.conn) this.conn.close(); } catch (e) { /* egal */ }
      try { if (this.peer) this.peer.destroy(); } catch (e) { /* egal */ }
      this.conn = null; this.peer = null;
    },

    stop() {
      this.teardown();
      S.link = { state: 'idle', code: '', error: '' };
      S.remote = emptyRemote();
      setRemoteImage(null);
      updateFusion();
    },

    startHost() {
      this.stop();
      S.role = 'host';
      if (typeof Peer === 'undefined') { S.link = { state: 'failed', code: '', error: 'Die Verbindungsbibliothek konnte nicht geladen werden. Bist du online?' }; refresh(); return; }
      const code = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
      S.link = { state: 'starting', code, error: '' };
      const peer = new Peer('dartvision-' + code);
      this.peer = peer;
      peer.on('open', () => { S.link.state = 'waiting'; refresh(); });
      peer.on('connection', (conn) => {
        if (this.connected()) { conn.close(); return; }
        this.attach(conn);
      });
      peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { /* egal */ } });
      peer.on('error', (err) => {
        if (err.type === 'unavailable-id') { this.startHost(); return; }
        S.link.state = 'failed'; S.link.error = describePeerError(err); refresh();
      });
    },

    startCamera(code) {
      this.stop();
      S.role = 'camera';
      if (typeof Peer === 'undefined') { S.link = { state: 'failed', code, error: 'Die Verbindungsbibliothek konnte nicht geladen werden. Bist du online?' }; refresh(); return; }
      S.link = { state: 'connecting', code, error: '' };
      const peer = new Peer();
      this.peer = peer;
      peer.on('open', () => {
        this.attach(peer.connect('dartvision-' + code, { reliable: true }));
        this.timeout = setTimeout(() => {
          if (!this.connected()) { this.fail('Host nicht gefunden. Prüfe den Code und ob beide Geräte online sind.'); }
        }, 15000);
      });
      peer.on('error', (err) => this.fail(describePeerError(err)));
    },

    fail(text) { this.teardown(); S.link = { state: 'failed', code: S.link.code, error: text }; refresh(); },

    attach(conn) {
      this.conn = conn;
      conn.on('open', () => onLinkOpen());
      conn.on('data', (m) => onLinkData(m));
      conn.on('close', () => onLinkClose());
      conn.on('error', () => onLinkClose());
      if (conn.open) onLinkOpen();
    },

    startClockSync() {
      this.bestRtt = Infinity;
      for (let i = 0; i < 8; i++) setTimeout(() => this.send({ t: 'ping', t0: nowSec() }), i * 100);
    },
    onPong(m) {
      const t1 = nowSec(); const rtt = t1 - m.t0;
      if (rtt >= 0 && rtt < this.bestRtt) { this.bestRtt = rtt; this.offset = m.host + rtt / 2 - t1; }
    },
  };

  function describePeerError(err) {
    switch (err && err.type) {
      case 'peer-unavailable': return 'Kein Host mit diesem Code gefunden.';
      case 'network': case 'server-error': case 'socket-error': case 'socket-closed': return 'Keine Verbindung zum Vermittlungsserver. Bist du online?';
      case 'browser-incompatible': return 'Dieser Browser unterstützt die Verbindung nicht.';
      default: return 'Verbindung fehlgeschlagen' + (err && err.type ? ' (' + err.type + ')' : '') + '.';
    }
  }

  detector.timeConverter = (t) => (S.role === 'camera' ? t + Link.offset : t);

  function onLinkOpen() {
    clearTimeout(Link.timeout);
    S.link.state = 'connected'; S.link.error = '';
    Link.send({ t: 'hello', name: navigator.userAgent.includes('iPhone') ? 'iPhone' : navigator.userAgent.includes('Android') ? 'Android-Handy' : 'Gerät' });
    if (S.role === 'host') {
      if (S.calRemote) Link.send({ t: 'cal', cal: S.calRemote });
      Link.send({ t: 'cmd', c: 'sens', v: S.settings.sensitivity });
      Link.send({ t: 'cmd', c: 'res', v: S.settings.res });
      Link.send({ t: 'cmd', c: 'preview', v: wantPreview() });
      show('Kamera 2 verbunden.', 'info');
    } else {
      keepAwake(true);
      Link.startClockSync();
      Cam.start();
      clearInterval(Link.statusTimer);
      Link.statusTimer = setInterval(sendStatus, 2000);
      sendStatus();
    }
    updateFusion(); refresh();
  }

  function onLinkClose() {
    const was = S.link.state === 'connected';
    clearInterval(Link.statusTimer);
    Link.conn = null;
    if (S.role === 'host') {
      S.link.state = Link.peer && !Link.peer.destroyed ? 'waiting' : 'failed';
      S.remote = emptyRemote();
      setRemoteImage(null);
      if (was) show('Kamera 2 getrennt. Es geht mit Kamera 1 weiter.', 'warning');
    } else if (was) {
      S.link.state = 'failed'; S.link.error = 'Verbindung zum Host verloren.';
    }
    updateFusion(); refresh();
  }

  function onLinkData(m) {
    if (!m || !m.t) return;
    switch (m.t) {
      case 'hello': S.remote.name = m.name || ''; break;
      case 'ping': Link.send({ t: 'pong', t0: m.t0, host: nowSec() }); break;
      case 'pong': Link.onPong(m); break;
      case 'obs': if (S.role === 'host' && !S.settings.manual) fuser.ingest(m.obs); break;
      case 'cal': if (S.role === 'camera') { setLocalCalibration(m.cal); sendStatus(); } break;
      case 'cmd': applyCommand(m); break;
      case 'status': if (S.role === 'host') { S.remote = Object.assign({ name: S.remote.name }, m.s); if (m.s.moved) S.moved = true; updateFusion(); } break;
      case 'removed': if (S.role === 'host' && !S.settings.manual) onRemoval(m.remaining); break;
      case 'prev': if (S.role === 'host' && m.d) setRemoteImage(new Blob([m.d], { type: 'image/jpeg' })); return;
      default: break;
    }
    refresh();
  }

  function applyCommand(m) {
    if (S.role !== 'camera') return;
    if (m.c === 'reset') detector.resetBaseline();
    else if (m.c === 'preview') { Cam.previewOn = !!m.v; Cam.previewHQ = m.v === 'hq'; }
    else if (m.c === 'torch') Cam.torchOn = !!m.v, Cam.setTorch(!!m.v);
    else if (m.c === 'zoom') Cam.setZoom(m.v);
    else if (m.c === 'res') { S.settings.res = m.v === 960 ? 960 : 640; Cam.cvs && (Cam.cvs.width = 0); detector.resetBaseline(); }
    else if (m.c === 'lock') Cam.lockExposure(!!m.v);
    else if (m.c === 'sens') detector.setSensitivity(m.v);
  }

  function sendStatus() {
    if (S.role !== 'camera' || !Link.connected()) return;
    Link.send({ t: 'status', s: { running: S.cam.running, calibrated: !!S.calLocal, warning: S.cam.warning, known: S.cam.known, moved: S.moved, torch: S.cam.torch, zoom: S.cam.zoom } });
  }

  function setRemoteImage(blob) {
    if (S.remoteUrl) URL.revokeObjectURL(S.remoteUrl);
    S.remoteUrl = blob ? URL.createObjectURL(blob) : null;
    document.querySelectorAll('img.remoteimg').forEach((img) => {
      if (S.remoteUrl) { img.src = S.remoteUrl; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
    });
  }

  function wantPreview() { return S.view === 'calibration' ? 'hq' : (S.view === 'game' && S.settings.showCam && !S.settings.manual); }
  function pushPreviewState() {
    const on = wantPreview();
    Link.send({ t: 'cmd', c: 'preview', v: on });
    const mini = $('#minicam');
    const showMini = S.view === 'game' && S.settings.showCam && !S.settings.manual;
    mini.hidden = !showMini;
    if (showMini) {
      const v = $('#mini1'); if (Cam.stream && v.srcObject !== Cam.stream) v.srcObject = Cam.stream;
      const img = $('#mini2'); img.hidden = !S.remoteUrl; if (S.remoteUrl) img.src = S.remoteUrl;
    }
  }

  // ───────────────────────── Spielsteuerung

  function startGame() {
    const players = S.selected.map(profile).filter(Boolean).map((p) => ({ id: p.id, name: p.name }));
    if (!players.length) return;
    S.game = new DV.Game(S.config, players);
    S.statsSaved = false; S.sel = null;
    fuser.reset(); detector.resetBaseline();
    if (S.settings.manual) Cam.stop();
    else if (S.calLocal && S.settings.hostCam) Cam.start().then(() => Cam.lockExposure(true));
    Cam.lockExposure(true);
    Link.send({ t: 'cmd', c: 'reset' }); Link.send({ t: 'cmd', c: 'lock', v: true });
    keepAwake(true);
    updateFusion();
  }

  function endGame() {
    finalizeStats();
    S.game = null; S.sel = null; S.exitOpen = false;
    Cam.lockExposure(false);
    Link.send({ t: 'cmd', c: 'lock', v: false });
    if (S.role === 'host') Cam.stop();
    keepAwake(false);
    S.stack = []; go('home', true);
  }

  function handleFused(t) {
    const g = S.game;
    if (!g || g.finished) return;
    if (g.locked) { show('Bitte erst die Darts entnehmen. Ein weiterer Wurf wurde erkannt.', 'warning'); return; }
    g.apply(t);
    S.sel = null;
    beep(t.review ? 'warn' : 'ok'); buzz(t.review ? [40, 40, 40] : 30);
    if (t.review) show('Unsicher: ' + DV.label(t) + '. Bitte prüfen.', 'warning');
    checkFinished();
    refresh();
  }

  function onRemoval(remaining) {
    if (S.role === 'camera') { Link.send({ t: 'removed', remaining }); return; }
    const g = S.game;
    if (remaining === 0 && S.settings.autoAdvance && g && g.locked && !g.finished) nextPlayer();
  }

  function nextPlayer() {
    const g = S.game; if (!g) return;
    g.endTurn(); S.sel = null; buzz(15); refresh();
  }

  function undo() { const g = S.game; if (!g || !g.canUndo) return; g.undo(); S.sel = null; refresh(); }

  /** Handeingabe ohne Kamera: Zahl + Einfach/Doppel/Triple. */
  function manualThrow(segment, ring) {
    const g = S.game; if (!g) return;
    const t = DV.makeThrow(segment, ring, { manual: true });
    S.mult = 1;
    if (S.sel !== null && g.turn[S.sel]) { g.replace(S.sel, t); S.sel = null; }
    else if (!g.locked && !g.finished) { g.apply(t); beep('ok'); buzz(20); }
    else { show('Die Aufnahme ist beendet. Tippe auf „Weiter“ oder wähle einen Wurf zum Ändern.', 'info'); refresh(); return; }
    checkFinished(); refresh();
  }

  function toggleTorch(which) {
    const msgNo = 'Der Blitz lässt sich im Browser nicht schalten (iPhone/Safari erlauben das nicht). Nimm eine Lampe am Board oder ein Android-Handy als Kamera.';
    const doLocal = which === 'local' || (which === 'cal' && !calUi.useRemote) || (which === 'all' && S.settings.hostCam);
    const doRemote = which === 'remote' || (which === 'cal' && calUi.useRemote) || which === 'all';
    let on;
    if (which === 'all') on = !(S.cam.torch === 2 || S.remote.torch === 2);
    else on = doLocal ? S.cam.torch !== 2 : S.remote.torch !== 2;
    if (doLocal) { if (!S.cam.torch) { if (which !== 'all') show(msgNo, 'warning'); } else Cam.setTorch(on); }
    if (doRemote && Link.connected()) {
      if (!S.remote.torch) { if (which !== 'all') show('Kamera 2 kann den Blitz nicht schalten. Nimm eine Lampe am Board.', 'warning'); }
      else { Link.send({ t: 'cmd', c: 'torch', v: on }); S.remote.torch = on ? 2 : 1; refresh(); }
    } else if (doRemote && which !== 'all') show('Kamera 2 ist nicht verbunden.', 'warning');
  }

  function correctAt(x, y) {
    const g = S.game; if (!g) return;
    const t = DV.classify(x, y, 1, true);
    if (S.sel !== null && g.turn[S.sel]) { g.replace(S.sel, t); S.sel = null; }
    else if (!g.locked && !g.finished) { g.apply(t); beep('ok'); }
    else { show('Aufnahme beendet. Wähle einen Wurf zum Korrigieren oder entnimm die Darts.', 'info'); return; }
    checkFinished(); refresh();
  }

  function checkFinished() {
    const g = S.game;
    if (g && g.finished && g.turn.length) { g.endTurn(); beep('won'); buzz([60, 40, 60]); }
  }

  function finalizeStats() {
    const g = S.game;
    if (!g || !g.finished || S.statsSaved) return;
    S.statsSaved = true;
    g.players.forEach((p, i) => {
      const pr = profile(p.id); if (!pr) return;
      const s = pr.stats; const ps = DV.playerStats(p);
      s.games += 1; if (g.winner === i) s.wins += 1; s.darts += ps.darts;
      if (g.x01) {
        s.x01Darts += ps.darts; s.x01Points += ps.points;
        for (const t of p.turns) {
          if (t.busted) continue;
          if (t.scored >= 100) s.t100++;
          if (t.scored >= 140) s.t140++;
          if (t.scored === 180) s.t180++;
          if (t.checkout) s.bestCheckout = Math.max(s.bestCheckout, t.scored);
        }
        s.bestAvg = Math.max(s.bestAvg, ps.average);
      }
    });
    saveProfiles();
  }

  function rematch() {
    const g = S.game; if (!g) return;
    finalizeStats();
    const players = g.players.map((p) => ({ id: p.id, name: p.name }));
    if (players.length > 1) players.push(players.shift());
    S.game = new DV.Game(g.config, players); S.statsSaved = false; S.sel = null;
    detector.resetBaseline(); Link.send({ t: 'cmd', c: 'reset' });
    refresh();
  }

  function cameraIssues() {
    const out = [];
    if (S.role !== 'host' || S.settings.manual) return out;
    if (S.settings.hostCam) {
      if (S.cam.denied) out.push('Kamera 1: ' + (S.cam.error || 'Zugriff verweigert.'));
      else if (!S.calLocal) out.push('Kamera 1 ist noch nicht kalibriert.');
      if (S.cam.warning) out.push('Kamera 1: ' + S.cam.warning + '.');
    } else if (!Link.connected()) out.push('Kamera 2 ist nicht verbunden. Würfe kannst du auf der Scheibe antippen.');
    if (Link.connected()) {
      if (!S.remote.calibrated) out.push('Kamera 2 ist verbunden, aber noch nicht kalibriert.');
      if (S.remote.warning) out.push('Kamera 2 verbunden, aber ' + S.remote.warning.toLowerCase() + '.');
    }
    if (S.moved && !S.settings.manual) out.push('Eine Kamera wurde vermutlich verschoben. Bitte neu kalibrieren.');
    return out;
  }

  // ───────────────────────── Scheiben-Zeichnung (SVG)

  function boardSVG(markers, tappable) {
    const p = (a, r) => { const t = a * Math.PI / 180; return [(r * Math.sin(t)).toFixed(2), (-r * Math.cos(t)).toFixed(2)]; };
    const R = DV.R;
    const wedge = (a0, a1, r0, r1) => {
      const A = p(a0, r1), B = p(a1, r1), C = p(a1, r0), D = p(a0, r0);
      return 'M' + A.join(' ') + 'A' + r1 + ' ' + r1 + ' 0 0 1 ' + B.join(' ') + 'L' + C.join(' ') + 'A' + r0 + ' ' + r0 + ' 0 0 0 ' + D.join(' ') + 'Z';
    };
    let s = '<svg class="board" viewBox="-196 -196 392 392" ' + (tappable ? 'data-tap="1"' : '') + ' role="img" aria-label="Dartscheibe">';
    s += '<circle r="' + (R.doubleOut + 24) + '" fill="#1d1d20"/>';
    for (let i = 0; i < 20; i++) {
      const a0 = i * 18 - 9, a1 = a0 + 18, even = i % 2 === 0;
      const single = even ? '#141414' : '#eddfb3', ring = even ? '#cc1f24' : '#0c8045';
      s += '<path d="' + wedge(a0, a1, R.outerBull, R.tripleIn) + '" fill="' + single + '"/>';
      s += '<path d="' + wedge(a0, a1, R.tripleIn, R.tripleOut) + '" fill="' + ring + '"/>';
      s += '<path d="' + wedge(a0, a1, R.tripleOut, R.doubleIn) + '" fill="' + single + '"/>';
      s += '<path d="' + wedge(a0, a1, R.doubleIn, R.doubleOut) + '" fill="' + ring + '"/>';
      const lp = p(i * 18, R.doubleOut + 14);
      s += '<text x="' + lp[0] + '" y="' + lp[1] + '" fill="#fff" font-size="15" font-weight="700" text-anchor="middle" dominant-baseline="central">' + DV.ORDER[i] + '</text>';
    }
    s += '<circle r="' + R.outerBull + '" fill="#0c8045"/><circle r="' + R.bull + '" fill="#cc1f24"/>';
    for (const m of markers || []) {
      const col = m.review ? '#ffc233' : m.manual ? '#3b82f6' : '#22c55e';
      if (m.sel) s += '<circle cx="' + m.x + '" cy="' + -m.y + '" r="14" fill="none" stroke="#ffe14d" stroke-width="3"/>';
      s += '<circle cx="' + m.x + '" cy="' + -m.y + '" r="' + (m.sel ? 7 : 5.5) + '" fill="' + col + '" stroke="#fff" stroke-width="2"/>';
      s += '<text x="' + m.x + '" y="' + (-m.y - 14) + '" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke" font-size="13" font-weight="800" text-anchor="middle">' + esc(m.label) + '</text>';
    }
    return s + '</svg>';
  }

  function qrSVG(text) {
    try {
      const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
      const n = qr.getModuleCount(); let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + c + ' ' + r + 'h1v1h-1z';
      return '<svg viewBox="0 0 ' + n + ' ' + n + '" shape-rendering="crispEdges"><path d="' + d + '" fill="#000"/></svg>';
    } catch (e) { return ''; }
  }

  // ───────────────────────── Navigation

  const bar = $('#bar'), view = $('#view');
  function go(name, replace) {
    if (!replace && S.view !== name) S.stack.push(S.view);
    S.view = name;
    window.scrollTo(0, 0);
    const v = VIEWS[name];
    if (name !== 'game') { $('#overlay').hidden = true; }
    if (v.enter) v.enter();
    renderAll();
    pushPreviewState();
  }
  function back() {
    const leaving = S.view;
    S.view = S.stack.pop() || 'home';
    if (VIEWS[leaving].leave) VIEWS[leaving].leave();
    const v = VIEWS[S.view]; if (v.enter) v.enter();
    renderAll(); pushPreviewState();
  }

  function renderAll() {
    const v = VIEWS[S.view];
    const wide = S.view === 'game';
    view.className = wide ? 'wide' : '';
    // Kopfzeile
    const left = v.left ? v.left() : (S.view === 'home' ? '' : '<button class="btn-icon" data-act="back" aria-label="Zurück">‹</button>');
    const right = v.right ? v.right() : '';
    bar.hidden = S.view === 'home';
    bar.innerHTML = left + '<h1>' + esc(v.title ? v.title() : '') + '</h1>' + (right || '<span style="min-width:44px"></span>');
    view.innerHTML = v.render();
    if (v.mount) v.mount();
  }

  function refresh() {
    const v = VIEWS[S.view]; if (!v) return;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT') && view.contains(a) && !v.update) return;
    if (v.update) v.update(); else renderAll();
  }

  // ───────────────────────── Bildschirme

  const statusRow = (title, level, text) =>
    '<div class="row"><span class="dot ' + level + '"></span><b style="flex:1">' + esc(title) + '</b><span class="dim small" style="text-align:right">' + esc(text) + '</span></div>';

  const VIEWS = {};

  // Start
  VIEWS.home = {
    render() {
      const cam1 = S.settings.manual ? ['ok', 'aus (Handeingabe)'] : !S.settings.hostCam ? ['ok', 'aus (nur Anzeige)'] : S.calLocal ? ['ok', 'kalibriert'] : ['warn', 'nicht kalibriert'];
      const cam2 = Link.connected() ? (S.remote.calibrated ? ['ok', 'verbunden, kalibriert'] : ['warn', 'verbunden, nicht kalibriert']) : ['', 'nicht verbunden'];
      return '<div class="hero"><svg class="logo" viewBox="-100 -100 200 200"><circle r="96" fill="#1d2230"/><circle r="78" fill="#eddfb3"/><circle r="62" fill="#0c8045"/><circle r="46" fill="#141414"/><circle r="28" fill="#cc1f24"/><circle r="10" fill="#22c55e"/></svg>'
        + '<h1>DartVision</h1><div class="dim">Pfeile automatisch erkennen und zählen</div></div>'
        + '<div class="card col">' + statusRow(S.settings.hostCam ? 'Kamera 1 (dieses Gerät)' : 'Dieses Gerät', cam1[0], cam1[1]) + statusRow('Kamera 2', cam2[0], cam2[1])
        + (S.calLocal || S.settings.manual || !S.settings.hostCam ? '' : '<div class="dim small">Ohne Kalibrierung kannst du trotzdem spielen und Würfe auf der Scheibe antippen.</div>') + '</div>'
        + '<div style="flex:1"></div>'
        + '<button class="btn-primary" data-act="go" data-to="setup">Spiel starten</button>'
        + '<div class="btn-grid"><button class="btn-secondary" data-act="go" data-to="pairing"><span class="ico">📷</span>Kameras</button>'
        + '<button class="btn-secondary" data-act="go" data-to="players"><span class="ico">👥</span>Spieler</button>'
        + '<button class="btn-secondary" data-act="go" data-to="settings"><span class="ico">⚙️</span>Einstellungen</button></div>';
    },
  };

  // Neues Spiel
  VIEWS.setup = {
    title: () => 'Neues Spiel',
    render() {
      const modes = Object.keys(DV.MODES).map((k) => '<button class="mode' + (S.config.mode === k ? ' on' : '') + '" data-act="mode" data-v="' + k + '">' + DV.MODES[k].title + '</button>').join('');
      const x01 = DV.MODES[S.config.mode].x01;
      const players = S.profiles.map((p) => {
        const i = S.selected.indexOf(p.id);
        return '<button class="card pick" data-act="pick" data-id="' + p.id + '"><span>' + esc(p.name) + '</span>' + (i >= 0 ? '<span class="badge">' + (i + 1) + '</span>' : '<span class="ring-empty"></span>') + '</button>';
      }).join('');
      const issues = cameraIssues().map((t) => '<div class="issue">⚠ ' + esc(t) + '</div>').join('');
      return '<div class="col"><div class="label">Spielmodus</div><div class="modes">' + modes + '</div>'
        + (x01 ? '<label class="toggle"><span>Double Out</span><span class="switch"><input type="checkbox" data-set="cfgDouble"' + (S.config.doubleOut ? ' checked' : '') + '><span></span></span></label>' : '') + '</div>'
        + '<label class="toggle"><span>Ohne Kamera spielen<small class="dim">Zahlen selbst eintippen</small></span><span class="switch"><input type="checkbox" data-set="manual"' + (S.settings.manual ? ' checked' : '') + '><span></span></span></label>'
        + '<div class="col"><div class="label">Spieler (1 bis 4)</div>' + players
        + '<div class="inline-add"><input type="text" id="newname" placeholder="Neuer Spieler" maxlength="20" autocapitalize="words"><button class="btn-small" data-act="addplayer">Hinzufügen</button></div></div>'
        + (issues ? '<div class="col">' + issues + '</div>' : '')
        + '<div style="flex:1"></div><button class="btn-primary" data-act="start"' + (S.selected.length ? '' : ' disabled') + '>Los geht\'s</button>';
    },
  };

  // Kameras koppeln
  VIEWS.pairing = {
    title: () => 'Kameras',
    enter() { if (S.role === 'host' && ['idle', 'failed'].includes(S.link.state)) Link.startHost(); },
    leave() { if (S.role === 'camera') leaveCameraRole(); },
    render() {
      const seg = '<div class="seg"><button class="' + (S.role === 'host' ? 'on' : '') + '" data-act="role" data-v="host">Board-Gerät (Host)</button><button class="' + (S.role === 'camera' ? 'on' : '') + '" data-act="role" data-v="camera">Kamera 2</button></div>';
      return seg + (S.role === 'host' ? this.host() : this.camera());
    },
    host() {
      let top;
      if (Link.connected()) {
        top = '<div class="card row"><span style="font-size:1.6rem;color:var(--accent)">✓</span><div><b>Kamera 2 verbunden</b><div class="dim small">' + esc(S.remote.name) + '</div></div></div>';
      } else {
        const url = location.origin + location.pathname + '#join=' + S.link.code;
        const state = S.link.state === 'failed' ? '<div class="small" style="color:var(--danger)">' + esc(S.link.error) + '</div><button class="btn-small" data-act="restarthost">Neu versuchen</button>'
          : '<div class="row" style="justify-content:center"><span class="spinner"></span><span class="dim small">' + (S.link.state === 'starting' ? 'Starte …' : 'Warte auf Kamera 2 …') + '</span></div>';
        top = '<div class="card col center"><div class="dim">Auf Kamera 2 diesen Code eingeben oder den QR-Code scannen</div>'
          + '<div class="bigcode">' + esc(S.link.code || '······') + '</div>'
          + (S.link.code ? '<div class="qr">' + qrSVG(url) + '</div>' : '') + state + '</div>';
      }
      const one = !S.settings.hostCam;
      const modeSeg = '<div class="label">Aufbau</div><div class="seg"><button class="' + (!one ? 'on' : '') + '" data-act="hostcam" data-v="1">2 Kameras</button><button class="' + (one ? 'on' : '') + '" data-act="hostcam" data-v="0">1 Kamera + Anzeige</button></div>'
        + (one ? '<div class="dim small">Kamera 2 filmt die Scheibe. Dieses Gerät zeigt nur den Spielstand und steuert das Spiel.</div>' : '');
      return top + modeSeg + '<div class="card col">'
        + (one ? statusRow('Dieses Gerät', 'ok', 'nur Anzeige') : statusRow('Kamera 1 (dieses Gerät)', S.calLocal && !S.cam.warning ? 'ok' : 'warn', S.cam.denied ? 'Zugriff verweigert' : (S.cam.warning || (S.calLocal ? 'bereit' : 'nicht kalibriert'))))
        + statusRow('Kamera 2', Link.connected() ? (S.remote.calibrated && !S.remote.warning ? 'ok' : 'warn') : '', Link.connected() ? (S.remote.warning || (S.remote.calibrated ? 'bereit' : 'nicht kalibriert')) : 'nicht verbunden')
        + '<div class="dim small">Stelle die Handys im Querformat seitlich vor die Scheibe, ungefähr 90° zueinander versetzt, damit beide den Pfeilschaft von der Seite sehen. Beide Geräte brauchen Internet, am besten im selben WLAN.</div></div>'
        + (Link.connected() && S.remote.torch ? '<button class="btn-secondary" data-act="torch" data-v="remote">🔦 Blitz von Kamera 2 ' + (S.remote.torch === 2 ? 'ausschalten' : 'einschalten') + '</button>' : '')
        + '<div style="flex:1"></div><button class="btn-primary" data-act="go" data-to="calibration">' + (one ? 'Kamera 2 kalibrieren' : 'Kameras kalibrieren') + '</button>';
    },
    camera() {
      if (Link.connected()) {
        return '<div class="card col center"><div style="font-size:2.6rem">📷</div><h2>Kamera 2 aktiv</h2><div class="dim small">Verbunden mit dem Host</div></div>'
          + '<div class="card col">' + statusRow('Kalibrierung', S.calLocal ? 'ok' : 'warn', S.calLocal ? 'vom Host erhalten' : 'wartet auf den Host')
          + statusRow('Bild', S.cam.warning || S.cam.denied ? 'warn' : 'ok', S.cam.denied ? 'Zugriff verweigert' : (S.cam.warning || 'Licht in Ordnung'))
          + (S.cam.denied ? '<div class="issue">' + esc(S.cam.error) + '</div>' : '')
          + (S.cam.torch ? '<button class="btn-secondary" data-act="torch" data-v="local">🔦 Blitz ' + (S.cam.torch === 2 ? 'ausschalten' : 'einschalten') + '</button>' : '<div class="dim small">Blitz: in diesem Browser nicht schaltbar (iPhone/Safari). Beleuchte die Scheibe mit einer Lampe.</div>')
          + '<div class="dim small">Handy im Querformat fest aufstellen, Display bleibt an und die App im Vordergrund. Kalibrierung und Spiel steuerst du auf dem Host.</div></div>'
          + '<button class="btn-secondary btn-danger" data-act="leavecam">Trennen</button>';
      }
      const st = S.link.state;
      const status = st === 'failed' ? '<div class="small" style="color:var(--danger)">' + esc(S.link.error) + '</div>'
        : st === 'connecting' ? '<div class="row"><span class="spinner"></span><span class="dim small">Verbinde …</span></div>' : '';
      return '<div class="dim">Gib den 6-stelligen Code vom Host-Gerät ein oder scanne dessen QR-Code.</div>'
        + '<input type="tel" id="joincode" class="codeinput" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="off" value="' + esc(S.link.code || '') + '">'
        + '<button class="btn-secondary" data-act="scan">📷 QR-Code scannen</button>' + status
        + '<div style="flex:1"></div><button class="btn-primary" data-act="join">Verbinden</button>';
    },
    update() {
      const a = document.activeElement;
      if (a && a.id === 'joincode') return;
      renderAll();
    },
  };

  function leaveCameraRole() {
    Link.stop(); Cam.stop(); S.role = 'host'; keepAwake(false);
  }

  // Kalibrierung (mit Zoom, Lupe und optional 8 Punkten)
  const calUi = S.calUi;
  const MAXZ = 6;
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  VIEWS.calibration = {
    title: () => 'Kalibrierung',
    enter() {
      calUi.useRemote = !S.settings.hostCam && Link.connected();
      this.load();
      if (S.settings.hostCam) Cam.start().then(() => { pushPreviewState(); this.attachMedia(); });
    },
    leave() { pushPreviewState(); },
    load() {
      const cal = calUi.useRemote ? S.calRemote : S.calLocal;
      calUi.points = cal && cal.imagePoints && cal.imagePoints.length >= 4 ? cal.imagePoints.map((p) => ({ x: p.x, y: p.y })) : [];
      calUi.ext = calUi.points.length > 4;
      calUi.side = cal ? cal.side : 'auto';
      calUi.z = 1; calUi.cx = 0.5; calUi.cy = 0.5;
    },
    hadSeg: false,
    render() {
      this.hadSeg = Link.connected();
      if (!S.settings.hostCam && !Link.connected()) {
        return '<div class="card col center"><div style="font-size:2.2rem">📷</div><b>Kamera 2 ist nicht verbunden</b><div class="dim small">Verbinde zuerst Kamera 2 unter „Kameras“. Dieses Gerät filmt in diesem Aufbau nicht.</div></div>';
      }
      const sel = S.settings.hostCam && Link.connected() ? '<div class="seg"><button class="' + (!calUi.useRemote ? 'on' : '') + '" data-act="calcam" data-v="0">Kamera 1 (dieses Gerät)</button><button class="' + (calUi.useRemote ? 'on' : '') + '" data-act="calcam" data-v="1">Kamera 2</button></div>' : '';
      return sel + '<div class="calbox" id="calbox"><div class="msg" id="calmsg">Kamera startet …</div></div>'
        + '<div id="calzoombar"></div><div id="calinfo" class="col"></div>';
    },
    mount() { this.attachMedia(); this.update(); },
    media() { const box = $('#calbox'); return box ? box.querySelector('video,img') : null; },
    attachMedia() {
      const box = $('#calbox'); if (!box) return;
      box.querySelectorAll('video,img,canvas').forEach((n) => n.remove());
      let media = null;
      if (calUi.useRemote) {
        media = document.createElement('img'); media.className = 'remoteimg';
        if (S.remoteUrl) media.src = S.remoteUrl; else media.hidden = true;
      } else if (Cam.stream) {
        media = document.createElement('video'); media.playsInline = true; media.muted = true; media.autoplay = true; media.srcObject = Cam.stream;
        media.play().catch(() => {});
      }
      const msg = $('#calmsg');
      if (media) box.prepend(media);
      msg.textContent = calUi.useRemote ? 'Warte auf das Bild von Kamera 2 …' : (S.cam.denied ? S.cam.error : 'Kamera startet …');
      if (media && media.tagName === 'IMG') media.addEventListener('load', () => { msg.hidden = true; this.draw(); });
      msg.hidden = !!(media && (media.tagName === 'VIDEO' || S.remoteUrl));
      const cvs = document.createElement('canvas'); cvs.id = 'calcvs'; box.appendChild(cvs);
      cvs.addEventListener('pointerdown', (e) => this.down(e));
      cvs.addEventListener('pointermove', (e) => this.move(e));
      cvs.addEventListener('pointerup', (e) => this.up(e));
      cvs.addEventListener('pointercancel', (e) => { this.ptrs.delete(e.pointerId); this.drag = null; this.pinch = null; this.draw(); });
      this.applyView(); this.draw();
    },

    // --- Ansicht (digitaler Zoom, nur zum genauen Setzen der Punkte)
    clampView() { const h = 0.5 / calUi.z; calUi.cx = Math.min(1 - h, Math.max(h, calUi.cx)); calUi.cy = Math.min(1 - h, Math.max(h, calUi.cy)); },
    applyView() {
      const box = $('#calbox'), m = this.media(); if (!box || !m) return;
      this.clampView();
      const w = box.clientWidth, h = box.clientHeight, z = calUi.z;
      m.style.transformOrigin = '0 0';
      m.style.transform = 'translate(' + ((0.5 - calUi.cx * z) * w) + 'px,' + ((0.5 - calUi.cy * z) * h) + 'px) scale(' + z + ')';
    },
    setZoomView(z, cx, cy) {
      calUi.z = Math.min(MAXZ, Math.max(1, z));
      if (cx !== undefined) { calUi.cx = cx; calUi.cy = cy; }
      this.applyView(); this.draw();
    },
    toScreen(p, w, h) { return [((p.x - calUi.cx) * calUi.z + 0.5) * w, ((p.y - calUi.cy) * calUi.z + 0.5) * h]; },
    fromClient(e) {
      const r = $('#calbox').getBoundingClientRect();
      const sx = (e.clientX - r.left) / r.width, sy = (e.clientY - r.top) / r.height;
      return { x: clamp01((sx - 0.5) / calUi.z + calUi.cx), y: clamp01((sy - 0.5) / calUi.z + calUi.cy), px: sx * r.width, py: sy * r.height, r };
    },
    maxPoints() { return calUi.ext ? 8 : 4; },
    /** Springt (vergrößert) zu einer Stelle im Bild. */
    focusOn(p, z) { this.setZoomView(Math.max(calUi.z, z || 3), p.x, p.y); this.update(); },
    /** Wo müsste der nächste Punkt liegen? (aus den ersten vier Punkten berechnet) */
    predicted(i) {
      if (calUi.points.length < 4) return null;
      const c = DV.makeCalibration(calUi.points.slice(0, 4), calUi.side); const inv = c && DV.invertH(c.h);
      const t = DV.CAL_TARGETS[i]; if (!inv || !t) return null;
      const q = DV.applyH(inv, t.x, t.y);
      return { x: clamp01(q.x), y: clamp01(q.y) };
    },

    // --- Zeigereingaben: Punkt setzen/ziehen, schieben, Pinch-Zoom
    ptrs: new Map(), drag: null, pinch: null,
    down(e) {
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* egal */ }
      if (this.ptrs.size === 2) {
        const [a, b] = [...this.ptrs.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: calUi.z }; this.drag = null; return;
      }
      const n = this.fromClient(e);
      let best = -1, bd = 36;
      calUi.points.forEach((p, i) => { const sp = this.toScreen(p, n.r.width, n.r.height); const d = Math.hypot(sp[0] - n.px, sp[1] - n.py); if (d < bd) { bd = d; best = i; } });
      this.drag = best >= 0
        ? { mode: 'pt', index: best, ox: calUi.points[best].x - n.x, oy: calUi.points[best].y - n.y }
        : { mode: 'tap', sx: e.clientX, sy: e.clientY, cx0: calUi.cx, cy0: calUi.cy, moved: false };
      this.draw();
    },
    move(e) {
      if (this.ptrs.has(e.pointerId)) this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.ptrs.size >= 2) {
        const [a, b] = [...this.ptrs.values()];
        this.setZoomView(this.pinch.z * (Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.d));
        return;
      }
      const dr = this.drag; if (!dr) return;
      if (dr.mode === 'pt') {
        const n = this.fromClient(e);
        calUi.points[dr.index] = { x: clamp01(n.x + dr.ox), y: clamp01(n.y + dr.oy) };
        this.draw();
      } else {
        const r = $('#calbox').getBoundingClientRect();
        const dx = e.clientX - dr.sx, dy = e.clientY - dr.sy;
        if (!dr.moved && Math.hypot(dx, dy) > 8) dr.moved = true;
        if (dr.moved && calUi.z > 1) { calUi.cx = dr.cx0 - dx / (r.width * calUi.z); calUi.cy = dr.cy0 - dy / (r.height * calUi.z); this.applyView(); this.draw(); }
      }
    },
    up(e) {
      this.ptrs.delete(e.pointerId);
      if (this.pinch) { if (this.ptrs.size < 2) this.pinch = null; this.drag = null; this.update(); return; }
      const dr = this.drag; this.drag = null;
      if (dr && dr.mode === 'tap' && !dr.moved && calUi.points.length < this.maxPoints()) {
        const n = this.fromClient(e); calUi.points.push({ x: n.x, y: n.y });
        if (calUi.z > 1) { const nx = this.predicted(calUi.points.length); if (nx && calUi.points.length < this.maxPoints()) { calUi.cx = nx.x; calUi.cy = nx.y; this.applyView(); } }
      }
      this.update();
    },

    ready() { const n = calUi.points.length; return n === 4 || n === 8; },
    hwZoom() { const z = calUi.useRemote ? S.remote.zoom : S.cam.zoom; return z ? z.cur : null; },
    cal() {
      const n = calUi.points.length; if (n < 4) return null;
      return DV.makeCalibration(n === 8 ? calUi.points : calUi.points.slice(0, 4), calUi.side, this.hwZoom());
    },
    draw() {
      const cvs = $('#calcvs'); if (!cvs) return;
      const box = $('#calbox'); const dpr = window.devicePixelRatio || 1;
      const w = box.clientWidth, h = box.clientHeight;
      if (cvs.width !== Math.round(w * dpr)) { cvs.width = Math.round(w * dpr); cvs.height = Math.round(h * dpr); }
      const c = cvs.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
      const cal = this.cal(); const inv = cal && DV.invertH(cal.h);
      if (inv) {
        const sp = (a, r) => { const b = DV.pointAt(a, r); const n = DV.applyH(inv, b.x, b.y); return this.toScreen(n, w, h); };
        c.strokeStyle = 'rgba(34,197,94,.95)'; c.lineWidth = 1.3;
        for (const r of DV.RING_RADII) {
          c.beginPath();
          for (let k = 0; k <= 72; k++) { const q = sp(k * 5, r); if (k === 0) c.moveTo(q[0], q[1]); else c.lineTo(q[0], q[1]); }
          c.stroke();
        }
        c.strokeStyle = 'rgba(34,197,94,.7)'; c.lineWidth = 0.9; c.beginPath();
        for (let k = 0; k < 20; k++) { const a = 9 + k * 18; const p0 = sp(a, DV.R.outerBull), p1 = sp(a, DV.R.doubleOut); c.moveTo(p0[0], p0[1]); c.lineTo(p1[0], p1[1]); }
        c.stroke();
      }
      const nextIdx = calUi.points.length;
      calUi.points.forEach((p, i) => {
        const [x, y] = this.toScreen(p, w, h);
        const active = this.drag && this.drag.mode === 'pt' && this.drag.index === i;
        c.strokeStyle = '#ffe14d'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, active ? 14 : 9, 0, Math.PI * 2); c.stroke();
        c.beginPath(); c.moveTo(x - 5, y); c.lineTo(x + 5, y); c.moveTo(x, y - 5); c.lineTo(x, y + 5); c.stroke();
        c.fillStyle = '#ffe14d'; c.font = '700 13px sans-serif'; c.fillText(String(i + 1), x + 12, y - 10);
      });
      const pr = nextIdx >= 4 && nextIdx < this.maxPoints() ? this.predicted(nextIdx) : null;
      if (pr) { const [x, y] = this.toScreen(pr, w, h); c.strokeStyle = 'rgba(255,225,77,.8)'; c.setLineDash([4, 4]); c.lineWidth = 2; c.beginPath(); c.arc(x, y, 16, 0, Math.PI * 2); c.stroke(); c.setLineDash([]); }
      // Lupe beim Ziehen eines Punktes
      const m = this.media();
      if (this.drag && this.drag.mode === 'pt' && m) {
        const nw = m.videoWidth || m.naturalWidth, nh = m.videoHeight || m.naturalHeight;
        const p = calUi.points[this.drag.index];
        if (nw && nh && p) {
          const R = Math.min(64, w * 0.16), mag = 4;
          const sw = (2 * R / mag) / (w * calUi.z) * nw, sh = (2 * R / mag) / (h * calUi.z) * nh;
          const [px] = this.toScreen(p, w, h);
          const lx = px < w / 2 ? w - R - 10 : R + 10, ly = R + 10;
          c.save(); c.beginPath(); c.arc(lx, ly, R, 0, Math.PI * 2); c.clip();
          try { c.drawImage(m, p.x * nw - sw / 2, p.y * nh - sh / 2, sw, sh, lx - R, ly - R, 2 * R, 2 * R); } catch (err) { c.fillStyle = '#222'; c.fill(); }
          c.restore();
          c.strokeStyle = '#ffe14d'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(lx - R, ly); c.lineTo(lx + R, ly); c.moveTo(lx, ly - R); c.lineTo(lx, ly + R); c.stroke();
          c.strokeStyle = '#fff'; c.lineWidth = 3; c.beginPath(); c.arc(lx, ly, R, 0, Math.PI * 2); c.stroke();
        }
      }
    },
    update() {
      if (Link.connected() !== this.hadSeg) { renderAll(); return; }
      const info = $('#calinfo'); if (!info) return;
      this.draw();
      const a = document.activeElement;
      if (a && a.id === 'hwzoom') return;
      const n = calUi.points.length, max = this.maxPoints(), T = DV.CAL_TARGETS;
      const cal = n >= 4 ? this.cal() : null;

      // Ansicht-Zoom und Punktwahl direkt unter dem Bild
      const zb = [1, 2, 3, 4, 6].map((v) => '<button class="' + (Math.abs(calUi.z - v) < 0.2 ? 'on' : '') + '" data-act="calz" data-v="' + v + '">' + v + '×</button>').join('');
      const chips = calUi.points.map((p, i) => '<button class="chipbtn" data-act="calfocus" data-i="' + i + '">' + (i + 1) + '</button>').join('');
      $('#calzoombar').innerHTML = '<div class="row between"><span class="label">Ansicht vergrößern</span><span class="dim small">Zwei Finger = Zoom</span></div><div class="seg">' + zb + '</div>'
        + (n ? '<div class="row chiprow"><span class="dim small">Punkt prüfen:</span>' + chips + '</div>' : '');

      let legend;
      if (n < max) {
        const t = T[n];
        const hl = '<circle cx="' + t.x + '" cy="' + -t.y + '" r="22" fill="none" stroke="#ffe14d" stroke-width="7"/>';
        legend = '<div class="callegend"><div style="width:96px;height:96px;flex:none">' + boardSVG([], false).replace('</svg>', hl + '</svg>') + '</div>'
          + '<div><div class="step">Schritt ' + (n + 1) + ' von ' + max + '</div><b>Tippe auf den ' + esc(t.name) + ', außen am Doppelring.</b>'
          + (n >= 4 ? '<div class="dim small">Der gestrichelte Kreis zeigt die erwartete Stelle.</div>' : '<div class="dim small">Tipp: erst grob setzen, dann mit „Punkt prüfen“ vergrößern und genau nachziehen.</div>') + '</div></div>';
      } else {
        legend = '<div><b>Alle ' + max + ' Punkte gesetzt</b><div class="dim small">Prüfe mit „Punkt prüfen“ in der Vergrößerung, ob das grüne Gitter genau auf den Drähten liegt. Punkte lassen sich mit dem Finger nachziehen.</div></div>';
      }
      let acc = '';
      if (cal && (n === 4 || n === 8)) {
        const fw = Cam.width(); const fh = Math.round(fw * (Cam.latest ? Cam.latest.h / Cam.latest.w : 9 / 16));
        const mm = DV.boardPixelSize(cal, fw, fh);
        const q = mm < 0.7 ? ['sehr gut', 'ok'] : mm < 1.2 ? ['gut', 'ok'] : mm < 2 ? ['mittel', 'warn'] : ['grob', 'warn'];
        acc = '<div class="acc"><span class="dot ' + q[1] + '"></span><span>Genauigkeit: <b>' + q[0] + '</b> · ca. ' + mm.toFixed(2).replace('.', ',') + ' mm pro Bildpunkt</span></div>'
          + (q[1] === 'warn' ? '<div class="dim small">Zu grob: Stelle die Kamera näher an die Scheibe oder zoome so weit, dass die Scheibe das Bild füllt (Kamera-Zoom unten).</div>' : '');
        if (n === 8) acc += '<div class="acc"><span class="dot ' + (cal.rms < 1.5 ? 'ok' : 'warn') + '"></span><span>Abweichung der Punkte: <b>' + cal.rms.toFixed(1).replace('.', ',') + ' mm</b></span></div>'
          + (cal.rms >= 1.5 ? '<div class="dim small">Ein Punkt sitzt wohl nicht genau auf dem Draht. Prüfe die Punkte in der Vergrößerung.</div>' : '');
      }

      const modeSeg = '<div class="label">Genauigkeit der Kalibrierung</div><div class="seg"><button class="' + (!calUi.ext ? 'on' : '') + '" data-act="calmode" data-v="4">4 Punkte (schnell)</button><button class="' + (calUi.ext ? 'on' : '') + '" data-act="calmode" data-v="8">8 Punkte (genauer)</button></div>';
      const hz = calUi.useRemote ? S.remote.zoom : S.cam.zoom;
      const hw = hz ? '<div class="card col"><div class="row between"><b>Kamera-Zoom</b><b id="hwzval">' + Number(hz.cur).toFixed(1).replace('.', ',') + '×</b></div>'
        + '<input type="range" id="hwzoom" data-set="hwzoom" min="' + hz.min + '" max="' + hz.max + '" step="' + hz.step + '" value="' + hz.cur + '">'
        + '<div class="dim small">Echter Kamera-Zoom macht die Scheibe schärfer. Beim Ändern müssen die Punkte neu gesetzt werden.</div></div>'
        : '<div class="dim small">Echter Kamera-Zoom wird von diesem Gerät im Browser nicht angeboten. Stelle das Handy näher an die Scheibe, damit sie das Bild füllt.</div>';
      const tv = calUi.useRemote ? S.remote.torch : S.cam.torch;
      const torch = '<button class="btn-secondary" data-act="torch" data-v="cal">🔦 Blitz ' + (tv === 2 ? 'ausschalten' : 'einschalten') + (tv ? '' : ' (nicht möglich)') + '</button>';
      const sides = [['auto', 'Auto'], ['top', 'Oben'], ['right', 'Rechts'], ['bottom', 'Unten'], ['left', 'Links']]
        .map(([k, l]) => '<button class="' + (calUi.side === k ? 'on' : '') + '" data-act="calside" data-v="' + k + '">' + l + '</button>').join('');
      info.innerHTML = '<div class="card col">' + legend + acc + '</div>' + modeSeg
        + (n >= 4 ? '<div class="label">Kamera steht (von der Scheibe aus gesehen)</div><div class="seg">' + sides + '</div>' : '')
        + hw + torch
        + '<button class="btn-primary" data-act="calsave"' + (this.ready() ? '' : ' disabled') + '>' + (this.ready() || n < 4 ? 'Kalibrierung speichern' : 'Noch ' + (8 - n) + ' Punkte setzen') + '</button>'
        + '<div class="row"><button class="btn-secondary" data-act="calundo"' + (n ? '' : ' disabled') + '>Letzten Punkt entfernen</button><button class="btn-secondary" data-act="calreset"' + (n ? '' : ' disabled') + '>Neu beginnen</button></div>';
    },
  };

  // Spielbildschirm
  VIEWS.game = {
    title: () => (S.game ? DV.MODES[S.game.config.mode].title : ''),
    left: () => '<button class="btn-text" data-act="exit">Beenden</button>',
    right: () => (!S.settings.manual && ((S.settings.hostCam && S.cam.torch) || (Link.connected() && S.remote.torch)) ? '<button class="btn-icon" data-act="torch" data-v="all" aria-label="Blitz">' + (S.cam.torch === 2 || S.remote.torch === 2 ? '🔦' : '💡') + '</button>' : '')
      + (S.settings.manual ? '' : '<button class="btn-icon" data-act="toggleCam" aria-label="Kamerabild">' + (S.settings.showCam ? '🎥' : '📹') + '</button>')
      + '<button class="btn-icon" data-act="undo" aria-label="Rückgängig"' + (S.game && S.game.canUndo ? '' : ' disabled') + '>↶</button>',
    enter() { keepAwake(true); },
    render() {
      const g = S.game; if (!g) return '';
      const p = g.player; const mode = g.config.mode;
      const head = g.x01 ? p.score : mode === 'cricket' ? p.points : (p.target > 20 ? 'Bull' : p.target);
      const sub = g.x01 ? (DV.playerStats(p).darts === 0 ? 'Rest' : 'Rest · Ø ' + DV.playerStats(p).average.toFixed(1)) : mode === 'cricket' ? 'Punkte' : 'Nächstes Ziel';
      let chk = '';
      if (g.x01 && !g.finished && g.dartsLeft > 0 && p.score <= 170) {
        const s = DV.suggestCheckout(p.score, g.dartsLeft, g.config.doubleOut);
        if (s) chk = '<div><span class="chip-warn">Checkout: ' + s.join(' · ') + '</span></div>';
      }
      const issue = cameraIssues()[0];
      const chips = [0, 1, 2].map((i) => {
        const t = g.turn[i];
        if (!t) return '<div class="throw empty">–</div>';
        return '<button class="throw' + (t.review ? ' review' : '') + (S.sel === i ? ' sel' : '') + '" data-act="selthrow" data-i="' + i + '">' + DV.label(t) + (t.review ? ' ⚠' : t.manual ? ' ✋' : '') + '<small>' + DV.score(t) + (t.review && t.alt ? ' · oder ' + DV.label(t.alt) : '') + '</small></button>';
      }).join('');
      const others = g.players.map((o, i) => ({ o, i })).filter((x) => x.i !== g.current).map((x) =>
        '<div class="other"><span>' + esc(x.o.name) + '</span><b>' + (g.x01 ? x.o.score : mode === 'cricket' ? x.o.points : (x.o.target > 20 ? 'Bull' : x.o.target)) + '</b></div>').join('');
      let cricket = '';
      if (mode === 'cricket') {
        const sym = (m) => (m >= 3 ? '◎' : m === 2 ? '✕' : m === 1 ? '/' : '·');
        cricket = '<div class="card tight"><table class="cricket"><tr><th></th>' + g.players.map((x, i) => '<th class="' + (i === g.current ? 'cur' : '') + '">' + esc(x.name) + '</th>').join('') + '</tr>'
          + DV.CRICKET_NUMBERS.map((n) => '<tr><td>' + (n === 25 ? 'Bull' : n) + '</td>' + g.players.map((x) => '<td class="' + ((x.marks[n] || 0) >= 3 ? 'full' : '') + '">' + sym(x.marks[n] || 0) + '</td>').join('') + '</tr>').join('') + '</table></div>';
      }
      const markers = g.turn.filter((t) => t.x !== null).map((t, i) => ({ x: t.x.toFixed(1), y: t.y.toFixed(1), label: DV.label(t), review: t.review, manual: t.manual, sel: S.sel === g.turn.indexOf(t) }));
      let fix;
      if (S.sel !== null && g.turn[S.sel]) {
        const st = g.turn[S.sel];
        fix = '<div class="fixrow"><span class="grow">' + (S.settings.manual ? 'Wähle die richtige Zahl' : 'Tippe die richtige Stelle auf der Scheibe an') + '</span>'
          + (st.alt ? '<button class="btn-small" data-act="usealt">Stattdessen ' + DV.label(st.alt) + '</button>' : '')
          + (st.review ? '<button class="btn-small" data-act="accept">Stimmt</button>' : '') + '<button class="btn-small btn-danger" data-act="delthrow">Löschen</button></div>';
      } else fix = '<div class="hint">' + (g.locked ? 'Wurf antippen, um ihn zu ändern' : S.settings.manual ? 'Gib deinen Wurf ein' : 'Pfeil fehlt? Stelle auf der Scheibe antippen') + '</div>';
      const man = S.settings.manual;
      const main = g.locked ? '<button class="btn-primary stick" data-act="next">' + (man ? 'Weiter zum nächsten Spieler' : 'Darts entnommen, weiter') + '</button>'
        : g.turn.length ? '<button class="btn-primary stick" data-act="next">Spieler wechseln</button>' : '<div class="wait stick">' + (man ? 'Dart eingeben …' : 'Wirf deinen Dart …') + '</div>';
      const m = S.mult;
      const pad = '<div class="pad"><div class="seg">' + [[1, 'Einfach'], [2, 'Doppel'], [3, 'Triple']].map(([v, l]) => '<button class="' + (m === v ? 'on' : '') + '" data-act="mult" data-v="' + v + '">' + l + '</button>').join('') + '</div>'
        + '<div class="numgrid">' + Array.from({ length: 20 }, (_, i) => '<button data-act="num" data-n="' + (i + 1) + '">' + (i + 1) + '</button>').join('') + '</div>'
        + '<div class="padrow"><button data-act="bull"' + (m === 3 ? ' disabled' : '') + '>Bull ' + (m === 2 ? '50' : '25') + '</button><button data-act="miss">Daneben 0</button></div></div>';

      let overlay = '';
      if (S.exitOpen) {
        overlay = '<div class="dialog"><h2>Spiel beenden?</h2><div class="dim">Der aktuelle Spielstand geht verloren.</div><button class="btn-primary" data-act="endgame">Beenden</button><button class="btn-secondary" data-act="cancelexit">Weiterspielen</button></div>';
      } else if (g.finished) {
        const w = g.players[g.winner]; const ws = DV.playerStats(w);
        overlay = '<div class="dialog"><div class="trophy">🏆</div><h2>' + esc(w.name) + ' gewinnt!</h2><div class="dim">' + (g.x01 ? 'Ø ' + ws.average.toFixed(1) + ' · ' : '') + ws.darts + ' Darts</div>'
          + '<button class="btn-primary" data-act="rematch">Revanche</button><div class="row"><button class="btn-secondary" data-act="undo">Rückgängig</button><button class="btn-secondary" data-act="endgame">Beenden</button></div></div>';
      }
      $('#overlay').innerHTML = overlay; $('#overlay').hidden = !overlay;

      return '<div class="game' + (man ? ' manual' : '') + '"><div class="col">' + (issue ? '<div class="issue">⚠ ' + esc(issue) + '</div>' : '')
        + '<div class="card scorecard"><div class="who">' + esc(p.name) + '</div><div class="big' + (g.busted ? ' bust' : '') + '">' + head + '</div><div class="dim">' + sub + '</div>'
        + (g.busted ? '<div class="bust-text">BUST, keine Punkte</div>' : '') + chk + '</div>'
        + '<div class="throws">' + chips + '</div>' + cricket + (others ? '<div class="others">' + others + '</div>' : '') + '</div>'
        + '<div class="col">' + (man ? pad : '<div class="boardwrap">' + boardSVG(markers, true) + '</div>') + fix + main + '</div></div>';
    },
  };

  // Spieler
  VIEWS.players = {
    title: () => 'Spieler',
    render() {
      const list = S.profiles.map((p) => {
        const s = p.stats; const avg = s.x01Darts ? (s.x01Points / s.x01Darts * 3).toFixed(1) : '–';
        const cell = (v, l) => '<div><b>' + v + '</b><span>' + l + '</span></div>';
        return '<div class="card"><div class="row between"><b style="font-size:1.1rem">' + esc(p.name) + '</b><button class="btn-small btn-danger" data-act="delplayer" data-id="' + p.id + '">Löschen</button></div>'
          + '<div class="stats">' + cell(s.games, 'Spiele') + cell(s.wins, 'Siege') + cell(avg, 'Ø (3 Darts)') + cell(s.t100, '100+') + cell(s.t140, '140+') + cell(s.t180, '180')
          + cell(s.bestCheckout || '–', 'Bester Checkout') + cell(s.bestAvg ? s.bestAvg.toFixed(1) : '–', 'Bester Ø') + cell(s.darts, 'Darts') + '</div></div>';
      }).join('');
      return '<div class="inline-add"><input type="text" id="newname" placeholder="Neuer Spieler" maxlength="20" autocapitalize="words"><button class="btn-small" data-act="addplayer">Hinzufügen</button></div>' + list;
    },
  };

  // Einstellungen
  VIEWS.settings = {
    title: () => 'Einstellungen',
    render() {
      const s = S.settings;
      const sw = (key, label, on) => '<label class="toggle"><span>' + label + '</span><span class="switch"><input type="checkbox" data-set="' + key + '"' + (on ? ' checked' : '') + '><span></span></span></label>';
      const seg = (key, opts, cur) => '<div class="seg">' + opts.map(([v, l]) => '<button class="' + (String(cur) === String(v) ? 'on' : '') + '" data-act="setseg" data-key="' + key + '" data-v="' + v + '">' + l + '</button>').join('') + '</div>';
      return '<div class="col"><div class="label">Darstellung</div>' + seg('theme', [['dark', 'Dunkel'], ['light', 'Hell'], ['system', 'System']], s.theme) + '</div>'
        + '<div class="card col"><div class="label">Rückmeldung</div>' + sw('sound', 'Ton bei erkanntem Wurf', s.sound) + sw('haptics', 'Vibration (nur Android)', s.haptics) + '</div>'
        + '<div class="card col"><div class="label">Erkennung</div><div>Empfindlichkeit</div>' + seg('sensitivity', [[0, 'Niedrig'], [1, 'Normal'], [2, 'Hoch']], s.sensitivity)
        + '<div>Rückfrage unter <b id="confval">' + Math.round(s.minConf * 100) + ' %</b> Sicherheit</div><input type="range" min="30" max="90" step="5" value="' + Math.round(s.minConf * 100) + '" data-set="minConf">'
        + '<div>Auflösung der Erkennung</div>' + seg('res', [[640, 'Normal'], [960, 'Hoch (genauer)']], s.res)
        + sw('autoAdvance', 'Nächster Spieler automatisch', s.autoAdvance) + sw('showCam', 'Kamerabild im Spiel zeigen', s.showCam)
        + '<div class="dim small">„Hoch“ erkennt die Spitze genauer, braucht aber mehr Akku und ein schnelleres Handy. Bei vielen Fehlerkennungen durch Schatten oder Flackerlicht die Empfindlichkeit senken. Werden Pfeile übersehen, erhöhen.</div></div>'
        + '<div class="card col"><div class="label">Spiel</div>' + sw('doubleOut', 'Double Out als Standard', s.doubleOut) + '</div>'
        + '<div class="card col"><div class="label">Kalibrierung</div><button class="btn-secondary" data-act="go" data-to="calibration">Kameras neu kalibrieren</button>'
        + '<button class="btn-secondary btn-danger" data-act="delcal">Kalibrierung von Kamera 1 löschen</button></div>';
    },
  };

  // ───────────────────────── Scanner (QR-Code lesen)

  let scanStream = null, scanRaf = 0;
  async function openScanner() {
    if (typeof jsQR === 'undefined') { show('QR-Scanner nicht geladen. Gib den Code per Hand ein.', 'warning'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch (e) { show('Kamerazugriff verweigert. Gib den Code per Hand ein.', 'warning'); return; }
    scanStream = stream;
    const el = document.createElement('div'); el.className = 'scanner'; el.id = 'scanner';
    el.innerHTML = '<video playsinline muted autoplay></video><div class="cap">QR-Code des Host-Geräts scannen</div><button class="btn-secondary" data-act="closescan">Abbrechen</button>';
    document.body.appendChild(el);
    const v = el.querySelector('video'); v.srcObject = stream; v.play().catch(() => {});
    const cvs = document.createElement('canvas'); const ctx = cvs.getContext('2d', { willReadFrequently: true });
    const loop = () => {
      scanRaf = requestAnimationFrame(loop);
      if (v.readyState < 2 || !v.videoWidth) return;
      const w = 480, h = Math.round(480 * v.videoHeight / v.videoWidth); cvs.width = w; cvs.height = h;
      ctx.drawImage(v, 0, 0, w, h);
      const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h);
      if (code) {
        const c = extractCode(code.data);
        if (c) { closeScanner(); S.link.code = c; joinWith(c); }
      }
    };
    loop();
  }
  function closeScanner() {
    cancelAnimationFrame(scanRaf);
    if (scanStream) scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
    const el = $('#scanner'); if (el) el.remove();
  }
  function extractCode(text) {
    if (/^\d{6}$/.test(text)) return text;
    const m = /[#&?]join=(\d{6})/.exec(text);
    return m ? m[1] : null;
  }
  function joinWith(code) {
    if (!/^\d{6}$/.test(code)) { show('Der Code besteht aus 6 Ziffern.', 'warning'); return; }
    Link.startCamera(code); refresh();
  }

  // ───────────────────────── Eingaben

  document.addEventListener('click', (e) => {
    const board = e.target.closest('svg.board[data-tap]');
    if (board && S.game) {
      const pt = board.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const m = pt.matrixTransform(board.getScreenCTM().inverse());
      correctAt(m.x, -m.y);
      return;
    }
    const el = e.target.closest('[data-act]'); if (!el) return;
    const d = el.dataset; const act = d.act;
    switch (act) {
      case 'back': back(); break;
      case 'go': go(d.to); break;
      case 'mode': S.config.mode = d.v; renderAll(); break;
      case 'pick': {
        const i = S.selected.indexOf(d.id);
        if (i >= 0) S.selected.splice(i, 1);
        else if (S.selected.length < 4) S.selected.push(d.id); else show('Maximal 4 Spieler.', 'info');
        renderAll(); break;
      }
      case 'addplayer': {
        const inp = $('#newname'); const name = inp.value.trim(); if (!name) break;
        const p = newProfile(name); S.profiles.push(p); if (S.view === 'setup' && S.selected.length < 4) S.selected.push(p.id);
        saveProfiles(); renderAll(); break;
      }
      case 'delplayer':
        S.profiles = S.profiles.filter((p) => p.id !== d.id); S.selected = S.selected.filter((id) => id !== d.id); saveProfiles(); renderAll(); break;
      case 'start': startGame(); if (S.game) go('game'); break;
      case 'role':
        if (d.v === S.role) break;
        if (d.v === 'host') { leaveCameraRole(); Link.startHost(); } else { Link.stop(); Cam.stop(); S.role = 'camera'; S.link = { state: 'idle', code: '', error: '' }; }
        renderAll(); break;
      case 'restarthost': Link.startHost(); refresh(); break;
      case 'join': joinWith(($('#joincode') || {}).value || ''); break;
      case 'scan': openScanner(); break;
      case 'closescan': closeScanner(); break;
      case 'leavecam': leaveCameraRole(); S.link.state = 'idle'; renderAll(); break;
      case 'calcam': calUi.useRemote = d.v === '1'; VIEWS.calibration.load(); renderAll(); pushPreviewState(); break;
      case 'hostcam': S.settings.hostCam = d.v === '1'; saveSettings(); if (!S.settings.hostCam) { Cam.stop(); } updateFusion(); renderAll(); break;
      case 'torch': toggleTorch(d.v); break;
      case 'mult': S.mult = Number(d.v); refresh(); break;
      case 'num': manualThrow(Number(d.n), ['', 'single', 'double', 'triple'][S.mult]); break;
      case 'bull': if (S.mult !== 3) manualThrow(25, S.mult === 2 ? 'bullseye' : 'outerBull'); break;
      case 'miss': manualThrow(0, 'miss'); break;
      case 'usealt': if (S.sel !== null && S.game.turn[S.sel] && S.game.turn[S.sel].alt) { const t0 = S.game.turn[S.sel]; S.game.replace(S.sel, DV.makeThrow(t0.alt.segment, t0.alt.ring, { x: t0.x, y: t0.y, manual: true })); S.sel = null; checkFinished(); refresh(); } break;
      case 'calz': VIEWS.calibration.setZoomView(Number(d.v), d.v === '1' ? 0.5 : undefined, d.v === '1' ? 0.5 : undefined); VIEWS.calibration.update(); break;
      case 'calfocus': { const p = calUi.points[Number(d.i)]; if (p) VIEWS.calibration.focusOn(p, 3); break; }
      case 'calmode': calUi.ext = d.v === '8'; if (!calUi.ext && calUi.points.length > 4) calUi.points = calUi.points.slice(0, 4); VIEWS.calibration.update(); break;
      case 'calside': calUi.side = d.v; VIEWS.calibration.update(); break;
      case 'calundo': calUi.points.pop(); VIEWS.calibration.update(); break;
      case 'calreset': calUi.points = []; VIEWS.calibration.update(); break;
      case 'calsave': {
        const cal = VIEWS.calibration.cal(); if (!cal) break;
        if (calUi.useRemote) { S.calRemote = cal; store.set('cal.remote', cal); Link.send({ t: 'cal', cal }); } else setLocalCalibration(cal);
        S.moved = false; updateFusion(); show('Kalibrierung gespeichert.', 'info'); back(); break;
      }
      case 'exit': showExitDialog(); break;
      case 'endgame': endGame(); break;
      case 'cancelexit': S.exitOpen = false; refresh(); break;
      case 'toggleCam': S.settings.showCam = !S.settings.showCam; saveSettings(); if (S.settings.showCam) Cam.start().then(pushPreviewState); pushPreviewState(); renderAll(); break;
      case 'undo': undo(); break;
      case 'next': nextPlayer(); break;
      case 'selthrow': { const i = Number(d.i); S.sel = S.sel === i ? null : i; refresh(); break; }
      case 'delthrow': if (S.sel !== null) { S.game.remove(S.sel); S.sel = null; refresh(); } break;
      case 'accept': if (S.sel !== null) { const g = S.game; g.replace(S.sel, Object.assign({}, g.turn[S.sel], { review: false })); S.sel = null; refresh(); } break;
      case 'rematch': rematch(); break;
      case 'setseg': S.settings[d.key] = d.key === 'sensitivity' || d.key === 'res' ? Number(d.v) : d.v; applySettings(); if (d.key === 'res') { detector.resetBaseline(); } renderAll(); break;
      case 'delcal': setLocalCalibration(null); show('Kalibrierung von Kamera 1 gelöscht.', 'info'); renderAll(); break;
      default: break;
    }
  });

  function showExitDialog() { S.exitOpen = true; refresh(); }

  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-set]'); if (!el) return;
    const k = el.dataset.set;
    if (k === 'cfgDouble') { S.config.doubleOut = el.checked; return; }
    if (k === 'hwzoom') { calUi.points = []; VIEWS.calibration.update(); show('Zoom geändert. Bitte die Punkte neu setzen.', 'info'); return; }
    if (k === 'manual') { S.settings.manual = el.checked; saveSettings(); updateFusion(); renderAll(); return; }
    if (k === 'minConf') { S.settings.minConf = Number(el.value) / 100; applySettings(); return; }
    S.settings[k] = el.checked; applySettings();
    if (k === 'showCam' && el.checked) Cam.start().then(pushPreviewState);
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset && el.dataset.set === 'hwzoom') {
      const v = Number(el.value); const l = $('#hwzval'); if (l) l.textContent = v.toFixed(1).replace('.', ',') + '×';
      if (calUi.useRemote) { Link.send({ t: 'cmd', c: 'zoom', v }); if (S.remote.zoom) S.remote.zoom = Object.assign({}, S.remote.zoom, { cur: v }); } else Cam.setZoom(v);
      return;
    }
    if (el.dataset && el.dataset.set === 'minConf') { const c = $('#confval'); if (c) c.textContent = el.value + ' %'; }
    if (el.id === 'joincode') el.value = el.value.replace(/\D/g, '').slice(0, 6);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'newname') { const b = document.querySelector('[data-act="addplayer"]'); if (b) b.click(); }
    if (e.key === 'Enter' && e.target.id === 'joincode') joinWith(e.target.value);
  });

  function applySettings() {
    saveSettings();
    document.documentElement.dataset.theme = S.settings.theme;
    fuser.minConfidence = S.settings.minConf;
    detector.setSensitivity(S.settings.sensitivity);
    if (S.role === 'host') { Link.send({ t: 'cmd', c: 'sens', v: S.settings.sensitivity }); Link.send({ t: 'cmd', c: 'res', v: S.settings.res }); pushPreviewState(); }
  }

  // ───────────────────────── Start

  document.documentElement.dataset.theme = S.settings.theme;
  const joinMatch = /[#&]join=(\d{6})/.exec(location.hash);
  go('home', true);
  if (joinMatch) {
    history.replaceState(null, '', location.pathname);
    S.role = 'camera'; S.link = { state: 'idle', code: joinMatch[1], error: '' };
    S.stack = ['home']; S.view = 'pairing'; renderAll();
    joinWith(joinMatch[1]);
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

  // Für Tests und Fehlersuche
  window.__dv = { S, Cam, Link, detector, fuser, VIEWS, go, refresh };
})();
