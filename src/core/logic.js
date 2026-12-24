/* Core rhythm-game logic: judgements, scoring, chart validation,
 * difficulty estimation, deterministic auto-charting, mods, snapping.
 * Pure functions only — unit tested in test/logic.test.js. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.logic = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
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

  /* Difficulty estimate: notes/sec weighted by chords and holds.
   * Returns {rating (0-10ish), label index into config labels}. */
  function difficulty(map) {
    const notes = map.notes || [];
    if (!notes.length) return { rating: 0, nps: 0 };
    const spanMs = Math.max(1000, (map.durationMs || notes[notes.length - 1].time) - notes[0].time);
    const nps = notes.length / (spanMs / 1000);
    const times = new Map();
    let holds = 0;
    for (const n of notes) {
      times.set(n.time, (times.get(n.time) || 0) + 1);
      if (n.endTime != null) holds++;
    }
    let chordNotes = 0;
    for (const c of times.values()) if (c > 1) chordNotes += c - 1;
    const chordRatio = chordNotes / notes.length;
    const holdRatio = holds / notes.length;
    const rating = clamp(nps * 1.15 + chordRatio * 2.2 + holdRatio * 0.8, 0, 12);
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
    skin: 'seoul-neon',
    bgDim: 0.35,
    judgementY: 0.42, // fraction of screen height
    noFail: false,
    rate: 1,
    mirror: false,
    random: false,
    keybinds4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
    keybinds7: ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL']
  };

  function mergeSettings(saved) {
    const out = Object.assign({}, DEFAULT_SETTINGS, saved || {});
    if (!Array.isArray(out.keybinds4) || out.keybinds4.length !== 4) out.keybinds4 = DEFAULT_SETTINGS.keybinds4.slice();
    if (!Array.isArray(out.keybinds7) || out.keybinds7.length !== 7) out.keybinds7 = DEFAULT_SETTINGS.keybinds7.slice();
    out.scrollSpeed = clamp(Number(out.scrollSpeed) || 1.15, 0.4, 2.8);
    out.offsetMs = clamp(Number(out.offsetMs) || 0, -300, 300);
    out.rate = clamp(Number(out.rate) || 1, 0.8, 1.25);
    return out;
  }

  return {
    JUDGEMENTS, HIT_WINDOW_MS, judge, accuracy, grade, clamp,
    hashString, mulberry32, sortNotes, validateChart, difficulty,
    snapTime, autoChart, applyMods, formatTime, uid,
    DEFAULT_SETTINGS, mergeSettings
  };
});
