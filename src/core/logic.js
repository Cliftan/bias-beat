/* Core rhythm-game logic: judgements, scoring, chart validation,
 * difficulty estimation, deterministic auto-charting, mods, snapping.
 * Pure functions only — unit tested in test/logic.test.js. */
(function (root, factory) {
  const skin = (typeof module !== 'undefined' && module.exports)
    ? require('./skin.js') : root.BF.skin;
  const hitsound = (typeof module !== 'undefined' && module.exports)
    ? require('./hitsound.js') : root.BF.hitsound;
  const api = factory(skin, hitsound);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.logic = api;
})(typeof window !== 'undefined' ? window : globalThis, function (skin, hitsound) {
  'use strict';

  const JUDGEMENTS = [
    { name: 'Marvelous', windowMs: 25, weight: 1.0, health: 2.0, color: '#7df9ff' },
    { name: 'Perfect', windowMs: 50, weight: 0.95, health: 1.6, color: '#ffd166' },
    { name: 'Great', windowMs: 100, weight: 0.65, health: 1.0, color: '#2ee6a8' },
    { name: 'Good', windowMs: 150, weight: 0.35, health: 0.4, color: '#38b6ff' },
    { name: 'Bad', windowMs: 200, weight: 0.15, health: -2.0, color: '#ff9f43' },
    { name: 'Miss', windowMs: Infinity, weight: 0, health: -6.0, color: '#ff3860' }
  ];
  const HIT_WINDOW_MS = 200;

  function judge(errorMs) {
    const a = Math.abs(errorMs);
    for (const j of JUDGEMENTS) if (a <= j.windowMs) return j;
    return JUDGEMENTS[JUDGEMENTS.length - 1];
  }

  function accuracy(counts) {
    let total = 0, weighted = 0;
    for (const j of JUDGEMENTS) {
      const c = counts[j.name] || 0;
      total += c; weighted += c * j.weight;
    }
    return total === 0 ? 100 : (weighted / total) * 100;
  }

  function grade(acc, misses) {
    if (acc >= 98.5 && misses === 0) return 'SS';
    if (acc >= 95) return 'S';
    if (acc >= 90) return 'A';
    if (acc >= 80) return 'B';
    if (acc >= 70) return 'C';
    return 'D';
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  // Deterministic RNG so built-in charts are identical on every machine.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sortNotes(notes) {
    return notes.slice().sort((a, b) => a.time - b.time || a.lane - b.lane);
  }

  /* Validate a chart is humanly playable: lanes in range, times sane,
   * no same-lane overlaps (a note inside a hold, or two notes at the
   * same time in one lane). Returns an array of human-readable errors. */
  function validateChart(map) {
    const errors = [];
    if (!map || typeof map !== 'object') return ['Map is not an object'];
    if (map.keys !== 4 && map.keys !== 7) errors.push('Key count must be 4 or 7');
    if (!Array.isArray(map.notes)) { errors.push('Notes must be an array'); return errors; }
    if (!(map.bpm > 20 && map.bpm < 400)) errors.push('BPM out of range (20-400)');
    const byLane = new Map();
    for (const n of map.notes) {
      if (!Number.isFinite(n.time) || n.time < 0) errors.push('Note with invalid time: ' + JSON.stringify(n));
      if (!Number.isInteger(n.lane) || n.lane < 0 || n.lane >= map.keys) {
        errors.push('Note lane out of range: ' + JSON.stringify(n));
      }
      if (n.endTime != null && !(n.endTime > n.time)) errors.push('Hold end must be after start: ' + JSON.stringify(n));
      if (!byLane.has(n.lane)) byLane.set(n.lane, []);
      byLane.get(n.lane).push(n);
    }
    for (const [lane, notes] of byLane) {
      const sorted = sortNotes(notes);
      for (let i = 1; i < sorted.length; i++) {
        const prevEnd = sorted[i - 1].endTime != null ? sorted[i - 1].endTime : sorted[i - 1].time;
        if (sorted[i].time <= prevEnd && sorted[i - 1].endTime != null) {
          errors.push('Same-lane overlap in lane ' + lane + ' at ' + sorted[i].time + 'ms');
        } else if (sorted[i].time === sorted[i - 1].time) {
          errors.push('Duplicate note in lane ' + lane + ' at ' + sorted[i].time + 'ms');
        }
      }
    }
    return errors;
  }

  /* Difficulty estimate — STANDARDIZED formula, identical in the game
   * (here) and the beatmap library (parsing.py _rating). Keep in sync;
   * fixture tests on both sides assert the same outputs.
   *   rating = 0.90*avgNPS + 0.20*peak10sNPS + 1.00*chordRatio
   *          + 0.30*holdRatio + 0.60*fastRatio + 1.50*jackRatio
   * Span is first-to-last note (not song duration) on both sides.
   * Peak density + fast-stream share keep sparse vocal-flow charts
   * (few chords/holds, complex singles) from rating below their tier,
   * which the old avg-NPS-only formula did. Calibrated 2026-12-24
   * across Clifton's 24 sets: Debut ~3.0-3.9, Spotlight ~5.0-5.9,
   * Comeback ~6.8-8.0, Encore 7K ~8.0. */
  function difficulty(map) {
    const notes = [...(map.notes || [])].sort((a, b) => a.time - b.time);
    if (!notes.length) return { rating: 0, nps: 0 };
    const spanMs = Math.max(1000, notes[notes.length - 1].time - notes[0].time);
    const nps = notes.length / (spanMs / 1000);
    let peak = 0, j = 0;
    for (let i = 0; i < notes.length; i++) {
      while (notes[i].time - notes[j].time >= 10000) j++;
      if (i - j + 1 > peak) peak = i - j + 1;
    }
    const peakNps = peak / 10;
    const times = new Map();
    let holds = 0, jacks = 0;
    const lastInLane = {};
    for (const n of notes) {
      times.set(n.time, (times.get(n.time) || 0) + 1);
      if (n.endTime != null) holds++;
      if (lastInLane[n.lane] != null && n.time - lastInLane[n.lane] < 200) jacks++;
      lastInLane[n.lane] = n.time;
    }
    let chordNotes = 0;
    for (const c of times.values()) if (c > 1) chordNotes += c - 1;
    const hitTimes = [...times.keys()].sort((a, b) => a - b);
    let fast = 0;
    for (let i = 1; i < hitTimes.length; i++) if (hitTimes[i] - hitTimes[i - 1] <= 160) fast++;
    const chordRatio = chordNotes / notes.length;
    const holdRatio = holds / notes.length;
    const fastRatio = fast / Math.max(1, hitTimes.length - 1);
    const jackRatio = jacks / notes.length;
    const rating = clamp(
      nps * 0.90 + peakNps * 0.20 + chordRatio * 1.00 +
      holdRatio * 0.30 + fastRatio * 0.60 + jackRatio * 1.50, 0, 12);
    return { rating: Math.round(rating * 100) / 100, nps: Math.round(nps * 100) / 100, chordRatio, holdRatio };
  }

  function snapTime(timeMs, bpm, offsetMs, divisor) {
    const beatMs = 60000 / bpm;
    const step = beatMs / divisor;
    return Math.round((timeMs - offsetMs) / step) * step + offsetMs;
  }

  /* Deterministic auto-chart on the beat grid. density 0..1 controls
   * subdivision + placement probability + chord/hold rates. Guarantees
   * no same-lane overlaps and a minimum same-lane gap. */
  function autoChart(opts) {
    const { bpm, offsetMs = 0, durationMs, keys = 4, density = 0.5, seed = 1, profile = 'standard' } = opts;
    // Style profiles shape density across the song: verses sparser,
    // choruses/drops/dance-breaks denser, ballads hold-heavy.
    const PROFILES = {
      standard: { verse: 0.8, chorus: 1.15, bridge: 0.7, finale: 1.2, hold: 1, chord: 1 },
      drop: { verse: 0.65, chorus: 1.35, bridge: 0.55, finale: 1.45, hold: 0.6, chord: 1.5 },
      bubblegum: { verse: 0.85, chorus: 1.1, bridge: 0.75, finale: 1.15, hold: 0.8, chord: 0.7 },
      funk: { verse: 0.95, chorus: 1.15, bridge: 0.9, finale: 1.2, hold: 0.7, chord: 1.2 },
      ballad: { verse: 0.7, chorus: 1.0, bridge: 0.6, finale: 1.05, hold: 2.2, chord: 0.8 }
    };
    const prof = PROFILES[profile] || PROFILES.standard;
    const rng = mulberry32(seed);
    const beatMs = 60000 / bpm;
    const subdiv = density < 0.3 ? 1 : density < 0.55 ? 2 : 4; // notes per beat grid
    const stepMs = beatMs / subdiv;
    const minSameLaneGap = Math.max(150, stepMs * 1.5);
    const notes = [];
    const laneBusyUntil = new Array(keys).fill(-Infinity);
    const laneLastTime = new Array(keys).fill(-Infinity);
    let lastLane = Math.floor(keys / 2);
    const startMs = offsetMs + beatMs * 4; // 1 bar intro
    const endMs = durationMs - beatMs * 2;
    for (let t = startMs; t <= endMs; t += stepMs) {
      const time = Math.round(t);
      const progress = (t - startMs) / Math.max(1, endMs - startMs);
      // Song structure: softer intro/verse, big chorus in the middle & end.
      const section = progress < 0.15 ? 0.55 : progress < 0.4 ? prof.verse : progress < 0.65 ? prof.chorus : progress < 0.8 ? prof.bridge : prof.finale;
      const beatPos = ((t - offsetMs) / beatMs) % 1;
      const onBeat = Math.abs(beatPos) < 0.01 || Math.abs(beatPos - 1) < 0.01;
      const onHalf = Math.abs(beatPos - 0.5) < 0.01;
      let p = density * section;
      if (onBeat) p = Math.min(1, p * 1.5 + 0.25);
      else if (onHalf) p *= 0.9;
      else p *= 0.55; // 16ths only when density is high
      if (rng() > p) continue;
      // Lane: random walk, avoid impossible same-lane repeats.
      let lane = clamp(lastLane + Math.floor(rng() * 5) - 2, 0, keys - 1);
      for (let tries = 0; tries < keys; tries++) {
        if (time > laneBusyUntil[lane] && time - laneLastTime[lane] >= minSameLaneGap) break;
        lane = (lane + 1) % keys;
      }
      if (time <= laneBusyUntil[lane] || time - laneLastTime[lane] < minSameLaneGap) continue;
      const isHold = onBeat && rng() < (0.10 + density * 0.08) * prof.hold;
      const note = { time, lane };
      if (isHold) {
        note.endTime = Math.round(time + beatMs * (rng() < 0.5 ? 1 : 2));
        laneBusyUntil[lane] = note.endTime;
      }
      notes.push(note);
      laneLastTime[lane] = time;
      lastLane = lane;
      // Chords on downbeats at higher density.
      const barPos = ((t - offsetMs) / (beatMs * 4)) % 1;
      if (onBeat && barPos < 0.01 && rng() < density * 0.45 * prof.chord) {
        let lane2 = (lane + 2 + Math.floor(rng() * Math.max(1, keys - 3))) % keys;
        if (lane2 !== lane && time > laneBusyUntil[lane2] && time - laneLastTime[lane2] >= minSameLaneGap) {
          notes.push({ time, lane: lane2 });
          laneLastTime[lane2] = time;
        }
      }
    }
    return sortNotes(notes);
  }

  /* Mirror / Random mods: permute lanes, holds stay intact. */
  function applyMods(notes, keys, mods) {
    let perm = Array.from({ length: keys }, (_, i) => i);
    if (mods && mods.mirror) perm = perm.slice().reverse();
    if (mods && mods.random) {
      const rng = mulberry32(mods.randomSeed || 12345);
      for (let i = perm.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [perm[i], perm[j]] = [perm[j], perm[i]];
      }
    }
    return sortNotes(notes.map(n => Object.assign({}, n, { lane: perm[n.lane] })));
  }

  function formatTime(ms) {
    if (!Number.isFinite(ms) || ms < 0) ms = 0;
    const s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function uid(prefix) {
    return (prefix || 'map') + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
  }

  const DEFAULT_SETTINGS = {
    scrollSpeed: 1.15,
    offsetMs: 0,
    musicVolume: 0.8,
    sfxVolume: 0.5,
    masterVolume: 1,
    previewVolume: 0.8,
    hitsoundStyle: 'pro', // pro | neon | classic | soft | click | off (v1.4.10)
    hitsoundStyleMigrated: true, // one-time classic->neon default move
    hitsoundStyleMigratedV2: true, // one-time neon/classic->pro default move
    muteOnBlur: false,
    skin: 'seoul-neon', // accent/preset id (pre-v1.4 field, kept)
    activeSkin: null, // full skin object; mergeSettings fills from preset
    customSkins: [], // [{id, skin}] named saved skins
    activeCustomSkinId: null,
    bgDim: 0.35,
    bgBlur: 0,
    judgementY: 0.42, // fraction of screen height
    showEarlyLate: true,
    showHitError: true,
    showCombo: true,
    comboSize: 1,
    judgementSize: 1,
    countdownMs: 1800,
    countInBeats: 4, // metronome count-in before song start: 0|2|4|8
    countInVolume: 0.8,
    laneCover: 0,
    effects: 'low', // off | low | high
    noteSize: 1,
    laneWidthScale: 1,
    showFps: false,
    fpsCap: 'display', // display | 120 | 240 | 360 | unlimited (v1.4.5)
    fullscreen: false,
    reduceMotion: false,
    uiScale: 1,
    noFail: false,
    rate: 1,
    mirror: false,
    random: false,
    autoCheckUpdates: true,
    pauseKey: 'Escape',
    restartKey: 'Backquote',
    keybinds4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
    keybinds7: ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL']
  };

  const SKIN_IDS = skin.PRESET_IDS.slice();
  const HITSOUND_STYLES = hitsound.HITSOUND_STYLES.slice();
  const EFFECT_LEVELS = ['off', 'low', 'high'];
  const COUNTDOWN_OPTIONS = [0, 1000, 1800, 2500];
  const COUNT_IN_OPTIONS = [0, 2, 4, 8];
  const FPS_CAP_OPTIONS = ['display', '120', '240', '360', 'unlimited'];

  function num(v, fallback, lo, hi) {
    const n = Number(v);
    return clamp(Number.isFinite(n) ? n : fallback, lo, hi);
  }
  function bool(v, fallback) { return typeof v === 'boolean' ? v : fallback; }
  function keyCode(v, fallback) {
    return typeof v === 'string' && /^[A-Za-z0-9]+$/.test(v) && v.length <= 24 ? v : fallback;
  }
  function keybindList(v, fallback) {
    if (!Array.isArray(v) || v.length !== fallback.length) return fallback.slice();
    return v.map((code, i) => keyCode(code, fallback[i]));
  }

  /* Backward compatible with v1.1 saves: missing fields get defaults,
   * every field is type-checked and clamped. */
  function mergeSettings(saved) {
    const src = saved && typeof saved === 'object' ? saved : {};
    const out = Object.assign({}, DEFAULT_SETTINGS, src);
    out.scrollSpeed = num(src.scrollSpeed, DEFAULT_SETTINGS.scrollSpeed, 0.4, 2.8);
    out.offsetMs = Math.round(num(src.offsetMs, 0, -300, 300));
    out.musicVolume = num(src.musicVolume, DEFAULT_SETTINGS.musicVolume, 0, 1);
    out.sfxVolume = num(src.sfxVolume, DEFAULT_SETTINGS.sfxVolume, 0, 1);
    out.masterVolume = num(src.masterVolume, 1, 0, 1);
    // v1.1 preview used music volume; inherit it on upgrade.
    out.previewVolume = num(src.previewVolume, out.musicVolume, 0, 1);
    // v1.4.9: Neon Snap replaces Classic ping as the default. A
    // pre-v1.4.9 save cannot distinguish "explicitly chose classic"
    // from "never touched it", so classic/missing migrates once;
    // soft/click/off were deliberate choices and are kept. The
    // flag is saved from now on, so re-selecting classic sticks.
    out.hitsoundStyle = HITSOUND_STYLES.includes(src.hitsoundStyle)
      ? src.hitsoundStyle : hitsound.DEFAULT_HITSOUND_STYLE;
    if (src.hitsoundStyleMigrated !== true && out.hitsoundStyle === 'classic') {
      out.hitsoundStyle = hitsound.DEFAULT_HITSOUND_STYLE;
    }
    out.hitsoundStyleMigrated = true;
    // v1.4.10: Pro Click becomes default; neon/classic (previous
    // defaults) move once, deliberate soft/click/off kept, and
    // re-selecting neon afterwards sticks via the V2 flag.
    if (src.hitsoundStyleMigratedV2 !== true &&
        (out.hitsoundStyle === 'neon' || out.hitsoundStyle === 'classic')) {
      out.hitsoundStyle = hitsound.DEFAULT_HITSOUND_STYLE;
    }
    out.hitsoundStyleMigratedV2 = true;
    out.muteOnBlur = bool(src.muteOnBlur, false);
    out.skin = SKIN_IDS.includes(src.skin) ? src.skin : 'seoul-neon';
    // v1.4 skin editor: pre-v1.4 saves have no activeSkin, so build
    // one from their preset — visually identical until customized.
    out.customSkins = skin.sanitizeCustomSkins(src.customSkins);
    out.activeCustomSkinId = out.customSkins.some(e => e.id === src.activeCustomSkinId)
      ? src.activeCustomSkinId : null;
    out.activeSkin = src.activeSkin && typeof src.activeSkin === 'object'
      ? skin.sanitizeSkin(src.activeSkin, out.skin)
      : skin.presetSkin(out.skin);
    out.bgDim = num(src.bgDim, DEFAULT_SETTINGS.bgDim, 0, 0.95);
    out.bgBlur = num(src.bgBlur, 0, 0, 16);
    out.judgementY = num(src.judgementY, DEFAULT_SETTINGS.judgementY, 0.2, 0.7);
    out.showEarlyLate = bool(src.showEarlyLate, true);
    out.showHitError = bool(src.showHitError, true);
    out.showCombo = bool(src.showCombo, true);
    out.comboSize = num(src.comboSize, 1, 0.6, 1.8);
    out.judgementSize = num(src.judgementSize, 1, 0.6, 1.8);
    out.countdownMs = COUNTDOWN_OPTIONS.includes(Number(src.countdownMs))
      ? Number(src.countdownMs) : DEFAULT_SETTINGS.countdownMs;
    out.countInBeats = COUNT_IN_OPTIONS.includes(Number(src.countInBeats))
      ? Number(src.countInBeats) : DEFAULT_SETTINGS.countInBeats;
    out.countInVolume = num(src.countInVolume, DEFAULT_SETTINGS.countInVolume, 0, 1);
    out.laneCover = num(src.laneCover, 0, 0, 0.65);
    out.effects = EFFECT_LEVELS.includes(src.effects) ? src.effects : 'low';
    out.noteSize = num(src.noteSize, 1, 0.7, 1.45);
    out.laneWidthScale = num(src.laneWidthScale, 1, 0.75, 1.3);
    out.showFps = bool(src.showFps, false);
    out.fpsCap = FPS_CAP_OPTIONS.includes(String(src.fpsCap)) ? String(src.fpsCap) : 'display';
    out.fullscreen = bool(src.fullscreen, false);
    out.reduceMotion = bool(src.reduceMotion, false);
    out.uiScale = num(src.uiScale, 1, 0.85, 1.25);
    out.noFail = bool(src.noFail, false);
    out.rate = num(src.rate, 1, 0.8, 1.25);
    out.mirror = bool(src.mirror, false);
    out.random = bool(src.random, false);
    out.autoCheckUpdates = bool(src.autoCheckUpdates, true);
    out.pauseKey = keyCode(src.pauseKey, 'Escape');
    out.restartKey = keyCode(src.restartKey, 'Backquote');
    out.keybinds4 = keybindList(src.keybinds4, DEFAULT_SETTINGS.keybinds4);
    out.keybinds7 = keybindList(src.keybinds7, DEFAULT_SETTINGS.keybinds7);
    return out;
  }

  /* Timing model (v1.2.1): the audio clock runs ahead of what the
   * player hears by the output latency (Windows: often 50-150ms).
   * The position the player perceives — used for rendering, miss
   * timing AND judgement — is the audible position:
   *   effective = rawPosition - outputLatency*rate + userOffset
   * userOffset is a residual trim: positive makes a tap count as
   * LATER (fixes consistently EARLY hits); negative makes it count
   * as earlier (fixes consistently LATE hits). */
  function effectivePositionMs(rawPositionMs, outputLatencyMs, userOffsetMs, rate) {
    const latency = clamp(Number(outputLatencyMs) || 0, 0, 500);
    const r = Number(rate) > 0 ? Number(rate) : 1;
    return rawPositionMs - latency * r + (Number(userOffsetMs) || 0);
  }

  /* Chart offsetMs is the beat-grid phase; only its value modulo one
   * beat matters. Normalize into [0, beatMs) by whole beats so large
   * offsets (e.g. LOVE DIVE 366ms, ANTIFRAGILE -253ms at 105 BPM)
   * keep the exact same grid without moving any notes. */
  function normalizeChartOffset(offsetMs, bpm) {
    const beatMs = 60000 / (Number(bpm) > 0 ? Number(bpm) : 120);
    const off = Number(offsetMs) || 0;
    return Math.round(((off % beatMs) + beatMs) % beatMs);
  }

  /* Tap-along first-beat finder (editor). tapTimesMs are song positions
   * where the mapper tapped on the beat. Phase is the circular mean of
   * tap positions modulo one beat (so taps straddling 0 don't average
   * to half a beat). If tap intervals are consistent (CV < 3%) the
   * implied BPM is reported too, so the editor can offer to set both.
   * Returns null with fewer than 4 usable taps. */
  function offsetFromTaps(tapTimesMs, bpm) {
    const taps = (Array.isArray(tapTimesMs) ? tapTimesMs : [])
      .filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (taps.length < 4) return null;
    const intervals = [];
    for (let i = 1; i < taps.length; i++) {
      const d = taps[i] - taps[i - 1];
      if (d >= 200 && d <= 2000) intervals.push(d);
    }
    let bpmEstimate = null, consistent = false;
    if (intervals.length >= 3) {
      const sorted = intervals.slice().sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
      const sd = Math.sqrt(intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length);
      consistent = mean > 0 && sd / mean < 0.03;
      if (consistent) bpmEstimate = Math.round((60000 / median) * 100) / 100;
    }
    const useBpm = bpmEstimate && bpmEstimate >= 30 && bpmEstimate <= 300
      ? bpmEstimate : (Number(bpm) > 0 ? Number(bpm) : 120);
    const beatMs = 60000 / useBpm;
    // Least-squares fit tapTime = phase + beatIndex * beatLength, with
    // beat indices assigned from the estimate. Fitting (instead of
    // averaging phases) keeps a slightly-off BPM estimate from
    // dragging the phase as taps accumulate later in the song.
    const idx = taps.map(t => Math.round((t - taps[0]) / beatMs));
    const n = taps.length;
    const meanI = idx.reduce((s, v) => s + v, 0) / n;
    const meanT = taps.reduce((s, v) => s + v, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (idx[i] - meanI) * (taps[i] - meanT);
      den += (idx[i] - meanI) ** 2;
    }
    const fittedBeat = den > 0 ? num / den : beatMs;
    const intercept = meanT - fittedBeat * meanI;
    let phase = ((intercept % fittedBeat) + fittedBeat) % fittedBeat;
    if (consistent && fittedBeat >= 200 && fittedBeat <= 2000) {
      bpmEstimate = Math.round((60000 / fittedBeat) * 100) / 100;
    }
    const residuals = taps.map((t, i) => t - (intercept + fittedBeat * idx[i]));
    const spread = Math.sqrt(residuals.reduce((s, v) => s + v * v, 0) / n) / fittedBeat;
    return {
      offsetMs: Math.round(phase) % Math.round(beatMs),
      bpm: bpmEstimate, consistent,
      taps: taps.length,
      spreadMs: Math.round(spread * beatMs)
    };
  }

  /* Auto-detect beat-grid phase from audio (editor "Auto-detect").
   * samples: mono Float32Array (or plain array), sampleRate Hz, bpm the
   * chart BPM. Builds an onset-strength envelope (positive energy flux
   * in 5ms hops, high-passed by sample differencing so kicks/snares/
   * vocal attacks stand out), then scores every candidate phase by the
   * onset strength landing on grid beats, with a small bonus for the
   * stronger downbeat every 4 beats. Returns {offsetMs, confidence}
   * where confidence is best/mean score (>= ~1.5 is a clear grid), or
   * null when there is not enough audio/onsets to judge. */
  function detectBeatPhase(samples, sampleRate, bpm) {
    const sr = Number(sampleRate) || 44100;
    const beatMs = 60000 / (Number(bpm) > 0 ? Number(bpm) : 120);
    if (!samples || samples.length < sr * 4) return null;
    const hop = Math.max(1, Math.round(sr * 5 / 1000));
    const hopMs = hop / sr * 1000; // actual frame duration (no drift)
    const frames = Math.floor(samples.length / hop);
    // Two onset envelopes, mean-normalized and summed: differenced
    // (high-frequency attacks: hats/snares) + raw energy (kick/body).
    // Either alone misreads some songs (diff locks onto Hype Boy's
    // offbeat hats, raw drifts on ANTIFRAGILE); together they landed
    // within 9ms on all six measured starter songs.
    const onset = new Float32Array(frames);
    let total = 0;
    for (const mode of ['diff', 'raw']) {
      const env = new Float32Array(frames);
      let prevEnergy = 0, prevSample = 0, sum = 0;
      for (let f = 0; f < frames; f++) {
        let energy = 0;
        const start = f * hop;
        for (let i = start; i < start + hop; i++) {
          if (mode === 'diff') {
            const d = samples[i] - prevSample;
            prevSample = samples[i];
            energy += d * d;
          } else {
            energy += samples[i] * samples[i];
          }
        }
        energy = Math.sqrt(energy / hop);
        const flux = Math.max(0, energy - prevEnergy);
        env[f] = flux;
        sum += flux;
        prevEnergy = energy;
      }
      if (sum <= 0) continue;
      total += sum;
      const weight = (mode === 'raw' ? 1.5 : 1) / (sum / frames);
      for (let f = 0; f < frames; f++) onset[f] += env[f] * weight;
    }
    if (total <= 0) return null;
    const durationMs = frames * hopMs;
    function score(phaseMs) {
      let s = 0, beats = 0;
      for (let t = phaseMs, bar = 0; t < durationMs; t += beatMs, bar++) {
        const f = Math.round(t / hopMs);
        // Distance-weighted onset within +-10ms of the grid beat:
        // a plain max would tie across the whole window and bias the
        // winning phase to the window's early edge.
        let best = 0;
        for (let k = -2; k <= 2; k++) {
          best += (onset[f + k] || 0) * (1 - Math.abs(k) / 3);
        }
        s += best * (bar % 4 === 0 ? 1.25 : 1);
        beats++;
      }
      return beats ? s / beats : 0;
    }
    let bestPhase = 0, bestScore = -1, sum = 0, count = 0;
    for (let p = 0; p < beatMs; p += hopMs) {
      const s = score(p);
      sum += s; count++;
      if (s > bestScore) { bestScore = s; bestPhase = p; }
    }
    // Refine at 1ms around the winner.
    for (let p = bestPhase - hopMs; p <= bestPhase + hopMs; p += 1) {
      const wrapped = ((p % beatMs) + beatMs) % beatMs;
      const s = score(wrapped);
      if (s > bestScore) { bestScore = s; bestPhase = wrapped; }
    }
    const mean = count ? sum / count : 0;
    return {
      offsetMs: Math.round(bestPhase) % Math.round(beatMs),
      confidence: mean > 0 ? Math.round(bestScore / mean * 100) / 100 : 0
    };
  }

  /* Offset calibration: errors are tapTime - beatTime (ms), where
   * beatTime is when the click was scheduled. The click is heard
   * outputLatencyMs later and that part is already auto-compensated
   * in effectivePositionMs, so only the residual (median - latency:
   * input/display delay) should move the user offset. A residual of
   * +30ms (taps late beyond latency) needs offsetMs reduced by 30.
   * Returns {medianErrorMs, residualMs, suggestedOffsetMs, taps}. */
  function calibrationOffset(errorsMs, currentOffsetMs, outputLatencyMs) {
    const latency = clamp(Number(outputLatencyMs) || 0, 0, 500);
    const clean = (Array.isArray(errorsMs) ? errorsMs : [])
      .filter(v => Number.isFinite(v) && Math.abs(v) <= 300)
      .slice().sort((a, b) => a - b);
    if (!clean.length) return { medianErrorMs: 0, residualMs: 0, suggestedOffsetMs: clamp(Math.round(currentOffsetMs || 0), -300, 300), taps: 0 };
    const mid = Math.floor(clean.length / 2);
    const median = clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
    const residual = median - latency;
    return {
      medianErrorMs: Math.round(median),
      residualMs: Math.round(residual),
      suggestedOffsetMs: clamp(Math.round((currentOffsetMs || 0) - residual), -300, 300),
      taps: clean.length
    };
  }

  /* Duplicate binds within a lane set (4K and 7K may share keys). */
  function duplicateBinds(settings) {
    const dup = new Set();
    for (const list of [settings.keybinds4 || [], settings.keybinds7 || []]) {
      const seen = new Set();
      for (const code of list) { if (seen.has(code)) dup.add(code); seen.add(code); }
    }
    if (settings.pauseKey && settings.pauseKey === settings.restartKey) dup.add(settings.pauseKey);
    return [...dup];
  }

  /* Song-select preview point: prefer a labelled highlight section
   * (final chorus / chorus / drop / dance break / kiai), scored by
   * label weight plus actual note density in the following 15s so a
   * sparse "chorus" doesn't beat a dense drop. Falls back to 25% in.
   * Always leaves room for the preview clip when the song is long
   * enough. Returns {startMs, label}. */
  const PREVIEW_SECTION_WEIGHTS = [
    [/final chorus/i, 100], [/post[- ]?chorus/i, 72],
    [/pre[- ]?chorus/i, 40], [/chorus/i, 90], [/drop/i, 88],
    [/dance break/i, 84], [/kiai|highlight|climax/i, 82],
    [/build/i, 55], [/rap/i, 48], [/verse/i, 30], [/bridge/i, 22],
    [/intro|outro/i, 4]
  ];
  function previewPointMs(map, clipMs) {
    const duration = Math.max(0, Number(map && map.durationMs) || 0);
    const clip = Math.max(1000, Number(clipMs) || 12000);
    const latestStart = Math.max(0, duration - Math.min(clip, duration || clip));
    const notes = (map && map.notes) || [];
    let best = null;
    for (const section of (map && map.sections) || []) {
      const time = Number(section && section.time);
      if (!Number.isFinite(time) || time < 0 || time > latestStart) continue;
      const label = String(section.label || 'Section');
      let weight = 18;
      for (const [re, w] of PREVIEW_SECTION_WEIGHTS) {
        if (re.test(label)) { weight = w; break; }
      }
      if (weight < 40) continue; // verses/intros aren't highlights
      let density = 0;
      for (const n of notes) {
        if (n.time >= time && n.time < time + 15000) density++;
        if (n.time >= time + 15000) break;
      }
      // Density can break ties / promote a drop, but label dominates;
      // slight preference for the first big moment over a later repeat.
      const score = weight + Math.min(24, density / 8) - (duration ? (time / duration) * 4 : 0);
      if (!best || score > best.score) best = { startMs: Math.round(time), label, score };
    }
    if (best) return { startMs: best.startMs, label: best.label };
    return { startMs: Math.round(Math.min(latestStart, duration * 0.25)), label: 'Preview' };
  }

  /* Gameplay lead-in: even with countdown set to Skip, start far
   * enough before song time 0 that the first note is already visible
   * near the top of the highway and readable. Approach window matches
   * the renderer's 1900/scrollSpeed. Capped so a very slow scroll
   * speed doesn't add a long silence. */
  function leadInMs(opts) {
    const o = opts || {};
    const countdown = clamp(Number(o.countdownMs) || 0, 0, 5000);
    const scroll = clamp(Number(o.scrollSpeed) || 1.15, 0.4, 2.8);
    const approachMs = 1900 / scroll;
    const firstNote = Number.isFinite(Number(o.firstNoteMs)) ? Number(o.firstNoteMs) : Infinity;
    const readableStart = firstNote - approachMs * 0.92;
    const needed = readableStart < 0 ? -readableStart : 0;
    // Count-in: start early enough that the first click is not rushed
    // (300ms of silence before it). This can exceed the usual cap for
    // slow songs / 8 beats, so the cap rises to fit the count-in.
    const firstClick = Number(o.countInFirstClickMs);
    const countInNeeded = Number.isFinite(firstClick) && firstClick < 0
      ? -firstClick + 300 : 0;
    const cap = Math.max(3200, countInNeeded);
    return Math.round(clamp(Math.max(countdown, needed, countInNeeded, 650), 650, cap));
  }

  /* Metronome count-in schedule (v1.4). Clicks sit exactly on the
   * chart's beat grid (offsetMs phase, normalized by whole beats so
   * offsets larger than a beat still line up): the anchor is the
   * first grid beat at/after song time 0, and the N clicks are the
   * N grid beats immediately before it — so the beat after the last
   * click is the song's first downbeat, in tempo. Every click is
   * before song time 0, hence before any first note (>= 0) is
   * hittable. Clicks are scheduled on the same audio-clock timeline
   * as the song (see audio.js), so output latency shifts clicks and
   * music together and they stay lined up with the heard song at any
   * rate: ctxTime = origin + (songMs - startMs) / (1000 * rate).
   * Returns [{songMs, count, accent}] where count is N..1 and accent
   * is 'first' | 'final' | null. */
  function countInSchedule(opts) {
    const o = opts || {};
    const beats = COUNT_IN_OPTIONS.includes(Number(o.beats)) ? Number(o.beats) : 0;
    const bpm = Number(o.bpm) > 0 ? Number(o.bpm) : 120;
    if (!beats) return [];
    const beatMs = 60000 / bpm;
    const phase = normalizeChartOffset(o.offsetMs, bpm); // [0, beatMs)
    const anchor = phase; // first grid beat at/after 0
    const clicks = [];
    for (let i = 0; i < beats; i++) {
      clicks.push({
        songMs: Math.round(anchor - (beats - i) * beatMs),
        count: beats - i,
        accent: i === beats - 1 ? 'final' : (i === 0 && beats > 1 ? 'first' : null)
      });
    }
    return clicks;
  }

  /* READY-card count for a perceived position: N before/at the first
   * click, stepping down on each click, 1 after the final click
   * until song time 0. Null when there is no count-in or it is over.
   * pulse is 1 right on a click, decaying to 0 over 220ms. */
  function countInDisplay(clicks, posMs) {
    if (!Array.isArray(clicks) || !clicks.length) return null;
    if (posMs >= 0) return null;
    let current = clicks[0];
    for (const c of clicks) if (posMs >= c.songMs) current = c;
    const sinceClick = posMs - current.songMs;
    return {
      count: current.count,
      total: clicks.length,
      pulse: sinceClick >= 0 ? clamp(1 - sinceClick / 220, 0, 1) : 0
    };
  }


  /* FPS cap (v1.4.5): 'display' keeps vsync; anything higher needs
   * Chromium launched without vsync/frame-rate-limit, which main.js
   * decides from the persisted setting before app ready. Crossing
   * the display<->uncapped boundary therefore needs a restart, while
   * switching between uncapped values is software-paced live. */
  function fpsCapNeedsRestart(selected, applied) {
    const sel = FPS_CAP_OPTIONS.includes(String(selected)) ? String(selected) : 'display';
    const app = FPS_CAP_OPTIONS.includes(String(applied)) ? String(applied) : 'display';
    return (sel === 'display') !== (app === 'display');
  }
  /* The cap the render loop should pace to right now, given what was
   * applied at launch: a vsync launch can never exceed the display,
   * and an uncapped launch keeps pacing to the launch cap until the
   * player restarts back to display. */
  function effectiveFpsCap(selected, applied) {
    const sel = FPS_CAP_OPTIONS.includes(String(selected)) ? String(selected) : 'display';
    const app = FPS_CAP_OPTIONS.includes(String(applied)) ? String(applied) : 'display';
    if (app === 'display') return 'display';
    if (sel === 'display') return app;
    return sel;
  }
  function fpsCapLabel(cap) {
    return cap === 'display' ? 'Display (vsync)'
      : cap === 'unlimited' ? 'Unlimited' : String(cap) + ' FPS';
  }

  /* In-game volume hotkeys: [ ] = music, ; ' = hit-sound. Returns
   * {kind:'music'|'sfx', delta} or null. A code the player bound to a
   * lane / pause / restart never doubles as a volume key. */
  const VOLUME_HOTKEYS = {
    BracketLeft: { kind: 'music', delta: -0.05 },
    BracketRight: { kind: 'music', delta: 0.05 },
    Semicolon: { kind: 'sfx', delta: -0.05 },
    Quote: { kind: 'sfx', delta: 0.05 }
  };
  function volumeHotkey(code, reservedCodes) {
    const hit = VOLUME_HOTKEYS[code];
    if (!hit) return null;
    if (Array.isArray(reservedCodes) && reservedCodes.includes(code)) return null;
    return { kind: hit.kind, delta: hit.delta };
  }
  function stepVolume(current, delta) {
    return Math.round(clamp((Number(current) || 0) + (Number(delta) || 0), 0, 1) * 100) / 100;
  }

  return {
    JUDGEMENTS, HIT_WINDOW_MS, judge, accuracy, grade, clamp,
    hashString, mulberry32, sortNotes, validateChart, difficulty,
    snapTime, autoChart, applyMods, formatTime, uid,
    DEFAULT_SETTINGS, mergeSettings, calibrationOffset, duplicateBinds,
    effectivePositionMs, normalizeChartOffset, offsetFromTaps, detectBeatPhase,
    previewPointMs, leadInMs, countInSchedule, countInDisplay,
    volumeHotkey, stepVolume,
    FPS_CAP_OPTIONS, fpsCapNeedsRestart, effectiveFpsCap, fpsCapLabel,
    SKIN_IDS, HITSOUND_STYLES, EFFECT_LEVELS, COUNTDOWN_OPTIONS, COUNT_IN_OPTIONS
  };
});
