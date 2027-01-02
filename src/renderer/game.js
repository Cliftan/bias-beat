/* Gameplay: falling notes, judgements, holds, health, pause, results.
 * Song position comes from the audio clock (BF.audio.positionMs).
 * Input uses KeyboardEvent.timeStamp so a keypress is judged at when it
 * actually happened, not when the next frame renders. */
(function () {
  'use strict';
  const logic = window.BF.logic;
  const config = window.BF.config;
  const skinCore = window.BF.skin;
  const skinRender = window.BF.skinRender;

  // Preset palettes (kept for editor/preview compat); the active
  // skin object in settings is what gameplay actually draws with.
  const SKIN_COLORS = {};
  for (const id of skinCore.PRESET_IDS) SKIN_COLORS[id] = skinCore.PRESETS[id].laneColors7;

  let binderSkin = null;
  let binderDarkSkin = null;
  let binderShape = null;
  function activeSkin() {
    const s = G.settings || window.BF.state.settings;
    // Admin redesign default: Photocard Binder is the only skin
    // in admin builds (dark variant tints the field, see below).
    if (logic.adminRedesignEnabled(config.ADMIN_BUILD)) {
      const shape = s && s.binderNoteShape === 'diamond' ? 'diamond' : 'bar';
      if (shape !== binderShape) {
        binderShape = shape; binderSkin = null; binderDarkSkin = null;
        if (typeof G !== 'undefined') G.fieldCache = null;
      }
      if (s && s.binderDarkMode) {
        if (!binderDarkSkin) {
          binderDarkSkin = skinCore.presetSkin('photocard-binder');
          binderDarkSkin.playfield = { color: '#241331', opacity: 0.55 };
          binderDarkSkin.laneTint = { alternate: true, color: '#ffffff', opacity: 0.07 };
          binderDarkSkin.comboColor = '#ffd6e8';
          binderDarkSkin.noteShape = shape;
          binderDarkSkin.receptorStyle = shape;
        }
        return binderDarkSkin;
      }
      if (!binderSkin) {
        binderSkin = skinCore.presetSkin('photocard-binder');
        binderSkin.noteShape = shape;
        binderSkin.receptorStyle = shape;
      }
      return binderSkin;
    }
    return s.activeSkin || skinCore.presetSkin(s.skin);
  }

  const G = {
    running: false, paused: false, finished: false,
    map: null, notes: [], settings: null, returnTo: 'stage',
    counts: {}, combo: 0, maxCombo: 0, score: 0, health: 100,
    lastJudgement: null, lastErrorMs: null, errors: [],
    keysDown: new Set(), laneHolds: new Map(), touchLanes: new Map(), laneFlash: [], raf: 0, particles: [], hitFx: [], shakeUntil: 0,
    countInClicks: [],
    fpsFrames: 0, fpsValue: 0, fpsWindowStart: 0,
    audioBuffer: null, bgImage: null, bgCache: null, fieldCache: null, noteDrawStart: 0, startedAt: 0,
    loadGen: 0, bgFadeStart: 0,
    drawTimes: new Float64Array(600), drawCount: 0, drawHead: 0,
    view: null, viewFrame: 0, hudCache: {}, markerIdx: null,
    updateStart: 0, judgedTotal: 0, accCache: 100, colorCache: null, hpGradCache: null, coverGradCache: null
  };

  /* Frame pacing (v1.4.5): uncapped caps pace via frameLoop; paused
   * gameplay drops back to display rate so it never spins a core. */
  const loop = window.BF.frameLoop.createLoop({
    onFrame: () => {
      const t0 = performance.now();
      frame();
      const dt = performance.now() - t0;
      G.drawMsAvg = G.drawMsAvg ? G.drawMsAvg * 0.95 + dt * 0.05 : dt;
      G.drawTimes[G.drawHead] = dt;
      G.drawHead = (G.drawHead + 1) % G.drawTimes.length;
      if (G.drawCount < G.drawTimes.length) G.drawCount++;
    },
    getCap: () => (G.paused || G.finished) ? '60' // vsync is off when uncapped; pace paused to 60
      : logic.effectiveFpsCap(G.settings && G.settings.fpsCap,
          window.BF.state && window.BF.state.appliedFpsCap)
  });

  function canvas() { return document.getElementById('game-canvas'); }

  function resetCounts() {
    G.counts = {};
    for (const j of logic.JUDGEMENTS) G.counts[j.name] = 0;
  }

  function effectsLevel() {
    if (!G.settings || G.settings.reduceMotion) return 'off';
    return G.settings.effects || 'low';
  }

  async function loadAudioFor(map) {
    if (map.audio && map.audio.type === 'file') {
      const bytes = await window.BF.storage.readFileBytes('audio', map.audio);
      return window.BF.audio.decode(bytes);
    }
    return null; // built-in procedural
  }

  /* Loads + fully decodes the background, returning the image (or
   * null). Assignment happens in start() behind a generation guard
   * so a slow load from a previous stage can never land late. */
  async function loadBackground(map) {
    if (!map.background) return null;
    try {
      let url = map.background.dataUrl;
      if (!url && map.background.storedName) {
        const bytes = await window.BF.storage.readFileBytes('background', map.background);
        const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
        url = URL.createObjectURL(new Blob([bytes], { type }));
      }
      if (!url) return null;
      const img = new Image();
      img.src = url;
      await img.decode();
      // Share with the lobby cover cache so returning from
      // gameplay shows this art immediately.
      if (window.BF.adoptBackgroundImage) {
        window.BF.adoptBackgroundImage(map, img, url);
      }
      return img;
    } catch (e) { return null; }
  }

  /* Paint the placeholder stage backdrop (new map's hue gradient).
   * Called synchronously when a stage starts, before any await, so
   * the canvas never shows the previous song's last frame while the
   * new audio/background decode. */
  function paintPlaceholder(map) {
    const cv = canvas();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const W = cv.clientWidth || window.innerWidth;
    const H = cv.clientHeight || window.innerHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    placeholderFill(ctx, W, H, map && map.hue != null ? map.hue : 320);
  }

  function placeholderFill(ctx, W, H, hue) {
    // Admin redesign: loading/flip backdrop matches the binder
    // (soft lavender light / deep plum dark), never the old dark
    // stage gradient. Public builds keep the original look.
    if (logic.adminRedesignEnabled(config.ADMIN_BUILD)) {
      const dark = !!(G.settings && G.settings.binderDarkMode);
      const grad = ctx.createLinearGradient(0, 0, W, H);
      if (dark) {
        grad.addColorStop(0, '#241331'); grad.addColorStop(0.55, '#2e183e');
        grad.addColorStop(1, '#1a1e40');
      } else {
        grad.addColorStop(0, '#e3d3ef'); grad.addColorStop(0.5, '#ecd9e9');
        grad.addColorStop(1, '#dcd6ee');
      }
      ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 70; i++) {
        const x = ((i * 173) % Math.max(1, W)), y = ((i * 97) % Math.max(1, H));
        ctx.fillStyle = dark ? 'rgba(255,183,213,0.16)' : 'rgba(229,72,140,0.13)';
        ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill();
      }
      return;
    }
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'hsl(' + hue + ',65%,18%)');
    grad.addColorStop(0.6, 'hsl(' + ((hue + 16) % 360) + ',62%,22%)');
    grad.addColorStop(1, '#090614');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) {
      const x = ((i * 173) % Math.max(1, W)), y = H * 0.72 + ((i * 97) % Math.max(1, H * 0.26));
      ctx.fillStyle = 'hsla(' + ((hue + i * 7) % 360) + ',95%,75%,0.18)';
      ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    }
  }

  async function start(map, opts) {
    opts = opts || {};
    const settings = window.BF.state.settings;
    G.map = map;
    G.settings = map.tutorial ? Object.assign({}, settings, { noFail: true }) : settings;
    G.returnTo = opts.returnTo || 'stage';
    G.testPlay = !!opts.testPlay;
    // Editor test play can start mid-song (playhead / selection).
    // Notes before the start point are skipped, not missed.
    G.startAtMs = Math.max(0, Math.round(Number(opts.startAtMs) || 0));
    if (map.durationMs && G.startAtMs > Math.max(0, map.durationMs - 1000)) {
      G.startAtMs = 0;
    }
    const mods = { mirror: settings.mirror, random: settings.random, randomSeed: Date.now() % 100000 };
    // Captured at stage start for the result/leaderboard payload:
    // settings could change mid-play, the play's mods cannot.
    G.mods = { mirror: !!settings.mirror, random: !!settings.random,
      noFail: !!G.settings.noFail };
    G.rate = settings.rate;
    // Scroll-speed sections: precompute the SV track + each note's
    // cumulative visual distance once, so the draw loop only
    // subtracts. No svPoints = multiplier 1 = old rendering exactly.
    G.svTrack = logic.buildSvTrack(map.svPoints);
    G.notes = logic.applyMods(map.notes, map.keys, mods).map(n => Object.assign({}, n, {
      judged: n.time < G.startAtMs,
      holdState: n.time < G.startAtMs && n.endTime != null ? 'skipped' : null,
      holdTicks: 0,
      svDist: logic.svDistanceAt(G.svTrack, n.time),
      svTailDist: logic.svDistanceAt(G.svTrack, n.endTime != null ? n.endTime : n.time)
    }));
    resetCounts();
    G.combo = 0; G.maxCombo = 0; G.score = 0; G.health = 100;
    G.lastJudgement = null; G.lastErrorMs = null; G.errors = [];
    G.keysDown.clear(); G.laneHolds.clear(); G.touchLanes.clear(); G.particles = []; G.hitFx = []; G.shakeUntil = 0;
    G.laneFlash = new Array(map.keys).fill(0);
    G.finished = false; G.paused = false; G.noteDrawStart = 0; G.updateStart = 0;
    G.judgedTotal = 0; G.accCache = 100; G.colorCache = null; G.hpGradCache = null; G.coverGradCache = null;
    G.hudCache = {}; G.markerIdx = null; G.view = null;
    G.drawCount = 0; G.drawHead = 0;
    G.bgImage = null; G.bgCache = null; G.fieldCache = null; G.bgFadeStart = 0;
    const gen = ++G.loadGen;

    window.BF.showScreen('game');
    // Same synchronous turn as showing the screen: wipe the previous
    // stage's frame and paint this map's placeholder before the
    // browser can present anything. No stale background flash.
    paintPlaceholder(map);
    document.getElementById('pause-overlay').hidden = true;
    document.getElementById('fail-overlay').hidden = true;

    window.BF.audio.ensureCtx();
    window.BF.audio.setVolumes(settings.musicVolume, settings.sfxVolume, settings.masterVolume);
    window.BF.audio.setHitsoundStyle(settings.hitsoundStyle);
    window.BF.audio.setCustomHitsound(settings.customHitsound);
    let audioBuffer, bgImage;
    try {
      // Audio + background decode in parallel; the stage only starts
      // once both are ready, so count-in never runs over a placeholder
      // that swaps mid-beat.
      [audioBuffer, bgImage] = await Promise.all([loadAudioFor(map), loadBackground(map)]);
    } catch (e) {
      if (gen !== G.loadGen) return;
      window.BF.toast('Could not load song audio: ' + e.message);
      window.BF.showScreen(G.returnTo === 'editor' ? 'editor' : 'stage');
      return;
    }
    if (gen !== G.loadGen) return; // a newer stage superseded this load
    G.audioBuffer = audioBuffer;
    if (audioBuffer && window.BF.seedPreviewClip) {
      window.BF.seedPreviewClip(map, audioBuffer);
    }
    G.bgImage = bgImage;
    G.bgCache = null;
    G.bgFadeStart = bgImage ? performance.now() : 0;
    const durationMs = G.audioBuffer ? G.audioBuffer.duration * 1000 : map.durationMs;
    G.durationMs = durationMs;
    if (G.startAtMs > Math.max(0, durationMs - 1000)) G.startAtMs = 0;
    // Lead-in guarantees the first note is visible/readable at stage
    // start, even when the countdown setting is Skip. For a mid-song
    // test-play start, the "first note" is the first unskipped one
    // and the lead-in is measured back from the start point.
    const firstPlayable = G.notes.find(n => !n.judged);
    const firstNoteMs = firstPlayable ? firstPlayable.time : Infinity;
    // Metronome count-in on the chart's beat grid (v1.4): clicks
    // before song time 0, last click one beat before the first
    // downbeat, so they line up with the tempo. Lead-in extends to
    // fit them; first notes stay visible approaching throughout.
    // Mid-song starts skip the count-in (the music itself is the cue).
    G.countInClicks = G.startAtMs > 0 ? [] : logic.countInSchedule({
      bpm: map.bpm, offsetMs: map.offsetMs, beats: settings.countInBeats
    });
    G.leadInMs = logic.leadInMs({ countdownMs: G.startAtMs > 0 ? 0 : settings.countdownMs,
      firstNoteMs: firstNoteMs - G.startAtMs, scrollSpeed: settings.scrollSpeed,
      countInFirstClickMs: G.countInClicks.length ? G.countInClicks[0].songMs : null });
    G.lastNoteEnd = G.notes.length ? Math.max(G.notes[G.notes.length - 1].time, G.notes[G.notes.length - 1].endTime || 0) : 0;
    skinRender.preloadSkinImages(activeSkin());
    // Prewarm cached layers + note/receptor sprites BEFORE audio
    // starts, so first gameplay frames never pay layer-build cost
    // (blurred background alone was a ~380ms cold hitch).
    try {
      const cv0 = canvas();
      const W0 = cv0.clientWidth || window.innerWidth;
      const H0 = cv0.clientHeight || window.innerHeight;
      const dpr0 = Math.min(window.devicePixelRatio || 1, 1.5);
      const lay0 = (shortsEnabled() && logic.isPortraitViewport(W0, H0))
        ? logic.portraitLayout(W0, H0, map.keys, settings.laneWidthScale)
        : landscapeLayout(W0, H0, map.keys);
      backgroundLayers(W0, H0, dpr0);
      fieldLayer(W0, H0, dpr0, lay0.fieldX, lay0.fieldW, lay0.laneW,
        lay0.receptorY, activeSkin(), lay0.fieldTop || 0);
      const skin0 = activeSkin();
      const noteH0 = (logic.adminRedesignEnabled(config.ADMIN_BUILD) ? 32 : 24) * (settings.noteSize || 1);
      for (let lane = 0; lane < map.keys; lane++) {
        const col = skinCore.laneColor(skin0, map.keys, lane);
        const rc = skinCore.receptorColor(skin0, map.keys, lane);
        const tmp = document.createElement('canvas').getContext('2d');
        skinRender.drawNote(tmp, skin0, { x: 0, y: 20, w: lay0.laneW - 8, h: noteH0, color: col, lane, slot: 'tap' });
        skinRender.drawReceptor(tmp, skin0, { x: 0, y: 20, w: lay0.laneW - 8, h: noteH0, color: rc, lane, down: false, pulse: 0 });
        skinRender.drawReceptor(tmp, skin0, { x: 0, y: 20, w: lay0.laneW - 8, h: noteH0, color: rc, lane, down: true, pulse: 0 });
      }
    } catch (e) { /* prewarm is best-effort */ }
    const playOpts = {
      rate: settings.rate, bpm: map.bpm, offsetMs: map.offsetMs,
      startFromMs: G.startAtMs - G.leadInMs, durationMs,
      countInClicks: G.countInClicks, countInVolume: settings.countInVolume,
      onEnded: () => { if (G.running && !G.finished) finish(); }
    };
    if (G.audioBuffer) window.BF.audio.playBuffer(G.audioBuffer, playOpts);
    else window.BF.audio.playProcedural(window.BF.trackFor(map), playOpts);
    G.running = true;
    loop.stop();
    loop.start();
  }

  function stopAudio() { window.BF.audio.stop(); }
  function quit() {
    G.running = false;
    G.loadGen++;
    loop.stop();
    stopAudio();
    G.bgImage = null; G.bgCache = null; G.fieldCache = null;
    paintPlaceholder(null);
    document.getElementById('pause-overlay').hidden = true;
    document.getElementById('fail-overlay').hidden = true;
    if (G.returnTo === 'editor') {
      window.BF.showScreen('editor');
      window.BF.editor.onReturnFromTestPlay();
    } else {
      window.BF.showScreen('stage');
      window.BF.renderSongList();
    }
  }
  function restart() {
    const map = G.map, returnTo = G.returnTo, testPlay = G.testPlay;
    const startAtMs = G.startAtMs || 0;
    G.running = false; loop.stop(); stopAudio();
    start(map, { returnTo, testPlay, startAtMs });
  }
  async function pause() {
    if (!G.running || G.paused || G.finished) return;
    G.paused = true;
    await window.BF.audio.pause();
    if (window.BF.syncVolumeUi) window.BF.syncVolumeUi();
    document.getElementById('pause-overlay').hidden = false;
  }
  async function resume() {
    if (!G.paused) return;
    document.getElementById('pause-overlay').hidden = true;
    G.paused = false;
    await window.BF.audio.resume();
  }

  function applyJudgement(j, errorMs, lane) {
    G.counts[j.name]++;
    G.judgedTotal++;
    G.accCache = logic.accuracy(G.counts);
    if (errorMs != null) { G.errors.push(errorMs); G.lastErrorMs = errorMs; }
    G.lastJudgement = { name: j.name,
      color: skinCore.judgementColor(activeSkin(), j.name), at: performance.now() };
    if (j.name === 'Miss' || j.name === 'Bad') {
      G.combo = 0;
    } else {
      G.combo++;
      G.maxCombo = Math.max(G.maxCombo, G.combo);
      G.score += Math.round(j.weight * 1000 * (1 + Math.min(G.combo, 500) / 500));
    }
    G.health = logic.clamp(G.health + j.health, 0, 100);
    const fx = effectsLevel();
    const skin = activeSkin();
    if (fx !== 'off' && lane != null && j.name !== 'Miss' && j.name !== 'Bad' &&
        skin.hitEffect !== 'off') {
      const color = skinCore.hitEffectColor(skin, G.map.keys, lane);
      if (skin.hitEffect === 'burst') {
        const count = fx === 'high' ? 10 : 6;
        for (let i = 0; i < count; i++) {
          G.particles.push({ lane, born: performance.now(),
            vx: (Math.random() - 0.5) * 220, vy: -(60 + Math.random() * 180), color });
        }
        if (G.particles.length > 240) G.particles.splice(0, G.particles.length - 240);
      } else { // ring | flash
        G.hitFx.push({ lane, born: performance.now(), color, kind: skin.hitEffect });
        if (G.hitFx.length > 48) G.hitFx.splice(0, G.hitFx.length - 48);
      }
    }
    if (fx === 'high' && (j.name === 'Miss')) G.shakeUntil = performance.now() + 180;
    window.BF.audio.hitSound({ judgement: j.name, combo: G.combo });
    checkFail();
  }

  function checkFail() {
    if (G.health <= 0 && !G.settings.noFail && !G.finished) {
      G.finished = true;
      stopAudio();
      document.getElementById('fail-overlay').hidden = false;
    }
  }

  function keybinds() {
    return G.map.keys === 7 ? G.settings.keybinds7 : G.settings.keybinds4;
  }

  /* Single perceived song position for render, miss timing and
   * judgement: audible position (output-latency compensated) plus
   * the user's offset trim. See logic.effectivePositionMs. */
  function effectivePos(eventAgeMs) {
    const audio = window.BF.audio;
    const raw = audio.positionMs() - (eventAgeMs || 0) * G.settings.rate;
    return logic.effectivePositionMs(raw, audio.outputLatencyMs(),
      G.settings.offsetMs, G.settings.rate);
  }

  function onKeyDown(e) {
    if (!G.running) return;
    if (e.code === 'Escape' || e.code === G.settings.pauseKey) {
      e.preventDefault();
      if (G.paused) resume(); else pause();
      return;
    }
    // Volume hotkeys work playing or paused; a lane/pause/restart
    // bind on the same code always wins.
    const reserved = [...G.settings.keybinds4, ...G.settings.keybinds7,
      G.settings.pauseKey, G.settings.restartKey, 'Escape'];
    const vol = logic.volumeHotkey(e.code, reserved);
    if (vol && window.BF.adjustVolume) {
      e.preventDefault();
      window.BF.adjustVolume(vol.kind, vol.delta); // holding the key keeps stepping
      return;
    }
    if (G.paused || G.finished) return;
    if (e.code === G.settings.restartKey) { e.preventDefault(); restart(); return; }
    const lane = keybinds().indexOf(e.code);
    if (lane === -1) return;
    e.preventDefault();
    if (e.repeat) return;
    pressLane(lane, e.timeStamp, 'key:' + e.code);
  }

  /* One judgement path for keyboard + touch. laneHolds refcounts
   * sources per lane so lifting a finger doesn't break a hold the
   * keyboard (or another finger) is still holding. */
  function pressLane(lane, timeStamp, source) {
    if (!G.running || G.paused || G.finished || lane < 0) return false;
    let holds = G.laneHolds.get(lane);
    if (!holds) { holds = new Set(); G.laneHolds.set(lane, holds); }
    if (holds.has(source)) return false;
    const wasDown = holds.size > 0;
    holds.add(source);
    G.keysDown.add(lane);
    G.laneFlash[lane] = performance.now();
    if (wasDown) return true; // already held: no double judgement
    // Judge at the event's own timestamp, corrected onto the audio clock.
    const eventAgeMs = performance.now() - (timeStamp || performance.now());
    const pos = effectivePos(eventAgeMs);
    let best = null, bestErr = Infinity;
    for (let ni = G.updateStart; ni < G.notes.length; ni++) { const n = G.notes[ni];
      if (n.lane !== lane || n.judged) continue;
      const err = pos - n.time;
      if (Math.abs(err) < Math.abs(bestErr) && Math.abs(err) <= logic.HIT_WINDOW_MS) {
        best = n; bestErr = err;
      }
      if (n.time - pos > logic.HIT_WINDOW_MS) break;
    }
    if (!best) return true;
    best.judged = true;
    if (best.endTime != null) best.holdState = 'holding';
    applyJudgement(logic.judge(bestErr), Math.round(bestErr), lane);
    return true;
  }
  function releaseLane(lane, timeStamp, source) {
    const holds = G.laneHolds.get(lane);
    if (holds) {
      holds.delete(source);
      if (holds.size) return; // another source still holds it
      G.laneHolds.delete(lane);
    }
    G.keysDown.delete(lane);
    if (!G.running || !G.map) return;
    const pos = effectivePos(performance.now() - (timeStamp || performance.now()));
    for (let ni = G.updateStart; ni < G.notes.length; ni++) { const n = G.notes[ni];
      if (n.time - pos > logic.HIT_WINDOW_MS) break;
      if (n.lane === lane && n.holdState === 'holding') {
        if (pos < n.endTime - 120) {
          n.holdState = 'broken';
          G.combo = 0;
          G.health = logic.clamp(G.health - 4, 0, 100);
          G.lastJudgement = { name: 'Hold Break', color: skinCore.judgementColor(activeSkin(), 'Miss'), at: performance.now() };
          checkFail();
        }
      }
    }
  }
  /* Touch lanes (Shorts/mobile): multi-touch pointer events on the
   * canvas, hit-tested against the same geometry draw() uses.
   * Whole lane column is the target (thumb-friendly), judged at the
   * pointer event's timestamp like keys. */
  function shortsEnabled() {
    const s = G.settings || window.BF.state.settings;
    return logic.shortsFeatureEnabled(config.ADMIN_BUILD,
      s && s.adminTestChannel);
  }
  /* Landscape geometry, shared by draw() and touch hit-testing.
   * Admin redesign playfield is larger (Clifton, beta.28): wider
   * lanes + receptors lower, still capped so HUD/side art survive
   * on narrow windows. Public geometry unchanged. */
  function landscapeLayout(W, H, keys) {
    const admin = logic.adminRedesignEnabled(config.ADMIN_BUILD);
    const base = admin ? (keys === 7 ? 102 : 140) : (keys === 7 ? 82 : 110);
    const laneW = Math.min(base * (G.settings.laneWidthScale || 1),
      (W * (admin ? 0.92 : 0.86)) / keys);
    return { W, H, keys, laneW, fieldW: laneW * keys,
      fieldX: (W - laneW * keys) / 2,
      receptorY: H * (admin ? 0.88 : 0.86) };
  }
  function currentLayout() {
    const cv = canvas();
    const W = cv.clientWidth || window.innerWidth;
    const H = cv.clientHeight || window.innerHeight;
    if (shortsEnabled() && logic.isPortraitViewport(W, H)) {
      return logic.portraitLayout(W, H, G.map.keys, G.settings.laneWidthScale);
    }
    return landscapeLayout(W, H, G.map.keys);
  }
  function onPointerDown(e) {
    if (!shortsEnabled()) return; // touch lanes: admin-only Shorts
    if (!G.running || G.paused || G.finished) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = canvas().getBoundingClientRect();
    const lane = logic.laneFromPoint(e.clientX - rect.left, currentLayout());
    if (lane === -1) return;
    e.preventDefault();
    try { canvas().setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    G.touchLanes.set(e.pointerId, lane);
    pressLane(lane, e.timeStamp, 'pointer:' + e.pointerId);
  }
  function onPointerUp(e) {
    const lane = G.touchLanes.get(e.pointerId);
    if (lane == null) return;
    G.touchLanes.delete(e.pointerId);
    releaseLane(lane, e.timeStamp, 'pointer:' + e.pointerId);
  }

  function onKeyUp(e) {
    if (!G.map) return;
    const lane = keybinds().indexOf(e.code);
    if (lane === -1) return;
    releaseLane(lane, e.timeStamp, 'key:' + e.code);
  }

  function update(pos) {
    // Advance past fully-resolved notes so per-frame cost tracks
    // the visible window, not song length (was O(all notes)/frame).
    while (G.updateStart < G.notes.length) {
      const n = G.notes[G.updateStart];
      const end = n.endTime != null ? n.endTime : n.time;
      const resolved = n.judged && n.holdState !== 'holding';
      if (resolved && end - pos < -260) G.updateStart++;
      else break;
    }
    for (let ni = G.updateStart; ni < G.notes.length; ni++) { const n = G.notes[ni];
      // Notes are time-sorted: nothing beyond the hit window can
      // miss or tick yet (holding notes started in the past).
      if (n.time - pos > logic.HIT_WINDOW_MS && n.holdState !== 'holding') break;
      if (!n.judged && pos - n.time > logic.HIT_WINDOW_MS) {
        n.judged = true;
        if (n.endTime != null) n.holdState = 'missed';
        applyJudgement(logic.JUDGEMENTS[logic.JUDGEMENTS.length - 1], null);
        if (G.finished) return;
      }
      if (n.holdState === 'holding') {
        const laneHeld = G.keysDown.has(n.lane);
        if (pos >= n.endTime) {
          n.holdState = laneHeld || pos - n.endTime < 150 ? 'complete' : 'broken';
          if (n.holdState === 'complete') {
            G.combo++; G.maxCombo = Math.max(G.maxCombo, G.combo);
            G.score += 500;
            G.health = logic.clamp(G.health + 1, 0, 100);
            window.BF.audio.hitSound({ kind: 'hold-release', combo: G.combo });
          }
        } else if (laneHeld) {
          const ticks = Math.floor((pos - n.time) / 120);
          if (ticks > n.holdTicks) {
            G.score += 30 * (ticks - n.holdTicks);
            n.holdTicks = ticks;
            // Score ticks only — no hitsound while holding (Clifton,
            // 2026-12-29): sliders sound on press and release only.
          }
        }
      }
    }
    const lastNoteEnd = G.lastNoteEnd || 0;
    if (!G.finished && pos > Math.max(G.durationMs || 0, lastNoteEnd) + 900) finish();
  }

  function finish() {
    if (G.finished) return;
    G.finished = true;
    G.running = false;
    loop.stop();
    stopAudio();
    const acc = logic.accuracy(G.counts);
    const result = {
      mapId: G.map.id, title: G.map.title, artist: G.map.artist,
      creator: G.map.creator, difficultyName: G.map.difficultyName,
      keys: G.map.keys, noteCount: G.map.notes.length,
      score: G.score, accuracy: Math.round(acc * 100) / 100,
      grade: logic.grade(acc, G.counts.Miss), maxCombo: G.maxCombo,
      counts: Object.assign({}, G.counts), errors: G.errors.slice(),
      rate: G.rate != null ? G.rate : G.settings.rate,
      mods: G.mods || { mirror: false, random: false, noFail: false },
      date: new Date().toISOString()
    };
    if (!G.testPlay) window.BF.recordScore(result);
    window.BF.showResults(result, G.returnTo === 'editor');
  }

  /* ---------------- rendering ---------------- */
  function frame() {
    if (!G.running) return;
    const pos = effectivePos(0);
    if (!G.paused && !G.finished) update(pos);
    draw(pos);
  }

  /* Background: two cached layers (binder placeholder + photo),
   * built once during loading (prewarm in start()), blitted per
   * frame. Photo layer is resolution-capped and blurred by
   * downscale/upscale — ctx.filter blur on a full-screen layer
   * cost ~380ms cold in the bench and rebuilt every frame during
   * the fade. Fade is now just globalAlpha between cached layers. */
  function layerScale(W, H, dpr) {
    return Math.min(dpr, 1.25, 1920 / Math.max(1, W), 1200 / Math.max(1, H));
  }
  function makeLayer(W, H, scale) {
    const layer = document.createElement('canvas');
    layer.width = Math.max(1, Math.round(W * scale));
    layer.height = Math.max(1, Math.round(H * scale));
    const c = layer.getContext('2d');
    c.setTransform(scale, 0, 0, scale, 0, 0);
    return { layer, c };
  }
  function backgroundLayers(W, H, dpr) {
    const hue = G.map.hue != null ? G.map.hue : 320;
    const dark = !!(G.settings && G.settings.binderDarkMode);
    const b = G.bgCache;
    if (b && b.W === W && b.H === H && b.dpr === dpr && b.hue === hue &&
        b.dim === G.settings.bgDim && b.blur === G.settings.bgBlur &&
        b.dark === dark && b.img === G.bgImage) return b;
    const scale = layerScale(W, H, dpr);
    const base = makeLayer(W, H, scale);
    placeholderFill(base.c, W, H, hue);
    let photo = null;
    if (G.bgImage) {
      const made = makeLayer(W, H, scale);
      const c = made.c;
      const cover = Math.max(W / G.bgImage.width, H / G.bgImage.height);
      const w = G.bgImage.width * cover, h = G.bgImage.height * cover;
      const dx = (W - w) / 2, dy = (H - h) * 0.35; // faces survive crop
      if (G.settings.bgBlur > 0) {
        // Blur by downscaling to ~1/(blur*2) then upscaling smooth.
        const f = Math.max(4, Math.min(24, G.settings.bgBlur * 2));
        const tiny = document.createElement('canvas');
        tiny.width = Math.max(2, Math.round(W / f));
        tiny.height = Math.max(2, Math.round(H / f));
        const tc = tiny.getContext('2d');
        tc.drawImage(G.bgImage, dx / f, dy / f, w / f, h / f);
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        c.drawImage(tiny, 0, 0, W, H);
      } else {
        c.drawImage(G.bgImage, dx, dy, w, h);
      }
      c.fillStyle = 'rgba(5,3,14,' + G.settings.bgDim + ')';
      c.fillRect(0, 0, W, H);
      photo = made.layer;
    }
    G.bgCache = { W, H, dpr, hue, dim: G.settings.bgDim,
      blur: G.settings.bgBlur, dark, img: G.bgImage,
      base: base.layer, photo };
    return G.bgCache;
  }
  function drawBackground(ctx, W, H, dpr) {
    const layers = backgroundLayers(W, H, dpr);
    if (!layers.photo) { ctx.drawImage(layers.base, 0, 0, W, H); return; }
    const fadeMs = (G.settings && G.settings.reduceMotion) ? 0 : 280;
    const fade = G.bgFadeStart
      ? Math.min(1, (performance.now() - G.bgFadeStart) / Math.max(1, fadeMs)) : 1;
    if (fade < 1) {
      ctx.drawImage(layers.base, 0, 0, W, H);
      ctx.globalAlpha = fade;
      ctx.drawImage(layers.photo, 0, 0, W, H);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(layers.photo, 0, 0, W, H);
    }
  }

  function fieldLayer(W, H, dpr, fieldX, fieldW, laneW, receptorY, skin, fieldTop) {
    const top = fieldTop || 0; // portrait field starts below the header safe zone
    const f = G.fieldCache;
    if (f && f.W === W && f.H === H && f.dpr === dpr && f.fieldX === fieldX &&
        f.fieldW === fieldW && f.laneW === laneW && f.receptorY === receptorY &&
        f.top === top && f.keys === G.map.keys && f.skin === skin) return f;
    // Layer is only the playfield rect (not full-screen): the
    // per-frame blit drops from W*H to fieldW*H pixels.
    const fieldBottom0 = receptorY + 52;
    const layerX = fieldX - 6, layerY = top ? top : -18;
    const layerW = fieldW + 12, layerH = fieldBottom0 - layerY;
    const layer = document.createElement('canvas');
    layer.width = Math.max(1, Math.round(layerW * dpr));
    layer.height = Math.max(1, Math.round(layerH * dpr));
    const c = layer.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, -layerX * dpr, -layerY * dpr);
    // v1.7 A2 field: one dark rounded lane field (cached layer, so
    // the rounding/clip costs nothing per frame). Custom skins with
    // a transparent playfield keep the old see-through lanes.
    const fieldBottom = receptorY + 52;
    const roundedField = skin.playfield.opacity > 0;
    if (roundedField) {
      c.save();
      roundRect(c, fieldX - 6, top ? top : -18, fieldW + 12, fieldBottom - (top ? top : -18), 20);
      c.clip();
      c.fillStyle = skinCore.hexToRgba(skin.playfield.color, skin.playfield.opacity);
      c.fillRect(fieldX - 6, top ? top : -18, fieldW + 12, fieldBottom - (top ? top : -18));
    }
    for (let lane = 0; lane < G.map.keys; lane++) {
      const x = fieldX + lane * laneW;
      if (skin.laneTint.alternate && lane % 2) {
        c.fillStyle = skinCore.hexToRgba(skin.laneTint.color, skin.laneTint.opacity);
        c.fillRect(x, top, laneW, fieldBottom - top);
      } else if (!skin.laneTint.alternate && skin.laneTint.opacity > 0) {
        c.fillStyle = skinCore.hexToRgba(skin.laneTint.color, skin.laneTint.opacity * 0.5);
        c.fillRect(x, top, laneW, fieldBottom - top);
      } else {
        c.fillStyle = lane % 2 ? 'rgba(255,255,255,0.045)' : 'rgba(255,255,255,0.015)';
        c.fillRect(x, top, laneW, fieldBottom - top);
      }
      if (skin.laneSeparators.show) {
        c.strokeStyle = skinCore.hexToRgba(skin.laneSeparators.color, skin.laneSeparators.opacity);
        c.strokeRect(x + 0.5, top ? top : -10, laneW - 1, fieldBottom - (top ? top : -10));
      }
    }
    if (roundedField) {
      c.restore();
      c.strokeStyle = 'rgba(255,255,255,0.10)';
      c.lineWidth = 1;
      roundRect(c, fieldX - 6, top ? top : -18, fieldW + 12, fieldBottom - (top ? top : -18), 20);
      c.stroke();
    }
    if (skin.judgementLine.show) {
      c.save();
      c.strokeStyle = skinCore.hexToRgba(skin.judgementLine.color, skin.judgementLine.opacity);
      c.lineWidth = 2;
      if (skin.judgementLine.style === 'dashed') c.setLineDash([10, 8]);
      if (skin.judgementLine.style === 'glow') {
        c.shadowColor = skin.judgementLine.color; c.shadowBlur = 12;
      }
      // Judgement line stays clipped inside the playfield.
      c.beginPath(); c.moveTo(fieldX, receptorY);
      c.lineTo(fieldX + fieldW, receptorY); c.stroke();
      c.restore();
    }
    G.fieldCache = { W, H, dpr, fieldX, fieldW, laneW, receptorY, top,
      keys: G.map.keys, skin, canvas: layer, x: layerX, y: layerY,
      w: layerW, h: layerH };
    return G.fieldCache;
  }

  function draw(pos) {
    const cv = canvas();
    // Cached viewport (clientWidth forces layout); re-read on
    // resize and every 60 frames as a safety net.
    if (!G.view || (++G.viewFrame % 60 === 0)) {
      G.view = { W: cv.clientWidth, H: cv.clientHeight,
        dpr: Math.min(window.devicePixelRatio || 1, 1.5) };
    }
    const { W, H, dpr } = G.view;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (effectsLevel() === 'high' && performance.now() < G.shakeUntil) {
      ctx.translate((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6);
    }
    // FPS counter bookkeeping.
    G.fpsFrames++;
    if (!G.fpsWindowStart) G.fpsWindowStart = performance.now();
    if (performance.now() - G.fpsWindowStart >= 500) {
      G.fpsValue = Math.round(G.fpsFrames * 1000 / (performance.now() - G.fpsWindowStart));
      G.fpsFrames = 0; G.fpsWindowStart = performance.now();
    }

    // Background: per-map image or neon stage gradient, dimmed by
    // setting. Rendered once into an offscreen layer (photo scale +
    // blur + dim, or gradient + lightstick dots) and blitted per
    // frame — at 240-360 FPS the full redraw was the bottleneck.
    drawBackground(ctx, W, H, dpr);

    const keys = G.map.keys;
    /* Portrait/Shorts: designed geometry (thumb lanes, receptors
     * above the caption safe zone, field clear of the action rail).
     * Landscape values are exactly as before. */
    const portrait = shortsEnabled() && logic.isPortraitViewport(W, H);
    const pl = portrait
      ? logic.portraitLayout(W, H, keys, G.settings.laneWidthScale) : null;
    const land = pl ? null : landscapeLayout(W, H, keys);
    const laneW = pl ? pl.laneW : land.laneW;
    const fieldW = laneW * keys;
    const fieldX = pl ? pl.fieldX : land.fieldX;
    const receptorY = pl ? pl.receptorY : land.receptorY;
    const fieldTop = pl ? pl.fieldTop : 0;
    const fallPx = receptorY - fieldTop; // notes spawn at the field top
    const hudTop = pl ? pl.hudTop : 0;
    const judgeY = pl ? pl.judgementY : H * G.settings.judgementY;
    const ui = pl ? Math.max(1.35, W / 720) : 1; // portrait type scale
    const approachMs = 1900 / G.settings.scrollSpeed;
    const posDist = logic.svDistanceAt(G.svTrack, pos);
    const skin = activeSkin();
    const lightBinder = logic.adminRedesignEnabled(config.ADMIN_BUILD) &&
      !(G.settings && G.settings.binderDarkMode);
    if (!G.colorCache || G.colorCache.skin !== skin || G.colorCache.keys !== keys) {
      G.colorCache = { skin, keys,
        lane: Array.from({ length: keys }, (_, l) => skinCore.laneColor(skin, keys, l)),
        receptor: Array.from({ length: keys }, (_, l) => skinCore.receptorColor(skin, keys, l)),
        labels: keybinds().map(keyLabel) };
    }
    const laneColors = G.colorCache.lane;
    const receptorColors = G.colorCache.receptor;
    const fxLevel = effectsLevel();
    const countIn = logic.countInDisplay(G.countInClicks, pos);

    // Section / lyric / prompt markers: pointer walks (pos is
    // monotonic within a play), not full-array scans per frame.
    if (!G.markerIdx) G.markerIdx = { sec: 0, lyr: 0, prm: 0 };
    const mi = G.markerIdx;
    ctx.textAlign = 'center';
    const sections = G.map.sections || [];
    while (mi.sec < sections.length && pos - sections[mi.sec].time >= 1600) mi.sec++;
    for (let i = mi.sec; i < sections.length && sections[i].time - pos < 1600; i++) {
      const sec = sections[i];
      ctx.globalAlpha = 1 - Math.abs(pos - sec.time) / 1600;
      ctx.fillStyle = '#ffd166'; ctx.font = '700 ' + Math.round(15 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillText('✦ ' + sec.label.toUpperCase() + ' ✦', W / 2, pl ? hudTop + 96 : H * 0.10);
      ctx.globalAlpha = 1;
    }
    const lyrics = G.map.lyrics || [];
    while (mi.lyr < lyrics.length && pos >= lyrics[mi.lyr].time + 2600) mi.lyr++;
    for (let i = mi.lyr; i < lyrics.length && lyrics[i].time <= pos; i++) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.font = '600 ' + Math.round(20 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillText(lyrics[i].text, W / 2, pl ? hudTop + 150 : H * 0.16);
    }
    const prompts = G.map.prompts || [];
    while (mi.prm < prompts.length && pos >= prompts[mi.prm].time + 4200) mi.prm++;
    for (let i = mi.prm; i < prompts.length && prompts[i].time <= pos; i++) {
      const pr = prompts[i];
      if (!G.hudCache.promptText || G.hudCache.promptIdx !== i) {
        const binds4 = G.settings.keybinds4.map(keyLabel).join(' ');
        const binds7 = G.settings.keybinds7.map(keyLabel).join(' ');
        G.hudCache.promptText = pr.text.replace('{keys4}', binds4).replace('{keys7}', binds7);
        G.hudCache.promptIdx = i;
      }
      const text = G.hudCache.promptText;
      ctx.font = '700 21px "Segoe UI", sans-serif';
      const w = Math.min(W - 80, ctx.measureText(text).width + 44);
      ctx.fillStyle = 'rgba(10,6,30,0.78)';
      roundRect(ctx, (W - w) / 2, H * 0.13, w, 46, 14); ctx.fill();
      ctx.strokeStyle = 'rgba(255,209,102,0.65)'; ctx.lineWidth = 1.5;
      roundRect(ctx, (W - w) / 2, H * 0.13, w, 46, 14); ctx.stroke();
      ctx.fillStyle = '#ffe9a8'; ctx.textAlign = 'center';
      ctx.fillText(text, W / 2, H * 0.13 + 30);
    }

    // Playfield background + lanes (skin-customizable), cached as a
    // static layer; only the key-down flash is dynamic.
    const fl = fieldLayer(W, H, dpr, fieldX, fieldW, laneW, receptorY, skin, fieldTop);
    ctx.drawImage(fl.canvas, fl.x, fl.y, fl.w, fl.h);
    if (effectsLevel() !== 'off') {
      for (let lane = 0; lane < keys; lane++) {
        if (G.keysDown.has(lane)) {
          ctx.fillStyle = skinCore.hexToRgba(laneColors[lane], 0.2);
          ctx.fillRect(fieldX + lane * laneW, fieldTop, laneW, receptorY + 40 - fieldTop);
        }
      }
    }
    // Beat lines scrolling with the chart (piecewise tempo map:
    // spacing changes at BPM-change points).
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.beginPath();
    logic.gridLinesInRange(G.map.timingPoints || G.map, pos - 300,
      pos + approachMs / Math.max(0.25, logic.svMultiplierAt(G.svTrack, pos)) + 4000, 1,
      line => {
        const y = receptorY -
          ((logic.svDistanceAt(G.svTrack, line.time) - posDist) / approachMs) * fallPx;
        if (y < fieldTop || y > receptorY) return;
        ctx.moveTo(fieldX, y); ctx.lineTo(fieldX + fieldW, y);
      });
    ctx.stroke();

    // Notes.
    const noteH = (pl ? 30 : logic.adminRedesignEnabled(config.ADMIN_BUILD) ? 32 : 20) * (G.settings.noteSize || 1);
    while (G.noteDrawStart < G.notes.length &&
        ((G.notes[G.noteDrawStart].endTime != null
          ? G.notes[G.noteDrawStart].endTime : G.notes[G.noteDrawStart].time) - pos) < -260) {
      G.noteDrawStart++;
    }
    for (let ni = G.noteDrawStart; ni < G.notes.length; ni++) {
      const n = G.notes[ni];
      const headDt = n.time - pos;
      const tailDt = (n.endTime != null ? n.endTime : n.time) - pos;
      // Visual distance is monotonic (multiplier > 0), so the
      // first note beyond approach distance ends the scan even
      // when an SV slowdown compresses far-future notes into view.
      if (n.svDist - posDist > approachMs) break;
      if (tailDt < -260) continue;
      if (n.endTime == null && headDt < -170) continue; // don't draw taps far below receptors
      if (n.judged && n.endTime == null) continue;
      if (n.holdState === 'complete' || n.holdState === 'missed' || n.holdState === 'skipped') continue;
      const x = fieldX + n.lane * laneW + 4;
      const w = laneW - 8;
      const headY = receptorY - ((n.svDist - posDist) / approachMs) * fallPx;
      const broken = n.holdState === 'broken';
      const color = broken ? '#666666' : laneColors[n.lane];
      if (n.endTime != null) {
        const tailY = receptorY - ((n.svTailDist - posDist) / approachMs) * fallPx;
        const top = Math.min(tailY, receptorY);
        skinRender.drawHoldBody(ctx, skin, {
          x, w, topY: top, bottomY: Math.max(top + 6, Math.min(headY, receptorY)),
          color, lane: n.lane, holding: n.holdState === 'holding', broken, noteSize: G.settings.noteSize || 1
        });
        skinRender.drawNote(ctx, skin, {
          x, y: tailY, w, h: noteH, color, lane: n.lane, slot: 'holdTail'
        });
      }
      if (!n.judged || n.holdState === 'holding') {
        const y = n.holdState === 'holding' ? receptorY : headY;
        skinRender.drawNote(ctx, skin, {
          x, y, w, h: noteH, color, lane: n.lane,
          slot: n.endTime != null ? 'holdHead' : 'tap',
          glow: fxLevel === 'high'
        });
      }
    }

    // Lane cover (hidden+): hide the top of the highway.
    if (G.settings.laneCover > 0) {
      const coverH = fallPx * G.settings.laneCover;
      if (!G.coverGradCache || G.coverGradCache.h !== coverH ||
          G.coverGradCache.top !== fieldTop) {
        const cg = ctx.createLinearGradient(0, fieldTop, 0, fieldTop + coverH);
        cg.addColorStop(0, 'rgba(8,5,20,0.98)');
        cg.addColorStop(0.85, 'rgba(8,5,20,0.96)');
        cg.addColorStop(1, 'rgba(8,5,20,0)');
        G.coverGradCache = { h: coverH, top: fieldTop, grad: cg };
      }
      const cg = G.coverGradCache.grad;
      ctx.fillStyle = cg;
      ctx.fillRect(fieldX - 6, fieldTop, fieldW + 12, coverH);
    }
    // Hit particles (burst effect).
    if (effectsLevel() !== 'off' && G.particles.length) {
      const now = performance.now();
      { let w = 0; for (let r = 0; r < G.particles.length; r++) if (now - G.particles[r].born < 450) G.particles[w++] = G.particles[r]; G.particles.length = w; }
      for (const pt of G.particles) {
        const age = (now - pt.born) / 1000;
        const px = fieldX + pt.lane * laneW + laneW / 2 + pt.vx * age;
        const py = receptorY + pt.vy * age + 320 * age * age;
        ctx.globalAlpha = Math.max(0, 1 - age / 0.45);
        ctx.fillStyle = pt.color;
        ctx.beginPath(); ctx.arc(px, py, 3.2, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Ring / flash hit effects.
    if (effectsLevel() !== 'off' && G.hitFx.length) {
      const now = performance.now();
      { let w = 0; for (let r = 0; r < G.hitFx.length; r++) if (now - G.hitFx[r].born < 320) G.hitFx[w++] = G.hitFx[r]; G.hitFx.length = w; }
      for (const fx of G.hitFx) {
        const age = (now - fx.born) / 320;
        const cx = fieldX + fx.lane * laneW + laneW / 2;
        if (fx.kind === 'ring') {
          ctx.strokeStyle = skinCore.hexToRgba(fx.color, 0.8 * (1 - age));
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(cx, receptorY, laneW * 0.32 + age * laneW * 0.3,
            10 + age * 16, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else { // flash
          ctx.fillStyle = skinCore.hexToRgba(fx.color, 0.35 * (1 - age));
          ctx.fillRect(fieldX + fx.lane * laneW, receptorY - 70, laneW, 110);
        }
      }
      ctx.lineWidth = 1;
    }

    // Receptors + key labels.
    const binds = keybinds();
    for (let lane = 0; lane < keys; lane++) {
      const x = fieldX + lane * laneW + 4;
      const w = laneW - 8;
      skinRender.drawReceptor(ctx, skin, {
        x, y: receptorY, w, h: noteH, color: receptorColors[lane], lane,
        down: G.keysDown.has(lane),
        pulse: countIn && effectsLevel() !== 'off' ? countIn.pulse : 0
      });
      ctx.fillStyle = lightBinder ? 'rgba(91,43,82,0.8)' : 'rgba(255,255,255,0.75)';
      ctx.font = '700 ' + Math.round(13 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillText(G.colorCache.labels[lane], x + w / 2, receptorY + (pl ? 56 : 38));
    }
    ctx.lineWidth = 1;

    // HUD: score, accuracy, combo, judgement, health, progress.
    // (Regular pre-v1.5 look — modernization is lobby/settings only.)
    const acc = G.accCache;
    const hudInk = lightBinder ? '#5b2b52' : '#fff';
    const hudSoft = lightBinder ? 'rgba(91,43,82,0.85)' : 'rgba(255,255,255,0.85)';
    const hudFaint = lightBinder ? 'rgba(91,43,82,0.6)' : 'rgba(255,255,255,0.55)';
    ctx.textAlign = 'right';
    ctx.fillStyle = hudInk; ctx.font = '800 ' + Math.round(30 * ui) + 'px "Segoe UI", sans-serif';
    if (G.hudCache.score !== G.score) {
      G.hudCache.score = G.score;
      G.hudCache.scoreText = String(G.score).padStart(7, '0');
    }
    ctx.fillText(G.hudCache.scoreText, pl ? fieldX + fieldW : W - 28, hudTop + Math.round(46 * ui));
    ctx.font = '600 ' + Math.round(17 * ui) + 'px "Segoe UI", sans-serif'; ctx.fillStyle = lightBinder ? '#e5488c' : '#ffd166';
    if (G.hudCache.acc !== acc) {
      G.hudCache.acc = acc;
      G.hudCache.accText = acc.toFixed(2) + '%';
    }
    ctx.fillText(G.hudCache.accText, pl ? fieldX + fieldW : W - 28, hudTop + Math.round(74 * ui));
    ctx.textAlign = 'left';
    ctx.fillStyle = hudSoft; ctx.font = '600 ' + Math.round(15 * ui) + 'px "Segoe UI", sans-serif';
    ctx.fillText(G.map.title + ' — ' + G.map.artist, pl ? fieldX : 28, hudTop + Math.round(40 * ui),
      pl ? W * 0.52 : undefined);
    ctx.fillStyle = hudFaint; ctx.font = Math.round(13 * ui) + 'px "Segoe UI", sans-serif';
    if (!G.hudCache.subText) {
      G.hudCache.subText = G.map.difficultyName + ' · ' + keys + 'K · ' +
        G.settings.rate.toFixed(2) + 'x';
    }
    ctx.fillText(G.hudCache.subText, pl ? fieldX : 28, hudTop + Math.round(62 * ui));
    if (pos < 0) {
      // Ready state: title, countdown, and the first notes already
      // falling into view so the start is never a surprise.
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '800 30px "Segoe UI", sans-serif';
      ctx.fillText(G.map.title, W / 2, pl ? H * 0.26 : H * 0.30);
      ctx.font = '600 16px "Segoe UI", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillText(G.map.artist + ' · ' + G.map.difficultyName, W / 2, (pl ? H * 0.26 : H * 0.30) + 26 * ui);
      // Count-in number synced to the metronome clicks (pulse on
      // each beat); falls back to seconds when count-in is off.
      const bigCount = countIn ? countIn.count
        : Math.max(1, Math.ceil(-pos / 1000));
      const pulseScale = countIn && effectsLevel() !== 'off'
        ? 1 + countIn.pulse * 0.18 : 1;
      ctx.fillStyle = '#fff';
      ctx.font = '900 ' + Math.round(84 * ui * pulseScale) + 'px "Segoe UI", sans-serif';
      ctx.fillText(String(bigCount), W / 2, pl ? H * 0.40 : H * 0.45);
      if (countIn) {
        // Beat dots: filled as clicks land.
        const total = countIn.total;
        for (let i = 0; i < total; i++) {
          const dx = W / 2 + (i - (total - 1) / 2) * 26 * ui;
          const landed = i < total - countIn.count + (countIn.pulse > 0 ? 1 : 0);
          ctx.fillStyle = landed ? '#ffd166' : 'rgba(255,255,255,0.3)';
          ctx.beginPath(); ctx.arc(dx, (pl ? H * 0.40 : H * 0.45) + 26 * ui, 6 * ui, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.font = '700 18px "Segoe UI", sans-serif'; ctx.fillStyle = '#ffd166';
      const firstIn = G.notes.length ? Math.max(0, G.notes[0].time - pos) : 0;
      ctx.fillText('READY — first note in ' + (firstIn / 1000).toFixed(1) + 's',
        W / 2, (pl ? H * 0.40 : H * 0.45) + (countIn ? 64 : 44) * ui);
    } else if (G.combo >= 2 && G.settings.showCombo) {
      ctx.textAlign = 'center';
      ctx.fillStyle = skin.comboColor; ctx.font = '900 ' + Math.round(52 * ui * (G.settings.comboSize || 1)) + 'px "Segoe UI", sans-serif';
      ctx.fillText(G.combo + '', W / 2, judgeY - 54 * ui);
      ctx.font = '700 ' + Math.round(14 * ui) + 'px "Segoe UI", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText('COMBO', W / 2, judgeY - 32 * ui);
    }
    if (G.lastJudgement && performance.now() - G.lastJudgement.at < 650) {
      const age = performance.now() - G.lastJudgement.at;
      ctx.save();
      ctx.globalAlpha = 1 - age / 650;
      ctx.textAlign = 'center';
      ctx.fillStyle = G.lastJudgement.color;
      const pop = effectsLevel() === 'off' ? 0 : Math.max(0, 8 - age / 30);
      ctx.font = '900 ' + Math.round((34 + pop) * ui * (G.settings.judgementSize || 1)) + 'px "Segoe UI", sans-serif';
      ctx.fillText(G.lastJudgement.name.toUpperCase(), W / 2, judgeY + 26 * ui);
      if (G.settings.showEarlyLate && G.lastErrorMs != null && Math.abs(G.lastErrorMs) > 25) {
        ctx.font = '600 ' + Math.round(14 * ui) + 'px "Segoe UI", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillText((G.lastErrorMs < 0 ? 'EARLY ' : 'LATE ') + Math.abs(G.lastErrorMs) + 'ms',
          W / 2, judgeY + 50 * ui);
      }
      ctx.restore();
    }

    // Health bar (left) + progress (top).
    const barY = pl ? fieldTop + Math.round(H * 0.06) : H * 0.22;
    const barH = pl ? receptorY - barY - Math.round(H * 0.03) : H * 0.55;
    const barX = pl ? Math.max(24, fieldX - 44) : 26, barW = pl ? 16 : 12;
    ctx.fillStyle = lightBinder ? 'rgba(150,90,140,0.22)' : 'rgba(255,255,255,0.14)';
    roundRect(ctx, barX, barY, barW, barH, 6); ctx.fill();
    const hpH = barH * (G.health / 100);
    const binder = logic.adminRedesignEnabled(config.ADMIN_BUILD);
    if (!G.hpGradCache || G.hpGradCache.y !== barY || G.hpGradCache.h !== barH ||
        G.hpGradCache.binder !== binder) {
      const g = ctx.createLinearGradient(0, barY + barH, 0, barY);
      if (binder) { g.addColorStop(0, '#e5488c'); g.addColorStop(1, '#b79ced'); }
      else { g.addColorStop(0, '#ff4fa3'); g.addColorStop(1, '#2ee6a8'); }
      G.hpGradCache = { y: barY, h: barH, binder, grad: g };
    }
    const hpGrad = G.hpGradCache.grad;
    ctx.fillStyle = G.settings.noFail
      ? (binder ? '#ff8fb8' : '#38b6ff') : hpGrad;
    roundRect(ctx, barX, barY + barH - hpH, barW, hpH, 6); ctx.fill();
    const progress = logic.clamp(pos / Math.max(1, G.durationMs || 1), 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(0, 0, W, 5);
    ctx.fillStyle = '#ff4fa3'; ctx.fillRect(0, 0, W * progress, 5);

    // Hit-error tick bar.
    if (G.settings.showHitError) {
    const errY = pl ? pl.hitErrorY : H - 26, errW = pl ? 380 : 260, errX = fieldX + (fieldW - errW) / 2;
    ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(errX, errY, errW, 4);
    ctx.fillStyle = '#ffd166'; ctx.fillRect(fieldX + fieldW / 2 - 1, errY - 4, 2, 12);
    for (let ei = Math.max(0, G.errors.length - 24); ei < G.errors.length; ei++) { const err = G.errors[ei];
      const x = fieldX + fieldW / 2 + logic.clamp(err, -200, 200) / 200 * (errW / 2);
      ctx.fillStyle = Math.abs(err) <= 50 ? '#2ee6a8' : Math.abs(err) <= 100 ? '#ffd166' : '#ff3860';
      ctx.fillRect(x - 1, errY - 3, 2, 10);
    }
    }
    if (pl) {
      /* Binder band fills the caption zone (no empty void under
       * the field): gradient card + brand + song + plank edge.
       * Platform UI overlays part of it; the rest reads as the
       * toploader shelf continuing under the stage. */
      const bandY = H - pl.safe.bottom + 16 * ui;
      const bandH = pl.safe.bottom - 34 * ui;
      const bandGrad = ctx.createLinearGradient(0, bandY, 0, bandY + bandH);
      if (lightBinder) {
        bandGrad.addColorStop(0, 'rgba(255,240,246,0.96)');
        bandGrad.addColorStop(1, 'rgba(243,225,250,0.96)');
      } else {
        bandGrad.addColorStop(0, 'rgba(52,30,76,0.96)');
        bandGrad.addColorStop(1, 'rgba(38,32,80,0.96)');
      }
      ctx.fillStyle = bandGrad;
      roundRect(ctx, 24 * ui, bandY, W - 48 * ui, bandH, 26 * ui); ctx.fill();
      ctx.strokeStyle = lightBinder
        ? 'rgba(216,150,200,0.65)' : 'rgba(255,143,184,0.5)';
      ctx.lineWidth = 2; ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillStyle = lightBinder ? 'rgba(160,74,125,0.85)' : 'rgba(255,183,213,0.9)';
      ctx.font = '800 ' + Math.round(30 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillText('♡ BIAS BEAT ♡', W / 2, bandY + 52 * ui);
      ctx.font = '700 ' + Math.round(21 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillStyle = lightBinder ? 'rgba(91,43,82,0.8)' : 'rgba(255,214,232,0.85)';
      ctx.fillText(G.map.title + ' — ' + G.map.artist, W / 2, bandY + 92 * ui);
      ctx.font = '600 ' + Math.round(19 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillStyle = lightBinder ? 'rgba(160,74,125,0.65)' : 'rgba(255,183,213,0.7)';
      ctx.fillText('✦ ♡ ✧  Toploader Shelf  ✧ ♡ ✦', W / 2, bandY + 132 * ui);
      ctx.font = '700 ' + Math.round(34 * ui) + 'px "Segoe UI", sans-serif';
      ctx.fillText('🎀  ♡  ♪  ♡  🐰', W / 2, bandY + 176 * ui);
      const plankGrad = ctx.createLinearGradient(0, H - 20 * ui, 0, H);
      plankGrad.addColorStop(0, '#e8b98a'); plankGrad.addColorStop(1, '#a96f45');
      ctx.fillStyle = plankGrad;
      ctx.fillRect(0, H - 20 * ui, W, 20 * ui);
    }
    if (G.settings.showFps) {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = '600 13px Consolas, monospace';
      ctx.fillText(G.fpsValue + ' FPS', W - 28, pl ? hudTop + 104 * ui : H - 18);
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function keyLabel(code) {
    if (!code) return '?';
    if (code === 'Space') return 'SPACE';
    return code.replace(/^Key/, '').replace(/^Digit/, '');
  }

  window.addEventListener('resize', () => { G.view = null; });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  const gameCanvasEl = canvas();
  if (gameCanvasEl) {
    gameCanvasEl.addEventListener('pointerdown', onPointerDown);
    gameCanvasEl.addEventListener('pointerup', onPointerUp);
    gameCanvasEl.addEventListener('pointercancel', onPointerUp);
  }

  window.BF = window.BF || {};
  window.BF.game = {
    start, quit, restart, pause, resume,
    isRunning: () => G.running,
    isPaused: () => G.paused,
    leadInMs: () => G.leadInMs || 0,
    startAtMs: () => G.startAtMs || 0,
    countIn: () => G.countInClicks.map(c => Object.assign({}, c)),
    positionMs: () => effectivePos(0),
    frameStats: () => {
      const n = G.drawCount;
      const dt = Array.from(G.drawTimes.subarray(0, n)).sort((a, b) => a - b);
      const pct = q => n ? Math.round(dt[Math.min(n - 1, Math.floor(q * n))] * 100) / 100 : 0;
      return Object.assign(loop.stats(), {
        drawMsAvg: Math.round((G.drawMsAvg || 0) * 100) / 100,
        drawP50Ms: pct(0.5), drawP95Ms: pct(0.95), drawP99Ms: pct(0.99),
        drawMaxMs: n ? Math.round(dt[n - 1] * 100) / 100 : 0 });
    },
    fpsValue: () => G.fpsValue,
    bgState: () => ({ hasImage: !!G.bgImage, gen: G.loadGen }),
    keyLabel, SKIN_COLORS, pressLane, releaseLane,
    layout: () => (G.map ? currentLayout() : null),
    drawOnce: pos => draw(pos), // perf bench / UI test hook
    keysDown: () => [...G.keysDown]
  };
  // Silence unused warning for config (kept for future branding hooks).
  void config;
})();
