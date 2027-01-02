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
    if (map.timingPoints != null) {
      if (!Array.isArray(map.timingPoints)) errors.push('Timing points must be an array');
      else {
        let prevTime = -Infinity;
        for (const p of map.timingPoints) {
          if (!p || !Number.isFinite(p.timeMs) || !(p.bpm > 20 && p.bpm < 400)) {
            errors.push('Timing point out of range: ' + JSON.stringify(p));
          } else if (p.timeMs <= prevTime) {
            errors.push('Timing points must be in time order');
          }
          if (p && Number.isFinite(p.timeMs)) prevTime = p.timeMs;
        }
      }
    }
    if (map.svPoints != null) {
      if (!Array.isArray(map.svPoints)) errors.push('SV points must be an array');
      else {
        let prevSvTime = -Infinity;
        for (const p of map.svPoints) {
          if (!p || !Number.isFinite(p.timeMs) || p.timeMs < 0 ||
              !(p.multiplier >= 0.25 && p.multiplier <= 4)) {
            errors.push('SV point out of range: ' + JSON.stringify(p));
          } else if (p.timeMs <= prevSvTime) {
            errors.push('SV points must be in time order');
          }
          if (p && Number.isFinite(p.timeMs)) prevSvTime = p.timeMs;
        }
      }
    }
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

  /* ---------- timing points / BPM changes (v1.6) ----------
   * A chart's tempo map is timingPoints: [{timeMs, bpm}], sorted.
   * The first point is the classic bpm/offsetMs pair (timeMs is the
   * first-beat phase); each later point is a tempo change whose
   * timeMs is itself a beat (downbeat) at the new BPM, exactly like
   * an osu! uninherited timing point. Notes always keep absolute
   * times, so gameplay/judgement never depend on the tempo map —
   * only the editor grid, snap, metronome, count-in (first section)
   * and beat lines follow it. Old charts without timingPoints get a
   * single synthesized point, so everything below works uniformly. */
  const MAX_TIMING_POINTS = 200;
  function validBpm(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 20 && n < 400 ? Math.round(n * 100) / 100 : null;
  }
  function sanitizeTimingPoints(points, bpm, offsetMs) {
    const fallbackBpm = validBpm(bpm) || 120;
    let pts = (Array.isArray(points) ? points : [])
      .map(p => ({
        timeMs: Math.round(Number(p && p.timeMs)),
        bpm: validBpm(p && p.bpm)
      }))
      .filter(p => Number.isFinite(p.timeMs) && p.bpm != null)
      .sort((a, b) => a.timeMs - b.timeMs);
    // Same-time points: the last one wins (osu! semantics).
    pts = pts.filter((p, i) => i === pts.length - 1 || pts[i + 1].timeMs !== p.timeMs);
    if (!pts.length) {
      pts = [{ timeMs: Math.round(Number(offsetMs) || 0), bpm: fallbackBpm }];
    }
    // First point: only its phase matters (grid repeats every beat),
    // normalize into [0, beatMs) like offsetMs always was. Later
    // points keep absolute times — they anchor a new tempo section.
    pts[0] = {
      timeMs: normalizeChartOffset(pts[0].timeMs, pts[0].bpm),
      bpm: pts[0].bpm
    };
    // A later point at/before the first beat or repeating the
    // previous BPM changes nothing; drop it.
    const out = [pts[0]];
    for (let i = 1; i < pts.length && out.length < MAX_TIMING_POINTS; i++) {
      if (pts[i].timeMs <= out[out.length - 1].timeMs) continue;
      if (Math.abs(pts[i].bpm - out[out.length - 1].bpm) < 0.005) continue;
      out.push(pts[i]);
    }
    return out;
  }
  /* Tempo map for a map object (or a raw points array). */
  function timingPointsFor(map) {
    if (Array.isArray(map)) return sanitizeTimingPoints(map, 120, 0);
    const m = map || {};
    return sanitizeTimingPoints(m.timingPoints, m.bpm, m.offsetMs);
  }
  function timingPointIndexAt(points, timeMs) {
    const pts = timingPointsFor(points);
    let idx = 0;
    for (let i = 0; i < pts.length; i++) {
      if (timeMs >= pts[i].timeMs) idx = i; else break;
    }
    return idx;
  }
  function bpmAtTime(points, timeMs) {
    const pts = timingPointsFor(points);
    return pts[timingPointIndexAt(pts, timeMs)].bpm;
  }
  /* Continuous beat number at a time (beat 0 = first point). Each
   * section contributes (elapsed / its beat length); a tempo change
   * that lands off the previous grid keeps the fractional count, so
   * timeAtBeat(beatAtTime(t)) === t everywhere. */
  function beatAtTime(points, timeMs) {
    const pts = timingPointsFor(points);
    const t = Number(timeMs) || 0;
    let beat = 0;
    for (let i = 0; i < pts.length; i++) {
      const beatMs = 60000 / pts[i].bpm;
      const segEnd = i + 1 < pts.length ? pts[i + 1].timeMs : Infinity;
      if (t < segEnd) return beat + (t - pts[i].timeMs) / beatMs;
      beat += (segEnd - pts[i].timeMs) / beatMs;
    }
    return beat;
  }
  function timeAtBeat(points, beat) {
    const pts = timingPointsFor(points);
    let b = Number(beat) || 0;
    for (let i = 0; i < pts.length; i++) {
      const beatMs = 60000 / pts[i].bpm;
      if (i + 1 >= pts.length) return pts[i].timeMs + b * beatMs;
      const segBeats = (pts[i + 1].timeMs - pts[i].timeMs) / beatMs;
      if (b < segBeats) return pts[i].timeMs + b * beatMs;
      b -= segBeats;
    }
    return pts[pts.length - 1].timeMs;
  }
  /* Snap to the piecewise grid. Near a tempo change both sections'
   * grids are candidates and the nearer wins, so a note just before
   * the change can still snap onto the change beat itself. */
  /* Snap modes (admin editor): straight = even divisors; triplet =
   * 1/3 / 1/6 divisors (same math, divisor carries it); swing =
   * offbeat positions pushed late. Swing amount 0.5 = straight,
   * ~0.66 = triplet feel, 0.75 = hard swing. The beat's two eighth
   * halves take swing / (1-swing) of the beat; finer subdivisions
   * scale inside their half, so 16ths swing with the eighths. */
  function normalizeSnapOpts(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const mode = o.mode === 'triplet' || o.mode === 'swing' ? o.mode : 'straight';
    return { mode, swing: clamp(Number(o.swing) || 0.66, 0.5, 0.75) };
  }
  function swungFraction(frac, swing) {
    const f = ((frac % 1) + 1) % 1;
    return f < 0.5 ? f * 2 * swing : swing + (f - 0.5) * 2 * (1 - swing);
  }
  function snapTimeToGrid(timeMs, points, divisor, snapOpts) {
    const pts = timingPointsFor(points);
    const div = Number(divisor) > 0 ? Number(divisor) : 1;
    const opts = normalizeSnapOpts(snapOpts);
    const idx = timingPointIndexAt(pts, timeMs);
    const candidates = [];
    for (const i of [idx - 1, idx, idx + 1]) {
      if (i < 0 || i >= pts.length) continue;
      const beatMs = 60000 / pts[i].bpm;
      if (opts.mode === 'swing' && div >= 2) {
        const beat = Math.floor((timeMs - pts[i].timeMs) / beatMs);
        for (const b of [beat - 1, beat, beat + 1]) {
          for (let k = 0; k < div; k++) {
            const cand = pts[i].timeMs +
              (b + swungFraction(k / div, opts.swing)) * beatMs;
            if (i > 0 && cand < pts[i].timeMs) continue;
            if (i + 1 < pts.length && cand > pts[i + 1].timeMs) continue;
            candidates.push(cand);
          }
        }
        continue;
      }
      const step = beatMs / div;
      const cand = Math.round((timeMs - pts[i].timeMs) / step) * step + pts[i].timeMs;
      // A section's grid only exists inside that section (the first
      // section extrapolates backwards; a candidate landing exactly
      // on the next change beat is the boundary itself, allowed).
      if (i > 0 && cand < pts[i].timeMs) continue;
      if (i + 1 < pts.length && cand > pts[i + 1].timeMs) continue;
      candidates.push(cand);
    }
    if (!candidates.length) candidates.push(pts[idx].timeMs);
    candidates.sort((a, b) =>
      Math.abs(a - timeMs) - Math.abs(b - timeMs) || a - b);
    return Math.round(candidates[0]);
  }
  /* Grid lines in [tMin, tMax]: [{time, isBeat, isBar, bar}].
   * Bars reset at every tempo change (the change beat is a
   * downbeat), matching how the song's phrasing restarts there. */
  function gridLinesInRange(points, tMin, tMax, divisor, onLine, snapOpts) {
    const pts = timingPointsFor(points);
    const div = Math.max(1, Math.round(Number(divisor) || 1));
    const opts = normalizeSnapOpts(snapOpts);
    const lines = [];
    let barBase = 0; // bars completed before this section
    for (let i = 0; i < pts.length; i++) {
      const beatMs = 60000 / pts[i].bpm;
      const stepMs = beatMs / div;
      const segStart = pts[i].timeMs;
      const segEnd = i + 1 < pts.length ? pts[i + 1].timeMs : Infinity;
      // Steps are counted from the section anchor; before the first
      // point the grid extrapolates backwards (negative steps).
      const lo = i === 0 ? tMin : Math.max(tMin, segStart);
      const hi = Math.min(tMax, segEnd === Infinity ? tMax : segEnd - 0.001);
      if (hi >= lo) {
        const firstStep = Math.ceil((lo - segStart) / stepMs - 1e-9);
        const lastStep = Math.floor((hi - segStart) / stepMs + 1e-9);
        for (let s = firstStep; s <= lastStep; s++) {
          const isBeat = ((s % div) + div) % div === 0;
          const beatInSection = s / div;
          const isBar = isBeat && ((beatInSection % 4) + 4) % 4 === 0;
          // Callback path (gameplay, per frame): reuse one object,
          // zero allocation. Collecting path keeps fresh objects.
          const line = onLine ? (gridLinesInRange._reuse || (gridLinesInRange._reuse = {})) : {};
          line.time = Math.round(opts.mode === 'swing' && div >= 2
            ? segStart + (Math.floor(s / div) +
                swungFraction(((s % div) + div) % div / div, opts.swing)) * beatMs
            : segStart + s * stepMs);
          line.isBeat = isBeat; line.isBar = isBar;
          line.bar = barBase + Math.floor(beatInSection / 4) + 1;
          line.section = i;
          if (onLine) onLine(line); else lines.push(line);
        }
      }
      if (segEnd !== Infinity) {
        barBase += Math.floor(((segEnd - segStart) / beatMs) / 4);
      }
      if (segStart > tMax) break;
    }
    return onLine ? lines : lines.sort((a, b) => a.time - b.time);
  }
  /* Metronome beats in [fromMs, toMs): [{time, accent}] where accent
   * is the section downbeat (every 4 beats, resetting at changes). */
  function metronomeBeatsInRange(points, fromMs, toMs) {
    return gridLinesInRange(points, fromMs, toMs - 0.001, 1)
      .filter(l => l.time >= fromMs && l.time < toMs)
      .map(l => ({ time: l.time, accent: l.isBar }));
  }
  function bpmRangeLabel(map) {
    const pts = timingPointsFor(map);
    const bpms = pts.map(p => p.bpm);
    const lo = Math.round(Math.min(...bpms));
    const hi = Math.round(Math.max(...bpms));
    return lo === hi ? lo + ' BPM' : lo + '–' + hi + ' BPM';
  }

  /* ---------- scroll-speed (SV) sections ----------
   * Chart-defined green lines: svPoints: [{timeMs, multiplier}].
   * From each point, notes fall multiplier x as fast (visual only —
   * judgement/audio use absolute note times, unchanged). Position
   * is the piecewise integral of multiplier over time, so a note
   * is always exactly on the receptor at its hit time whatever
   * the SV does around it. Old charts (no svPoints) = multiplier
   * 1 everywhere, identical rendering. */
  const MAX_SV_POINTS = 200;
  const SV_MIN = 0.25, SV_MAX = 4;
  function sanitizeSvPoints(points) {
    let pts = (Array.isArray(points) ? points : [])
      .map(p => ({
        timeMs: Math.round(Number(p && p.timeMs)),
        multiplier: Math.round(clamp(Number(p && p.multiplier) || 1, SV_MIN, SV_MAX) * 1000) / 1000
      }))
      .filter(p => Number.isFinite(p.timeMs) && p.timeMs >= 0)
      .sort((a, b) => a.timeMs - b.timeMs);
    // Same-time points: last wins (osu! semantics).
    pts = pts.filter((p, i) => i === pts.length - 1 || pts[i + 1].timeMs !== p.timeMs);
    // Drop points that change nothing (same multiplier as before,
    // counting the implicit 1x before the first point).
    const out = [];
    let prev = 1;
    for (const p of pts) {
      if (out.length >= MAX_SV_POINTS) break;
      if (Math.abs(p.multiplier - prev) < 0.0005) continue;
      out.push(p);
      prev = p.multiplier;
    }
    return out;
  }
  function svPointsFor(map) {
    if (Array.isArray(map)) return sanitizeSvPoints(map);
    return sanitizeSvPoints(map && map.svPoints);
  }
  /* Precomputed segments for gameplay: parallel arrays, cumulative
   * distance (in ms-equivalents) at each segment start. Built once
   * per chart load; svDistanceAt is allocation-free. */
  function buildSvTrack(points) {
    const pts = sanitizeSvPoints(points);
    const starts = [0], mults = [1], cum = [0];
    for (const p of pts) {
      if (p.timeMs === 0) { mults[0] = p.multiplier; continue; }
      const i = starts.length - 1;
      cum.push(cum[i] + (p.timeMs - starts[i]) * mults[i]);
      starts.push(p.timeMs);
      mults.push(p.multiplier);
    }
    return { starts, mults, cum, points: pts };
  }
  function svSegmentIndex(track, timeMs) {
    const starts = track.starts;
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= timeMs) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  /* Integral of multiplier from 0 to timeMs. Before 0 (lead-in)
   * multiplier is 1, so distance = timeMs. */
  function svDistanceAt(track, timeMs) {
    const t = Number(timeMs) || 0;
    if (!track || !track.starts) return t;
    if (t <= 0) return t * track.mults[0];
    const i = svSegmentIndex(track, t);
    return track.cum[i] + (t - track.starts[i]) * track.mults[i];
  }
  function svMultiplierAt(track, timeMs) {
    if (!track || !track.starts) return 1;
    return track.mults[svSegmentIndex(track, Math.max(0, Number(timeMs) || 0))];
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
    // Piecewise tempo map: steps come from the grid itself, so a
    // BPM change mid-song just changes the step spacing there.
    const points = sanitizeTimingPoints(opts.timingPoints, bpm, offsetMs);
    const beatMs = 60000 / points[0].bpm;
    const subdiv = density < 0.3 ? 1 : density < 0.55 ? 2 : 4; // notes per beat grid
    const stepMs = beatMs / subdiv;
    const minSameLaneGap = Math.max(150, stepMs * 1.5);
    const notes = [];
    const laneBusyUntil = new Array(keys).fill(-Infinity);
    const laneLastTime = new Array(keys).fill(-Infinity);
    let lastLane = Math.floor(keys / 2);
    const startMs = points[0].timeMs + beatMs * 4; // 1 bar intro
    const endMs = durationMs - (60000 / points[points.length - 1].bpm) * 2;
    for (const line of gridLinesInRange(points, startMs, endMs, subdiv)) {
      const t = line.time;
      const time = Math.round(t);
      const progress = (t - startMs) / Math.max(1, endMs - startMs);
      // Song structure: softer intro/verse, big chorus in the middle & end.
      const section = progress < 0.15 ? 0.55 : progress < 0.4 ? prof.verse : progress < 0.65 ? prof.chorus : progress < 0.8 ? prof.bridge : prof.finale;
      const onBeat = line.isBeat;
      const beatFrac = ((beatAtTime(points, t) % 1) + 1) % 1;
      const onHalf = Math.abs(beatFrac - 0.5) < 0.01;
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
        const localBeatMs = 60000 / bpmAtTime(points, t);
        note.endTime = Math.round(time + localBeatMs * (rng() < 0.5 ? 1 : 2));
        laneBusyUntil[lane] = note.endTime;
      }
      notes.push(note);
      laneLastTime[lane] = time;
      lastLane = lane;
      // Chords on downbeats at higher density.
      if (line.isBar && rng() < density * 0.45 * prof.chord) {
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
    hitsoundStyle: 'pop', // Stream Pop default; Creamy Keyboard also built-in
    customHitsound: null, // {name, dataUrl} imported file, or null = selected built-in
    muteOnBlur: false,
    skin: 'seoul-neon', // accent/preset id (pre-v1.4 field, kept)
    activeSkin: null, // full skin object; mergeSettings fills from preset
    customSkins: [], // [{id, skin}] named saved skins
    activeCustomSkinId: null,
    photocardSkinMigrated: true, // one-time untouched-Seoul -> v1.7 A2 default move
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
    noteSize: 1.45, // admin binder default = Clifton's old max; slider now goes to 2.6
    laneWidthScale: 1,
    showFps: false,
    fpsCap: 'display', // display | 120 | 240 | 360 | unlimited (v1.4.5)
    fullscreen: false,
    shortsMode: false, // ADMIN-ONLY 9:16 Shorts layout; never public
    reduceMotion: false,
    uiScale: 1,
    noFail: false,
    rate: 1,
    mirror: false,
    random: false,
    autoCheckUpdates: true,
    adminTestChannel: false, // opt-in prerelease (admin) updates
    binderDarkMode: false, // admin redesign dark variant; light default
    binderNoteShape: 'bar', // admin binder notes: bar (default) | diamond
    editorSnapMode: 'straight', // admin editor snap: straight | triplet | swing
    editorSwing: 0.66, // swing amount 0.5 straight .. 0.75 hard
    biasArtist: '', // chosen bias group/artist; '' = auto from bests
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
  // Rate mod steps (2.0, Clifton 2027-01-02): max raised 1.25x -> 2.00x.
  // 0.10 steps with the legacy 1.25 kept so old saves stay exact.
  const RATE_OPTIONS = [0.8, 0.9, 1, 1.1, 1.25, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2];
  const RATE_MIN = RATE_OPTIONS[0];
  const RATE_MAX = RATE_OPTIONS[RATE_OPTIONS.length - 1];
  // Clamp to [0.80, 2.00] and snap to the nearest offered step, so the
  // mods select always shows the exact rate that will play. Non-numeric
  // input falls back to 1.00x; old saves at/below 1.25 are unchanged.
  function sanitizeRate(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 1;
    const clamped = clamp(n, RATE_MIN, RATE_MAX);
    let best = RATE_OPTIONS[0];
    for (const opt of RATE_OPTIONS) {
      if (Math.abs(opt - clamped) < Math.abs(best - clamped)) best = opt;
    }
    return best;
  }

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

  /* Favourites + bias pick (2026-12-26). Favourites are beatmap
   * set keys (see setKeyFor in app.js), persisted beside scores —
   * not in settings, so a settings reset keeps them. The bias
   * group/artist lives in settings; '' means auto-derive from the
   * best performance (difficulty x accuracy, see
   * performanceValue below), not raw score. */
  function sanitizeBiasArtist(v) {
    if (typeof v !== 'string') return '';
    return v.trim().replace(/\s+/g, ' ').slice(0, 80);
  }
  function normalizeArtistKey(v) {
    return sanitizeBiasArtist(v).toLowerCase();
  }
  function isBiasArtist(artist, biasArtist) {
    const bias = normalizeArtistKey(biasArtist);
    return !!bias && normalizeArtistKey(artist) === bias;
  }
  function sanitizeFavourites(v) {
    if (!Array.isArray(v)) return [];
    const seen = new Set();
    const out = [];
    for (const key of v) {
      if (typeof key !== 'string' || !key || key.length > 400 || seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      if (out.length >= 5000) break;
    }
    return out;
  }
  function toggleFavourite(favourites, setKey) {
    const list = sanitizeFavourites(favourites);
    if (typeof setKey !== 'string' || !setKey) return list;
    return list.includes(setKey)
      ? list.filter(k => k !== setKey)
      : list.concat(setKey);
  }
  /* Beatmap set identity: difficulties of one song share title,
   * artist, creator and audio. This is the lobby grouping key and
   * the favourites key, so it lives here (not in the renderer) and
   * delete-all-levels uses exactly the same grouping the player
   * sees. Tutorials are always their own set. */
  function normalizeSetKeyPart(v) {
    return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }
  function beatmapSetKey(map) {
    if (!map) return '';
    if (map.source === 'tutorial') return 'tutorial:' + map.id;
    const a = map.audio || {};
    const audio = a.storedName || a.fileName || a.trackId || '';
    return [normalizeSetKeyPart(map.title), normalizeSetKeyPart(map.artist),
      normalizeSetKeyPart(map.creator), normalizeSetKeyPart(audio)].join('|');
  }
  /* Every custom map in a set, from the FULL library — not the
   * filtered lobby view, which may hide difficulties (search,
   * keys filter) that delete-all must still remove. Duplicate
   * copies of a difficulty share the key and are included. */
  function songSetMaps(customMaps, setKey) {
    if (!Array.isArray(customMaps) || !setKey) return [];
    return customMaps.filter(m => m && m.source !== 'tutorial' &&
      beatmapSetKey(m) === setKey);
  }
  /* Delete-all-levels: remove every map in the set and drop the
   * set's favourite entry (the song is gone; re-importing starts
   * unfavourited). Scores are deliberately untouched — orphan
   * bests are kept, matching single-level delete, so re-importing
   * the same maps restores them. Pure: inputs are not mutated. */
  function deleteSongSet(customMaps, favourites, setKey) {
    const removed = songSetMaps(customMaps, setKey);
    const removedIds = new Set(removed.map(m => m.id));
    return {
      removed,
      kept: (Array.isArray(customMaps) ? customMaps : [])
        .filter(m => !removedIds.has(m && m.id)),
      favourites: sanitizeFavourites(favourites).filter(k => k !== setKey)
    };
  }
  /* Daily Spotlight — MUST match the library's pick. The library
   * (bias-beat-library app.py daily_spotlight_row) rotates through
   * visible catalog rows ordered by id: index = ordinal(date) % N,
   * ordinal = Python date.toordinal() (0001-01-01 = 1). The client
   * fetches that pick from GET /api/daily-spotlight and matches it
   * to a local set; favourites/bias/scores NEVER influence it
   * (beta.33 bug: favouriting hijacked the spotlight). Offline
   * fallback mirrors the same rotation over the local binder,
   * sorted by set key so import order cannot move the pick. */
  function dateOrdinal(year, month, day) {
    // Days since 1970-01-01 (UTC) + Python ordinal of 1970-01-01.
    return Math.floor(Date.UTC(year, month - 1, day) / 86400000) + 719163;
  }
  function dailySpotlightIndex(year, month, day, count) {
    if (!(count > 0)) return -1;
    return dateOrdinal(year, month, day) % count;
  }
  /* sets: [{key, rep:{title,artist,creator,source}}]. Pool is
   * custom sets when any exist, else all sets (tutorials only
   * binder). Pure: favourites/bias are not inputs, by design. */
  function pickDailySpotlightSet(sets, year, month, day) {
    const list = (Array.isArray(sets) ? sets : []).filter(s => s && s.rep);
    if (!list.length) return null;
    const custom = list.filter(s => s.rep.source !== 'tutorial');
    const pool = (custom.length ? custom : list).slice()
      .sort((a, b) => String(a.key).localeCompare(String(b.key)));
    return pool[dailySpotlightIndex(year, month, day, pool.length)];
  }
  /* Match a library spotlight pick {title, artist, mapper_name} to
   * a local set: normalized title+artist, mapper as tiebreak
   * (mirrors the library's match_difficulty identity rules; a
   * single candidate matches even if the credit differs). */
  function matchSpotlightSet(sets, pick) {
    if (!pick || !pick.title) return null;
    const title = normalizeSetKeyPart(pick.title);
    const artist = normalizeSetKeyPart(pick.artist);
    const mapper = normalizeSetKeyPart(pick.mapper_name || pick.mapper);
    const candidates = (Array.isArray(sets) ? sets : []).filter(s =>
      s && s.rep && normalizeSetKeyPart(s.rep.title) === title &&
      normalizeSetKeyPart(s.rep.artist) === artist);
    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0];
    const byMapper = candidates.filter(s =>
      normalizeSetKeyPart(s.rep.creator) === mapper);
    const pool = (byMapper.length ? byMapper : candidates).slice()
      .sort((a, b) => String(a.key).localeCompare(String(b.key)));
    return pool[0];
  }
  /* Distinct artists in a map list, most-charted first — feeds the
   * bias picker. Case/space variants collapse to the first seen
   * spelling; count is difficulties, not sets. */
  function artistOptions(maps) {
    const byKey = new Map();
    for (const map of maps || []) {
      const name = sanitizeBiasArtist(map && map.artist);
      if (!name) continue;
      const key = name.toLowerCase();
      const hit = byKey.get(key);
      if (hit) hit.count++;
      else byKey.set(key, { name, count: 1 });
    }
    return [...byKey.values()].sort((a, b) =>
      b.count - a.count || a.name.localeCompare(b.name));
  }

  /* Best-stage performance value (2027-01-01). Raw score scales
   * with note count, so "highest score" really meant "longest /
   * densest chart" — a mediocre clear of a long easy chart beat a
   * great clear of a hard one, which is why Auto bias felt broken.
   * Value = rating * (accuracy/100)^8, with a small full-combo
   * bonus. The 8th power makes accuracy matter strongly at the
   * top end while difficulty still counts:
   *   ★3.80 at 88.00% (long easy, huge raw score) -> 1.37
   *   ★7.43 at 96.20%                            -> 5.45
   *   ★3.00 at 97.00% (S)                        -> 2.35
   *   ★7.00 at 96.00% (S)                        -> 5.05
   *   ★7.00 at 90.00%                            -> 3.01
   *   ★5.00 at 98.00%                            -> 4.25
   * Misses already cost accuracy (weight 0); the FC bonus only
   * separates an otherwise-equal no-miss clear. Only standard
   * plays count: 1.00x, no Mirror/Random, not a tutorial, not
   * an F/fail. No-fail counts (same as leaderboards: accuracy is
   * still earned, and a health fail never records a score). */
  function isStandardScore(score, map) {
    if (!score || typeof score !== 'object') return false;
    if (map && map.source === 'tutorial') return false;
    if (score.tutorial || score.failed) return false;
    if (String(score.grade || '').toUpperCase() === 'F') return false;
    const rate = Number(score.rate);
    if (Number.isFinite(rate) && Math.abs(rate - 1) > 0.0001) return false;
    const mods = score.mods || {};
    if (mods.mirror || mods.random) return false;
    return true;
  }
  function performanceValue(score, rating, map) {
    const r = Number(rating);
    const acc = Number(score && score.accuracy);
    if (!isStandardScore(score, map)) return null;
    if (!Number.isFinite(r) || r <= 0) return null;
    if (!Number.isFinite(acc) || acc <= 0) return null;
    let value = r * Math.pow(clamp(acc, 0, 100) / 100, 8);
    const misses = score.counts ? Number(score.counts.Miss) : NaN;
    if (misses === 0) value *= 1.02;
    return value;
  }
  /* entries: [{score, map, rating}] — rating joined by the caller
   * (renderer caches difficulty). Orphan scores (map deleted,
   * rating unknown) and non-standard plays are skipped, never
   * crash. Deterministic order: value, accuracy, rating, newer
   * date, then title/artist/difficulty/mapId so ties are stable
   * regardless of object iteration order. Returns the winning
   * entry with .value attached (copy), or null. */
  function comparePerformance(a, b) {
    return (b.value - a.value) ||
      ((Number(b.score.accuracy) || 0) - (Number(a.score.accuracy) || 0)) ||
      (b.rating - a.rating) ||
      String(b.score.date || '').localeCompare(String(a.score.date || '')) ||
      String(a.score.title || '').localeCompare(String(b.score.title || '')) ||
      String(a.score.artist || '').localeCompare(String(b.score.artist || '')) ||
      String(a.score.difficultyName || '').localeCompare(String(b.score.difficultyName || '')) ||
      String(a.score.mapId || '').localeCompare(String(b.score.mapId || ''));
  }
  function pickBestStage(entries) {
    const rated = [];
    for (const e of entries || []) {
      if (!e || !e.score) continue;
      const value = performanceValue(e.score, e.rating, e.map);
      if (value == null) continue;
      rated.push(Object.assign({}, e, { value }));
    }
    rated.sort(comparePerformance);
    return rated[0] || null;
  }
  /* Personal-best replacement for one map. A modded/rate play
   * must never overwrite a standard best (it would poison the
   * card grade, set best and auto bias); a standard play always
   * replaces a non-standard stored best. Same-class plays keep
   * the higher raw score (same chart, so raw is comparable). */
  function shouldReplaceBest(prev, result) {
    if (!result) return false;
    if (!prev) return true;
    const prevStd = isStandardScore(prev);
    const nextStd = isStandardScore(result);
    if (nextStd && !prevStd) return true;
    if (!nextStd && prevStd) return false;
    return Number(result.score) > Number(prev.score);
  }

  /* Backward compatible with v1.1 saves: missing fields get defaults,
   * every field is type-checked and clamped. */
  function mergeSettings(saved, appVersion, adminBuild) {
    const src = saved && typeof saved === 'object' ? saved : {};
    const out = Object.assign({}, DEFAULT_SETTINGS, src);
    out.scrollSpeed = num(src.scrollSpeed, DEFAULT_SETTINGS.scrollSpeed, 0.4, 2.8);
    out.offsetMs = Math.round(num(src.offsetMs, 0, -300, 300));
    out.musicVolume = num(src.musicVolume, DEFAULT_SETTINGS.musicVolume, 0, 1);
    out.sfxVolume = num(src.sfxVolume, DEFAULT_SETTINGS.sfxVolume, 0, 1);
    out.masterVolume = num(src.masterVolume, 1, 0, 1);
    // v1.1 preview used music volume; inherit it on upgrade.
    out.previewVolume = num(src.previewVolume, out.musicVolume, 0, 1);
    // Two built-ins: preserve a saved pop/creamy choice exactly;
    // unknown/legacy styles fall back to Stream Pop default.
    out.hitsoundStyle = hitsound.normalizeHitsoundStyle(src.hitsoundStyle);
    out.customHitsound = hitsound.sanitizeCustomHitsound(src.customHitsound);
    delete out.hitsoundStyleMigrated;
    delete out.hitsoundStyleMigratedV2;
    delete out.hitsoundStyleMigratedV3;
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
    // v1.7 Photocard Stage: an untouched pre-v1.7 Seoul Neon
    // default moves once to the A2 playfield look (wide bar notes,
    // glowing receptors, dark field). Any customized skin — colours,
    // shape, images, a saved custom skin — is kept exactly as-is,
    // and re-creating the old look afterwards sticks via the flag.
    if (src.photocardSkinMigrated !== true && !out.activeCustomSkinId &&
        skin.isLegacySeoulDefault(src.activeSkin)) {
      out.activeSkin = skin.presetSkin('seoul-neon');
      out.skin = 'seoul-neon';
    }
    out.photocardSkinMigrated = true;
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
    out.noteSize = num(src.noteSize, DEFAULT_SETTINGS.noteSize, 0.7, 2.6); // cap raised 2026-12-30: saved 1.45 (old max) keeps its value, base note grew so it renders larger
    out.laneWidthScale = num(src.laneWidthScale, 1, 0.75, 1.3);
    out.showFps = bool(src.showFps, false);
    out.fpsCap = FPS_CAP_OPTIONS.includes(String(src.fpsCap)) ? String(src.fpsCap) : 'display';
    out.fullscreen = bool(src.fullscreen, false);
    out.reduceMotion = bool(src.reduceMotion, false);
    out.uiScale = num(src.uiScale, 1, 0.85, 1.25);
    out.noFail = bool(src.noFail, false);
    out.rate = sanitizeRate(src.rate);
    out.mirror = bool(src.mirror, false);
    out.random = bool(src.random, false);
    out.autoCheckUpdates = bool(src.autoCheckUpdates, true);
    // Admin test channel: ADMIN BUILDS ONLY. In a public build
    // (adminBuild !== true, including callers that omit it) a
    // persisted/imported true — and a prerelease-looking version
    // string — is ignored and reset to off, so players can never
    // opt into prerelease (admin/Shorts) builds. In an admin
    // build with no explicit choice it defaults ON for a beta
    // version, so installing a test build never offers a
    // downgrade back to stable before the toggle is found; an
    // explicit off sticks and returns the install to stable
    // (see updateChannelConfig).
    out.adminTestChannel = adminBuild === true &&
      bool(src.adminTestChannel,
        String(appVersion || '').includes('-'));
    // Shorts portrait mode is ADMIN-ONLY (Clifton, 2026-12-26:
    // never release to public). Persisted state is honoured only
    // in an admin build with the admin channel on; everywhere
    // else it resets to off so returning to stable can't revive it.
    out.shortsMode = shortsFeatureEnabled(adminBuild, out.adminTestChannel) &&
      bool(src.shortsMode, false);
    out.binderDarkMode = bool(src.binderDarkMode, false);
    out.binderNoteShape = src.binderNoteShape === 'diamond' ? 'diamond' : 'bar';
    out.editorSnapMode = ['triplet', 'swing'].includes(src.editorSnapMode)
      ? src.editorSnapMode : 'straight';
    out.editorSwing = num(src.editorSwing, DEFAULT_SETTINGS.editorSwing, 0.5, 0.75);
    // 2.0 default look (admin-tested 2026-12-30, public from
    // v2.0.0): Photocard Binder is THE skin, not an option, in
    // every build. Other presets are no longer selectable and a
    // saved custom skin is no longer active; the saved-skin data
    // itself is kept dormant in settings (graceful migration: a
    // downgrade to v1.8.3 revives it, nothing is destroyed).
    // Maps, scores, favourites and other settings untouched.
    out.skin = 'photocard-binder';
    out.activeCustomSkinId = null;
    out.activeSkin = skin.presetSkin('photocard-binder');
    if (out.binderNoteShape === 'diamond') {
      out.activeSkin.noteShape = 'diamond';
      out.activeSkin.receptorStyle = 'diamond';
    }
    out.biasArtist = sanitizeBiasArtist(src.biasArtist);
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

  /* Auto-detect beat-grid phase / tempo from audio (editor
   * "Auto-detect"). samples: mono Float32Array (or plain array),
   * sampleRate Hz. Builds onset-strength envelopes (positive energy
   * flux in 5ms hops) in three flavours, mean-normalized:
   *  - broadband: differenced (hats/snares/vocal attacks) + raw
   *    energy (kick/body), weighted 1 : 1.5. Either alone misreads
   *    some songs (diff locks onto Hype Boy's offbeat hats, raw
   *    drifts on ANTIFRAGILE).
   *  - low: one-pole low-pass ~140Hz, then differenced. The diff
   *    sharpens the kick/808 attack (raw low energy smears across
   *    sustained 808s and peaks late). This is the downbeat/kick
   *    witness for the half-beat guard: broadband alone locked
   *    half a beat off on IVE – XOXZ (offbeat 808s, 333ms vs the
   *    true 20ms at 44.1kHz) and ILLIT – Magnetic, while the low
   *    envelope's argmax was within 10ms on every measured song.
   * Phase scoring combines both (broadband/mean + 1.5*low/mean,
   * low scored with a downbeat bonus at the best bar rotation),
   * then a guard compares kick strength at the winning phase vs
   * phase+half-beat: if the kick clearly prefers the half-beat
   * flip (>1.15x) the result flips; if the kick barely
   * distinguishes them the result is flagged ambiguous so the
   * editor can warn instead of silently landing offbeat. */
  function onsetEnvelope(samples, sampleRate) {
    const sr = Number(sampleRate) || 44100;
    if (!samples || samples.length < sr * 4) return null;
    const hop = Math.max(1, Math.round(sr * 5 / 1000));
    const hopMs = hop / sr * 1000; // actual frame duration (no drift)
    const frames = Math.floor(samples.length / hop);
    const onset = new Float32Array(frames);
    const low = new Float32Array(frames);
    let total = 0;
    for (const mode of ['diff', 'raw', 'lowdiff']) {
      const env = new Float32Array(frames);
      let prevEnergy = 0, prevSample = 0, lp = 0, prevLp = 0, sum = 0;
      const alpha = 1 - Math.exp(-2 * Math.PI * 140 / sr);
      for (let f = 0; f < frames; f++) {
        let energy = 0;
        const start = f * hop;
        for (let i = start; i < start + hop; i++) {
          let v;
          if (mode === 'diff') {
            v = samples[i] - prevSample;
            prevSample = samples[i];
          } else if (mode === 'lowdiff') {
            lp += alpha * (samples[i] - lp);
            v = lp - prevLp;
            prevLp = lp;
          } else {
            v = samples[i];
          }
          energy += v * v;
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
      const target = mode === 'lowdiff' ? low : onset;
      for (let f = 0; f < frames; f++) target[f] += env[f] * weight;
    }
    if (total <= 0) return null;
    // Distance-weighted (+-10ms) smoothing, precomputed once so grid
    // scoring is one lookup per beat: a plain max would tie across
    // the whole window and bias the winning phase early.
    const smooth = arr => {
      const out = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let s = 0;
        for (let j = -2; j <= 2; j++) {
          const v = arr[f + j];
          if (v) s += v * (1 - Math.abs(j) / 3);
        }
        out[f] = s;
      }
      return out;
    };
    return {
      onset, low, hopMs, durationMs: frames * hopMs,
      onsetSmooth: smooth(onset), lowSmooth: smooth(low)
    };
  }
  /* Mean onset strength landing on a beat grid (phaseMs + k*beatMs)
   * inside [startMs, endMs), with a small downbeat bonus every 4
   * beats. */
  function gridScore(env, beatMs, phaseMs, startMs, endMs) {
    const arr = env.onsetSmooth || env.onset;
    const hopMs = env.hopMs;
    let s = 0, beats = 0;
    const firstK = Math.ceil((startMs - phaseMs) / beatMs);
    for (let k = firstK; ; k++) {
      const t = phaseMs + k * beatMs;
      if (t >= endMs) break;
      if (t < startMs) continue;
      const best = arr[Math.round(t / hopMs)] || 0;
      s += best * (((k % 4) + 4) % 4 === 0 ? 1.25 : 1);
      beats++;
    }
    return beats ? s / beats : 0;
  }
  /* Kick/downbeat strength on a grid: low envelope with a stronger
   * downbeat bonus (1.8x on bar starts, 1.15x on beat 3), taking
   * the best of the 4 bar rotations — the song may not start on
   * beat 1, and a half-beat-shifted grid must not win just by
   * inheriting the true downbeats as its "beat 3"s. */
  function kickScore(env, beatMs, phaseMs, startMs, endMs) {
    const arr = env.lowSmooth || env.low;
    if (!arr) return 0;
    const hopMs = env.hopMs;
    const sums = [0, 0, 0, 0];
    let beats = 0;
    const firstK = Math.ceil((startMs - phaseMs) / beatMs);
    for (let k = firstK; ; k++) {
      const t = phaseMs + k * beatMs;
      if (t >= endMs) break;
      if (t < startMs) continue;
      sums[((k % 4) + 4) % 4] += arr[Math.round(t / hopMs)] || 0;
      beats++;
    }
    if (!beats) return 0;
    let best = 0;
    for (let rot = 0; rot < 4; rot++) {
      const s = (1.8 * sums[rot] + sums[(rot + 1) % 4] +
        1.15 * sums[(rot + 2) % 4] + sums[(rot + 3) % 4]) / beats;
      if (s > best) best = s;
    }
    return best;
  }
  const LOW_WEIGHT = 1.5;
  /* Combined broadband+kick phase search at one BPM. Returns the
   * winning phase with its score, confidence (score / mean score
   * over all phases; the combined score's mean is 1 + LOW_WEIGHT,
   * so >= ~2.8 is a clear grid), and the half-beat guard verdict. */
  function bestPhaseFor(env, bpm, startMs, endMs) {
    const beatMs = 60000 / bpm;
    const rows = [];
    let sumB = 0, sumL = 0;
    for (let p = 0; p < beatMs; p += env.hopMs) {
      const b = gridScore(env, beatMs, p, startMs, endMs);
      const l = kickScore(env, beatMs, p, startMs, endMs);
      rows.push({ p, b, l });
      sumB += b; sumL += l;
    }
    if (!rows.length) return null;
    const meanB = sumB / rows.length || 1;
    const meanL = sumL / rows.length || 1;
    const combined = (b, l) => b / meanB + LOW_WEIGHT * (l / meanL);
    let bestPhase = 0, bestScore = -1, sum = 0;
    for (const r of rows) {
      const s = combined(r.b, r.l);
      sum += s;
      if (s > bestScore) { bestScore = s; bestPhase = r.p; }
    }
    // Fine refine at 1ms steps around the coarse winner.
    for (let p = bestPhase - env.hopMs; p <= bestPhase + env.hopMs; p += 1) {
      const wrapped = ((p % beatMs) + beatMs) % beatMs;
      const s = combined(
        gridScore(env, beatMs, wrapped, startMs, endMs),
        kickScore(env, beatMs, wrapped, startMs, endMs));
      if (s > bestScore) { bestScore = s; bestPhase = wrapped; }
    }
    // Half-beat guard: does the kick actually live on this grid,
    // or on the offbeats?
    const kickHere = kickScore(env, beatMs, bestPhase, startMs, endMs);
    const halfPhase = (bestPhase + beatMs / 2) % beatMs;
    const kickHalf = kickScore(env, beatMs, halfPhase, startMs, endMs);
    const kickRatio = kickHere > 0 ? kickHalf / kickHere : 0;
    let flipped = false;
    if (kickRatio > 1.15) {
      bestPhase = halfPhase;
      flipped = true;
    }
    const mean = sum / rows.length;
    return {
      phaseMs: Math.round(bestPhase) % Math.round(beatMs),
      score: bestScore,
      confidence: mean > 0 ? Math.round(bestScore / mean * 100) / 100 : 0,
      // Kick barely distinguishes beat from offbeat (XOXZ measured
      // ~1.0): the editor warns and offers a one-click flip.
      ambiguous: !flipped && kickRatio > 0.88,
      flipped,
      kickRatio: Math.round(kickRatio * 100) / 100
    };
  }

  function detectBeatPhase(samples, sampleRate, bpm) {
    const env = onsetEnvelope(samples, sampleRate);
    if (!env) return null;
    const useBpm = Number(bpm) > 0 ? Number(bpm) : 120;
    const best = bestPhaseFor(env, useBpm, 0, env.durationMs);
    if (!best) return null;
    return {
      offsetMs: best.phaseMs, confidence: best.confidence,
      ambiguous: best.ambiguous, flipped: best.flipped,
      kickRatio: best.kickRatio
    };
  }

  /* Single-tempo BPM + phase detection (editor "Auto-detect" on a
   * fresh song — no BPM needs typing first). Searches 60-200 BPM
   * with the same combined broadband+kick score; a mild prior
   * prefers the 90-160 heartland (and the reference BPM when the
   * mapper already typed one) so half/double reads don't win on
   * grid strength alone. Returns {bpm, offsetMs, confidence,
   * margin, ambiguous, flipped, alternatives} or null. margin is
   * best/runner-up adjusted score excluding harmonics and +-2 BPM
   * neighbours; confidence is the phase confidence at the winning
   * BPM. A half-time read (85 for a 170 song) is musically valid —
   * the editor says so and the mapper can double it. */
  function detectTempoAndPhase(samples, sampleRate, opts) {
    const env = onsetEnvelope(samples, sampleRate);
    if (!env) return null;
    const o = opts || {};
    const referenceBpm = Number(o.referenceBpm) > 0 ? Number(o.referenceBpm) : 0;
    const endMs = env.durationMs;
    const candidates = [];
    for (let bpm = 60; bpm <= 200; bpm++) {
      const beatMs = 60000 / bpm;
      let sumB = 0, sumL = 0;
      const rows = [];
      for (let p = 0; p < beatMs; p += env.hopMs) {
        const b = gridScore(env, beatMs, p, 0, endMs);
        const l = kickScore(env, beatMs, p, 0, endMs);
        rows.push({ p, b, l });
        sumB += b; sumL += l;
      }
      const meanB = sumB / rows.length || 1;
      const meanL = sumL / rows.length || 1;
      let bestScore = -1, bestPhase = 0;
      for (const r of rows) {
        const s = r.b / meanB + LOW_WEIGHT * (r.l / meanL);
        if (s > bestScore) { bestScore = s; bestPhase = r.p; }
      }
      let prior = 1 - Math.min(0.18, Math.abs(Math.log2(bpm / 125)) * 0.10);
      if (referenceBpm) {
        const ratio = bpm / referenceBpm;
        prior *= 1 - Math.min(0.25, Math.abs(Math.log2(ratio)) * 0.12);
        if (Math.abs(ratio - 2) < 0.06 || Math.abs(ratio - 0.5) < 0.03) prior *= 0.82;
      }
      candidates.push({ bpm, phaseMs: bestPhase, score: bestScore, adjusted: bestScore * prior });
    }
    candidates.sort((a, b) => b.adjusted - a.adjusted);
    const winner = candidates[0];
    if (!winner || winner.score < (1 + LOW_WEIGHT) * 1.35) return null;
    const harmonic = ratio =>
      [0.5, 2 / 3, 0.75, 1.5, 2].some(h => Math.abs(ratio - h) < 0.04);
    const runnerUp = candidates.find(c =>
      Math.abs(c.bpm - winner.bpm) > 2 && !harmonic(c.bpm / winner.bpm));
    const refined = bestPhaseFor(env, winner.bpm, 0, endMs);
    return {
      bpm: winner.bpm,
      offsetMs: refined.phaseMs,
      confidence: refined.confidence,
      margin: runnerUp
        ? Math.round(winner.adjusted / runnerUp.adjusted * 100) / 100 : null,
      ambiguous: refined.ambiguous,
      flipped: refined.flipped,
      kickRatio: refined.kickRatio,
      alternatives: candidates.slice(1, 4).map(c => c.bpm)
    };
  }

  /* Parse a seek-to-time entry: "83", "83.5", "1:23", "1:23.4"
   * -> milliseconds, or null when it isn't a time. */
  function parseSeekTime(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return null;
    const m = s.match(/^(?:(\d+):([0-5]?\d(?:\.\d{1,3})?)|(\d+(?:\.\d{1,3})?))$/);
    if (!m) return null;
    const mins = m[1] ? Number(m[1]) : 0;
    const secs = Number(m[2] != null ? m[2] : m[3]);
    if (!m[1] && secs >= 600) return null; // bare number is seconds, sanity cap
    return Math.round((mins * 60 + secs) * 1000);
  }

  /* Tempo per segment (editor "Detect BPM changes"): split the song
   * into windows and find the BPM whose beat grid best explains the
   * onsets in each. Candidate BPMs are searched 70-200; a mild
   * preference for the chart's current BPM (and its half/double
   * equivalents being penalized) keeps octave errors down. Returns
   * [{startMs, endMs, bpm, phaseMs, confidence}] or null. */
  function analyzeTempoSegments(samples, sampleRate, opts) {
    const env = onsetEnvelope(samples, sampleRate);
    if (!env) return null;
    const o = opts || {};
    const windowMs = clamp(Number(o.windowMs) || 15000, 8000, 60000);
    const referenceBpm = Number(o.referenceBpm) > 0 ? Number(o.referenceBpm) : 120;
    const segments = [];
    for (let start = 0; start + windowMs * 0.6 <= env.durationMs; start += windowMs) {
      const end = Math.min(env.durationMs, start + windowMs);
      let best = null;
      for (let bpm = 70; bpm <= 200; bpm += 1) {
        // Coarse phase search at hop resolution for speed.
        const beatMs = 60000 / bpm;
        let bestScore = -1, bestPhase = 0, sum = 0, count = 0;
        for (let p = 0; p < beatMs; p += env.hopMs) {
          const s = gridScore(env, beatMs, p, start, end);
          sum += s; count++;
          if (s > bestScore) { bestScore = s; bestPhase = p; }
        }
        // Prefer tempos near the reference; penalize half/double
        // reads of it (they score well on any strong grid).
        const ratio = bpm / referenceBpm;
        let prior = 1 - Math.min(0.25, Math.abs(Math.log2(ratio)) * 0.12);
        if (Math.abs(ratio - 2) < 0.06 || Math.abs(ratio - 0.5) < 0.03) prior *= 0.82;
        const adjusted = bestScore * prior;
        if (!best || adjusted > best.adjusted) {
          best = {
            bpm, phaseMs: Math.round(bestPhase), score: bestScore,
            adjusted,
            confidence: count && sum > 0
              ? Math.round(bestScore / (sum / count) * 100) / 100 : 0
          };
        }
      }
      segments.push({
        startMs: Math.round(start), endMs: Math.round(end),
        bpm: best.bpm, phaseMs: best.phaseMs, confidence: best.confidence
      });
    }
    return segments.length ? segments : null;
  }

  /* From tempo segments, suggest at most one sustained tempo change:
   * a later run of >=2 windows agreeing on a BPM >4 away from the
   * opening tempo. Returns {timeMs, bpm, fromBpm} or null. The
   * suggested time is the first window of the new tempo, snapped to
   * that window's detected beat phase. Suggestion only — the editor
   * applies it as an undoable timing point the mapper can move. */
  function suggestTempoChange(segments) {
    if (!Array.isArray(segments) || segments.length < 3) return null;
    const opening = segments.slice(0, 2).map(s => s.bpm).sort((a, b) => a - b);
    const fromBpm = opening[Math.floor(opening.length / 2)];
    for (let i = 1; i + 1 < segments.length; i++) {
      const a = segments[i], b = segments[i + 1];
      if (Math.abs(a.bpm - b.bpm) > 2) continue;
      const bpm = Math.round((a.bpm + b.bpm) / 2);
      if (Math.abs(bpm - fromBpm) <= 4) continue;
      if (a.confidence < 1.4 || b.confidence < 1.4) continue;
      const beatMs = 60000 / bpm;
      const timeMs = Math.round(a.startMs +
        (((a.phaseMs - a.startMs) % beatMs) + beatMs) % beatMs);
      return { timeMs, bpm, fromBpm };
    }
    return null;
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

  /* Portrait / Shorts layout (9:16, designed at 1080x1920).
   * Safe areas follow TikTok/Reels/Shorts chrome: platform UI owns
   * roughly the top 7%, the bottom ~24% (caption, music, progress)
   * and a right-hand action rail in the lower half. Gameplay keeps
   * receptors, judgement and HUD inside the clear zone; the full
   * frame still renders (background art fills edge to edge), so a
   * window capture is a native 9:16 frame — no crop, no letterbox,
   * no upscale of a landscape render. Pure geometry so it is
   * unit-testable and shared by gameplay + touch hit-testing. */
  /* Admin-only gate for Shorts: build-time flag (stamped true
   * only by the admin workflow; false in every public build)
   * AND the admin test channel toggle on. Either off = feature
   * hidden and inactive, persisted shortsMode ignored. */
  function shortsFeatureEnabled(adminBuild, adminTestChannel) {
    return adminBuild === true && adminTestChannel === true;
  }
  /* Photocard Binder / Toploader Shelf redesign: admin-tested
   * Dec 2026, ungated for the public v2.0.0 release (Clifton
   * confirmed 2027-01-02, push Jan 7). It is the default look in
   * EVERY build now, no toggle; the adminBuild argument is kept
   * for call-site compatibility and ignored. Shorts keeps its
   * stricter admin-only gate above. */
  function adminRedesignEnabled(adminBuild) {
    return true;
  }
  const SHORTS_WIDTH = 1080;
  const SHORTS_HEIGHT = 1920;
  function isPortraitViewport(w, h) {
    return Number(w) > 0 && Number(h) > Number(w) * 1.15;
  }
  function portraitLayout(w, h, keys, laneWidthScale) {
    const W = Math.max(320, Number(w) || SHORTS_WIDTH);
    const H = Math.max(480, Number(h) || SHORTS_HEIGHT);
    const k = keys === 7 ? 7 : 4;
    const scale = clamp(Number(laneWidthScale) || 1, 0.75, 1.3);
    const safe = {
      top: Math.round(H * 0.07),          // platform header/search
      bottom: Math.round(H * 0.10),       // slim brand strip only; field fills the page
      rightRail: Math.round(W * 0.16),    // like/comment/share rail
      left: Math.round(W * 0.045)
    };
    /* Lanes are thumb-sized in portrait (much wider than landscape)
     * and the field is centred on the FRAME (lane centre = W/2 —
     * Clifton, 2026-12-29: it sat shifted up-left against the rail).
     * Centring + safe areas cap the width: the right edge stays
     * clear of the action rail and the left edge clear of the left
     * margin, so max width is twice the tighter side's room. */
    const maxFieldW = 2 * Math.min(W / 2 - safe.left,
      W - safe.rightRail - W / 2);
    const laneW = Math.min((k === 7 ? 118 : 196) * scale,
      Math.max(40, maxFieldW) / k);
    const fieldW = laneW * k;
    const fieldX = (W - fieldW) / 2;
    /* Vertically balanced inside the clear zone (below the platform
     * header, above the caption zone): the field box spans from
     * just under the header to just above the caption zone, so its
     * centre sits near the clear zone's centre instead of hugging
     * the top with a dead quarter underneath. Receptors, key labels
     * and the hit-error bar all stay above the caption zone. */
    const clearTop = safe.top;
    const clearBottom = H - safe.bottom;
    const fieldTop = Math.round(clearTop + H * 0.024);
    const fieldBottom = Math.round(clearBottom - H * 0.010);
    const receptorY = fieldBottom - 52;
    const judgementY = Math.round((fieldTop + receptorY) / 2);
    return { W, H, keys: k, safe, laneW, fieldW, fieldX, receptorY,
      fieldTop, fieldBottom,
      centerX: fieldX + fieldW / 2,
      centerY: (fieldTop + fieldBottom) / 2,
      hudTop: safe.top + Math.round(H * 0.02),
      judgementY,
      comboY: judgementY - Math.round(H * 0.045),
      hitErrorY: clearBottom - 8 };
  }
  /* Touch/pointer lane hit-test against a portraitLayout (or any
   * {fieldX, laneW, keys} geometry). -1 outside the field. */
  function laneFromPoint(x, layout) {
    if (!layout || !Number.isFinite(x)) return -1;
    const lane = Math.floor((x - layout.fieldX) / layout.laneW);
    return lane >= 0 && lane < layout.keys ? lane : -1;
  }

  /* Update channels (admin test channel, 2026-12-26).
   * Admin builds are GitHub prereleases versioned
   * <next-patch>-beta.<run> (e.g. 1.7.4-beta.42): greater than
   * the current stable, less than that patch's stable release,
   * and increasing per run, so ordering vs stable and future
   * public releases is plain semver. The prerelease component
   * must be "beta": electron-updater's GitHub provider only
   * treats alpha/beta as channels that may move between
   * prerelease and stable; a custom component (e.g. -admin.1)
   * would strand admin installs off future stable releases.
   * User-facing naming stays "Admin test channel".
   * - admin build + channel on: allowPrerelease, channel beta,
   *   no downgrade.
   * - otherwise (channel off, or ANY public build — adminBuild
   *   !== true, including callers that omit it): stable only,
   *   whatever the persisted toggle or version string says, so
   *   prereleases are impossible in public builds.
   *   allowDowngrade only when the running build is itself a
   *   prerelease, so turning the toggle off in an admin build
   *   returns that install to the latest stable instead of
   *   stranding it, while stable installs can never downgrade. */
  function updateChannelConfig(adminTestChannel, currentVersion, adminBuild) {
    if (adminBuild === true && adminTestChannel) {
      return { allowPrerelease: true, allowDowngrade: false, channel: 'beta' };
    }
    return { allowPrerelease: false,
      allowDowngrade: String(currentVersion || '').includes('-'),
      channel: 'latest' };
  }
  /* Which GitHub repo the updater reads. Admin test builds live
   * in the PRIVATE Cliftan/bias-beat-admin repo (2026-12-30:
   * prereleases on the public repo were publicly downloadable).
   * Only an admin build with the channel on points there, and
   * only with a token read locally on Clifton's PC (never baked
   * into any build). Channel off in an admin build points back
   * at the public repo so it can roll onto / return to stable.
   * Public builds return null: main.js leaves their baked-in
   * public feed completely untouched. */
  function updateFeedConfig(adminTestChannel, adminBuild, token) {
    if (adminBuild !== true) return null;
    if (adminTestChannel) {
      const feed = { provider: 'github', owner: 'Cliftan',
        repo: 'bias-beat-admin', private: true, channel: 'beta' };
      const t = String(token || '').trim();
      if (t) feed.token = t;
      return feed;
    }
    return { provider: 'github', owner: 'Cliftan',
      repo: 'bias-beat', channel: 'latest' };
  }
  /* Player-facing update error: never dump raw HttpError/stack
   * text into Settings (a latest.yml 404 mid-release showed a
   * wall of JSON). Classify into one short friendly line. */
  function friendlyUpdateError(err) {
    const raw = String((err && err.message) || err || '');
    if (/404|latest\.yml|beta\.yml|Cannot find|not found/i.test(raw)) {
      return 'Update check failed — a new version may still be publishing. Try again in a few minutes.';
    }
    if (/ENOTFOUND|ECONN|ETIMEDOUT|network|offline|getaddrinfo|socket/i.test(raw)) {
      return 'Update check failed — check your internet connection and try again.';
    }
    if (/403|429|rate limit/i.test(raw)) {
      return 'Update check failed — GitHub is rate-limiting checks right now. Try again later.';
    }
    return 'Update check failed — try again in a few minutes.';
  }
  function adminBuildVersion(baseVersion, runNumber) {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(baseVersion || ''));
    const run = Math.max(1, Math.floor(Number(runNumber) || 1));
    if (!m) return '0.0.1-beta.' + run;
    return m[1] + '.' + m[2] + '.' + (Number(m[3]) + 1) + '-beta.' + run;
  }

  return {
    JUDGEMENTS, HIT_WINDOW_MS, judge, accuracy, grade, clamp,
    hashString, mulberry32, sortNotes, validateChart, difficulty,
    snapTime, autoChart, applyMods, formatTime, uid,
    sanitizeTimingPoints, timingPointsFor, timingPointIndexAt, bpmAtTime,
    beatAtTime, timeAtBeat, snapTimeToGrid, gridLinesInRange,
    metronomeBeatsInRange, bpmRangeLabel, MAX_TIMING_POINTS,
    normalizeSnapOpts, swungFraction,
    sanitizeSvPoints, svPointsFor, buildSvTrack, svDistanceAt,
    svMultiplierAt, MAX_SV_POINTS, SV_MIN, SV_MAX,
    analyzeTempoSegments, suggestTempoChange,
    DEFAULT_SETTINGS, mergeSettings, calibrationOffset, duplicateBinds,
    effectivePositionMs, normalizeChartOffset, offsetFromTaps, detectBeatPhase,
    detectTempoAndPhase, parseSeekTime,
    previewPointMs, leadInMs, countInSchedule, countInDisplay,
    volumeHotkey, stepVolume,
    FPS_CAP_OPTIONS, fpsCapNeedsRestart, effectiveFpsCap, fpsCapLabel,
    updateChannelConfig, updateFeedConfig, adminBuildVersion, friendlyUpdateError,
    SHORTS_WIDTH, SHORTS_HEIGHT, isPortraitViewport, portraitLayout,
    shortsFeatureEnabled, adminRedesignEnabled,
    laneFromPoint,
    sanitizeBiasArtist, normalizeArtistKey, isBiasArtist,
    sanitizeFavourites, toggleFavourite, artistOptions,
    isStandardScore, performanceValue, pickBestStage, shouldReplaceBest,
    beatmapSetKey, songSetMaps, deleteSongSet,
    dateOrdinal, dailySpotlightIndex, pickDailySpotlightSet,
    matchSpotlightSet,
    SKIN_IDS, HITSOUND_STYLES, EFFECT_LEVELS, COUNTDOWN_OPTIONS, COUNT_IN_OPTIONS,
    RATE_OPTIONS, RATE_MIN, RATE_MAX, sanitizeRate
  };
});
