const { test } = require('node:test');
const assert = require('node:assert');
const logic = require('../src/core/logic.js');
const tracks = require('../src/core/tracks.js');
const tutorials = require('../src/core/tutorials.js');

test('judgement windows', () => {
  assert.equal(logic.judge(0).name, 'Marvelous');
  assert.equal(logic.judge(25).name, 'Marvelous');
  assert.equal(logic.judge(-26).name, 'Perfect');
  assert.equal(logic.judge(50).name, 'Perfect');
  assert.equal(logic.judge(100).name, 'Great');
  assert.equal(logic.judge(150).name, 'Good');
  assert.equal(logic.judge(200).name, 'Bad');
  assert.equal(logic.judge(201).name, 'Miss');
});

test('accuracy and grade', () => {
  assert.equal(logic.accuracy({ Marvelous: 10 }), 100);
  assert.ok(Math.abs(logic.accuracy({ Marvelous: 5, Miss: 5 }) - 50) < 0.001);
  assert.equal(logic.grade(99, 0), 'SS');
  assert.equal(logic.grade(99, 1), 'S');
  assert.equal(logic.grade(96, 3), 'S');
  assert.equal(logic.grade(91, 3), 'A');
  assert.equal(logic.grade(65, 9), 'D');
});

test('chart validation catches overlaps and bad lanes', () => {
  const good = { keys: 4, bpm: 120, notes: [
    { time: 0, lane: 0 }, { time: 500, lane: 1, endTime: 1000 }, { time: 1500, lane: 1 }] };
  assert.deepEqual(logic.validateChart(good), []);
  const overlap = { keys: 4, bpm: 120, notes: [
    { time: 0, lane: 0, endTime: 1000 }, { time: 500, lane: 0 }] };
  assert.ok(logic.validateChart(overlap).length > 0);
  const dup = { keys: 4, bpm: 120, notes: [{ time: 0, lane: 0 }, { time: 0, lane: 0 }] };
  assert.ok(logic.validateChart(dup).length > 0);
  const badLane = { keys: 4, bpm: 120, notes: [{ time: 0, lane: 4 }] };
  assert.ok(logic.validateChart(badLane).length > 0);
  const badHold = { keys: 4, bpm: 120, notes: [{ time: 500, lane: 0, endTime: 500 }] };
  assert.ok(logic.validateChart(badHold).length > 0);
});

test('autoChart is deterministic, valid, on the beat grid', () => {
  const opts = { bpm: 140, offsetMs: 0, durationMs: 60000, keys: 4, density: 0.65, seed: 42 };
  const a = logic.autoChart(opts);
  const b = logic.autoChart(opts);
  assert.deepEqual(a, b);
  assert.ok(a.length > 80, 'expected a dense chart, got ' + a.length);
  assert.deepEqual(logic.validateChart({ keys: 4, bpm: 140, notes: a }), []);
  const stepMs = 60000 / 140 / 4;
  for (const n of a) {
    assert.ok(Math.abs(n.time / stepMs - Math.round(n.time / stepMs)) < 0.02,
      'note off grid at ' + n.time);
  }
  // No impossible same-lane jacks.
  const byLane = {};
  for (const n of a) { (byLane[n.lane] = byLane[n.lane] || []).push(n); }
  for (const notes of Object.values(byLane)) {
    for (let i = 1; i < notes.length; i++) {
      assert.ok(notes[i].time - notes[i - 1].time >= 140, 'same-lane gap too small');
    }
  }
});

test('autoChart 7K and low density', () => {
  const notes = logic.autoChart({ bpm: 96, durationMs: 60000, keys: 7, density: 0.25, seed: 7 });
  assert.ok(notes.length > 10);
  assert.ok(notes.every(n => n.lane >= 0 && n.lane < 7));
  assert.deepEqual(logic.validateChart({ keys: 7, bpm: 96, notes }), []);
});

test('default stages are only the 3 tutorials (no Stage Team built-ins)', () => {
  assert.equal(tracks.builtinMaps, undefined);
  assert.equal(tracks.TRACKS, undefined);
  const maps = tutorials.tutorialMaps();
  assert.equal(maps.length, 3);
  assert.deepEqual(maps.map(m => m.id), ['tutorial-1', 'tutorial-2', 'tutorial-3']);
  for (const map of maps) {
    assert.equal(map.source, 'tutorial');
    assert.notEqual(map.creator, 'Stage Team');
    assert.deepEqual(logic.validateChart(map), [], map.title + ' valid');
    assert.ok(map.notes.every(n => n.time < map.durationMs), map.title + ' notes within song');
  }
  // Legacy built-in track ids resolve to null (callers fall back to a
  // tutorial track so old remixes still play).
  assert.equal(tracks.trackById('neon-comeback'), null);
});


test('procedural music events land on 16th grid and cover drums/bass/melody', () => {
  for (const track of tutorials.TUTORIAL_TRACKS) {
    const events = tracks.musicEvents(track, 0, tracks.durationMs(track));
    const types = new Set(events.map(e => e.type));
    for (const t of ['kick', 'hat', 'bass', 'melody', 'pad']) assert.ok(types.has(t), track.title + ' has ' + t);
    const stepMs = 60000 / track.bpm / 4;
    for (const e of events) {
      assert.ok(Math.abs(e.timeMs / stepMs - Math.round(e.timeMs / stepMs)) < 0.001);
    }
  }
});

test('mods permute lanes without breaking holds', () => {
  const notes = [{ time: 0, lane: 0, endTime: 500 }, { time: 1000, lane: 3 }];
  const mirrored = logic.applyMods(notes, 4, { mirror: true });
  assert.equal(mirrored[0].lane, 3);
  assert.equal(mirrored[0].endTime, 500);
  const random = logic.applyMods(notes, 4, { random: true, randomSeed: 9 });
  assert.deepEqual(logic.validateChart({ keys: 4, bpm: 120, notes: random }), []);
});

test('snapTime and settings merge', () => {
  assert.equal(logic.snapTime(510, 120, 0, 2), 500);
  assert.equal(logic.snapTime(260, 120, 10, 4), 260);
  const s = logic.mergeSettings({ scrollSpeed: 99, keybinds4: ['KeyA'] });
  assert.equal(s.scrollSpeed, 2.8);
  assert.deepEqual(s.keybinds4, logic.DEFAULT_SETTINGS.keybinds4);
  assert.deepEqual(s.keybinds7, ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL']);
});

test('difficulty rating increases with density', () => {
  const sparse = { keys: 4, bpm: 120, durationMs: 60000, notes: logic.autoChart({ bpm: 120, durationMs: 60000, keys: 4, density: 0.2, seed: 1 }) };
  const dense = { keys: 4, bpm: 120, durationMs: 60000, notes: logic.autoChart({ bpm: 120, durationMs: 60000, keys: 4, density: 0.85, seed: 1 }) };
  assert.ok(logic.difficulty(dense).rating > logic.difficulty(sparse).rating);
});

test('standardized difficulty formula fixture (must match library _rating)', () => {
  // Same fixture + expected value as bias-beat-library test_rating_fixture.
  const notes = [];
  for (let i = 0; i < 200; i++) {
    const n = { time: 1000 + i * 250, lane: i % 4 };
    if (i % 5 === 0) n.endTime = n.time + 400;
    notes.push(n);
    if (i % 10 === 0) notes.push({ time: 1000 + i * 250, lane: (i + 1) % 4 });
  }
  // durationMs must NOT affect rating (span is first-to-last note).
  assert.equal(logic.difficulty({ notes, durationMs: 999999 }).rating, 5.01);
  assert.equal(logic.difficulty({ notes, durationMs: 1000 }).rating, 5.01);
  const sparse = [];
  for (let i = 0; i < 60; i++) sparse.push({ time: i * 1000, lane: i % 4 });
  assert.equal(logic.difficulty({ notes: sparse }).rating, 1.12);
});


test('settings v1.2: defaults preserve v1.1 behaviour', () => {
  const s = logic.mergeSettings(null);
  assert.equal(s.scrollSpeed, 1.15);
  assert.equal(s.offsetMs, 0);
  assert.equal(s.musicVolume, 0.8);
  assert.equal(s.masterVolume, 1);
  assert.equal(s.previewVolume, 0.8);
  assert.equal(s.effects, 'low');
  assert.equal(s.countdownMs, 1800);
  assert.equal(s.hitsoundStyle, 'pop');
  assert.equal(s.autoCheckUpdates, true);
  assert.equal(s.pauseKey, 'Escape');
  assert.equal(s.restartKey, 'Backquote');
});

test('settings merge: v1.1 save upgrades, everything clamped/validated', () => {
  const v11 = { scrollSpeed: 1.6, offsetMs: -40, musicVolume: 0.3, sfxVolume: 0.2,
    skin: 'mint-stage', bgDim: 0.5, judgementY: 0.5, noFail: true, rate: 1.1,
    mirror: true, random: false, keybinds4: ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
    keybinds7: ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyJ', 'KeyK', 'KeyL'] };
  const s = logic.mergeSettings(v11);
  assert.equal(s.scrollSpeed, 1.6);
  assert.equal(s.offsetMs, -40);
  assert.equal(s.previewVolume, 0.3, 'preview inherits v1.1 music volume');
  assert.equal(s.skin, 'photocard-binder', '2.0: Binder is the skin in every build');
  assert.deepEqual(s.keybinds4, v11.keybinds4);
  const bad = logic.mergeSettings({ scrollSpeed: 99, offsetMs: -999, musicVolume: 5,
    masterVolume: -1, bgBlur: 99, noteSize: 9, laneWidthScale: 0, uiScale: 3,
    comboSize: 0, judgementSize: 99, laneCover: 2, countdownMs: 1234,
    effects: 'ultra', hitsoundStyle: 'airhorn', skin: 'nope',
    showCombo: 'yes', muteOnBlur: 1, pauseKey: 'bad key!', keybinds4: ['KeyA'],
    keybinds7: ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyJ', 'KeyK', 'KeyL'] });
  assert.equal(bad.scrollSpeed, 2.8);
  assert.equal(bad.offsetMs, -300);
  assert.equal(bad.musicVolume, 1);
  assert.equal(bad.masterVolume, 0);
  assert.equal(bad.bgBlur, 16);
  assert.equal(bad.noteSize, 2.6);
  assert.equal(logic.mergeSettings({ noteSize: 1.45 }).noteSize, 1.45, "saved old-max value preserved");
  assert.equal(logic.mergeSettings({}).noteSize, 1.45, "default at old max");
  assert.equal(bad.laneWidthScale, 0.75);
  assert.equal(bad.uiScale, 1.25);
  assert.equal(bad.comboSize, 0.6);
  assert.equal(bad.judgementSize, 1.8);
  assert.equal(bad.laneCover, 0.65);
  assert.equal(bad.countdownMs, 1800);
  assert.equal(bad.effects, 'low');
  assert.equal(bad.hitsoundStyle, 'pop');
  assert.equal(bad.skin, 'photocard-binder');
  assert.equal(bad.showCombo, true);
  assert.equal(bad.muteOnBlur, false);
  assert.equal(bad.pauseKey, 'Escape');
  assert.deepEqual(bad.keybinds4, logic.DEFAULT_SETTINGS.keybinds4);
  assert.equal(logic.mergeSettings({ countdownMs: 0 }).countdownMs, 0);
  assert.equal(logic.mergeSettings('garbage').scrollSpeed, 1.15);
});

test('rate mod: 0.80x-2.00x steps, clamp/snap, old saves preserved', () => {
  assert.deepEqual(logic.RATE_OPTIONS,
    [0.8, 0.9, 1, 1.1, 1.25, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]);
  assert.equal(logic.RATE_MIN, 0.8);
  assert.equal(logic.RATE_MAX, 2);
  assert.equal(logic.sanitizeRate(2), 2);
  assert.equal(logic.sanitizeRate(99), 2, 'clamps to 2.00x max');
  assert.equal(logic.sanitizeRate(0.1), 0.8, 'clamps to 0.80x min');
  assert.equal(logic.sanitizeRate(1.25), 1.25, 'legacy max stays exact');
  assert.equal(logic.sanitizeRate(1.1), 1.1);
  assert.equal(logic.sanitizeRate(1.44), 1.4, 'snaps to nearest step');
  assert.equal(logic.sanitizeRate(1.46), 1.5);
  assert.equal(logic.sanitizeRate('2'), 2);
  assert.equal(logic.sanitizeRate('garbage'), 1);
  assert.equal(logic.sanitizeRate(undefined), 1);
  assert.equal(logic.mergeSettings({ rate: 2 }).rate, 2);
  assert.equal(logic.mergeSettings({ rate: 1.25 }).rate, 1.25);
  assert.equal(logic.mergeSettings({ rate: 5 }).rate, 2);
  // Standard-play rule unchanged: only 1.00x counts.
  assert.equal(logic.isStandardScore({ rate: 1, grade: 'S', mods: {} }), true);
  assert.equal(logic.isStandardScore({ rate: 2, grade: 'S', mods: {} }), false);
  assert.equal(logic.isStandardScore({ rate: 1.25, grade: 'S', mods: {} }), false);
  // Latency compensation scales with rate at 2.00x too.
  assert.equal(logic.effectivePositionMs(10160, 80, 0, 2) - 10000, 0);
});

test('calibrationOffset: median error -> suggested offset', () => {
  assert.deepEqual(logic.calibrationOffset([70, 80, 90], 0),
    { medianErrorMs: 80, residualMs: 80, suggestedOffsetMs: -80, taps: 3 });
  assert.deepEqual(logic.calibrationOffset([10, 20, 30, 40], 100),
    { medianErrorMs: 25, residualMs: 25, suggestedOffsetMs: 75, taps: 4 });
  // Outliers beyond +/-300ms are dropped.
  assert.equal(logic.calibrationOffset([80, 82, 9999], 0).taps, 2);
  assert.deepEqual(logic.calibrationOffset([], -50),
    { medianErrorMs: 0, residualMs: 0, suggestedOffsetMs: -50, taps: 0 });
  // Suggestion clamps to the offset range.
  assert.equal(logic.calibrationOffset([300, 300], -200).suggestedOffsetMs, -300);
});

test('duplicateBinds flags same-set duplicates only', () => {
  const ok = logic.mergeSettings(null); // 4K and 7K share D/F/J/K on purpose
  assert.deepEqual(logic.duplicateBinds(ok), []);
  const dup = logic.mergeSettings({ keybinds4: ['KeyD', 'KeyD', 'KeyJ', 'KeyK'] });
  assert.deepEqual(logic.duplicateBinds(dup), ['KeyD']);
  const dup2 = logic.mergeSettings({ pauseKey: 'KeyP', restartKey: 'KeyP' });
  assert.deepEqual(logic.duplicateBinds(dup2), ['KeyP']);
});

test('effectivePositionMs: output latency compensation sign', () => {
  // Note at t=10000, output latency 80ms: player hears the beat when
  // the raw audio clock reads 10080 and taps then -> error 0.
  assert.equal(logic.effectivePositionMs(10080, 80, 0, 1) - 10000, 0);
  // Rate scales song-ms elapsed during the latency window.
  assert.equal(logic.effectivePositionMs(10100, 80, 0, 1.25) - 10000, 0);
  // Positive user offset makes a tap count as later (fixes EARLY hits);
  // negative counts as earlier (fixes LATE hits).
  assert.equal(logic.effectivePositionMs(10000, 0, 30, 1) - 10000, 30);
  assert.equal(logic.effectivePositionMs(10000, 0, -30, 1) - 10000, -30);
  // Latency is clamped to a sane range.
  assert.equal(logic.effectivePositionMs(10000, 9999, 0, 1), 9500);
  assert.equal(logic.effectivePositionMs(10000, -50, 0, 1), 10000);
});

test('calibration + latency: no double compensation', () => {
  // Taps land +80ms purely from output latency: offset stays put,
  // because effectivePositionMs already compensates the latency.
  const pure = logic.calibrationOffset([78, 80, 82, 80], 0, 80);
  assert.equal(pure.residualMs, 0);
  assert.equal(pure.suggestedOffsetMs, 0);
  // Extra +30ms input delay on top: suggested offset -30, and a tap
  // at raw clock t+110 then judges exactly on the note at t.
  const extra = logic.calibrationOffset([108, 110, 112, 110], 0, 80);
  assert.equal(extra.suggestedOffsetMs, -30);
  assert.equal(logic.effectivePositionMs(10110, 80, extra.suggestedOffsetMs, 1) - 10000, 0);
  // Without latency info the old behaviour is preserved.
  assert.equal(logic.calibrationOffset([80, 80], 0).suggestedOffsetMs, -80);
});

test('normalizeChartOffset: whole-beat phase preserved', () => {
  assert.equal(logic.normalizeChartOffset(366, 118), 366); // LOVE DIVE, beat 508ms
  assert.equal(logic.normalizeChartOffset(-253, 105), 318); // ANTIFRAGILE, beat 571ms
  assert.equal(logic.normalizeChartOffset(285, 157), 285);
  assert.equal(logic.normalizeChartOffset(0, 120), 0);
  assert.equal(logic.normalizeChartOffset(1500, 120), 0); // 3 beats
  assert.equal(logic.normalizeChartOffset(-100, 120), 400);
});

test('previewPointMs: highlight section beats intro/verse, density breaks ties', () => {
  const notes = [];
  for (let t = 60000; t < 75000; t += 250) notes.push({ time: t, lane: 0 });
  const map = { durationMs: 180000, notes, sections: [
    { time: 0, label: 'Intro' }, { time: 15000, label: 'Verse' },
    { time: 45000, label: 'Pre-Chorus' }, { time: 60000, label: 'Chorus' },
    { time: 120000, label: 'Bridge' }, { time: 150000, label: 'Final Chorus' }] };
  // Final Chorus label wins despite the first chorus being denser.
  assert.deepEqual(logic.previewPointMs(map), { startMs: 150000, label: 'Final Chorus' });
  const noFinal = { ...map, sections: map.sections.slice(0, 5) };
  assert.equal(logic.previewPointMs(noFinal).startMs, 60000);
  // No highlight sections: 25% in, leaving room for the clip.
  assert.deepEqual(logic.previewPointMs({ durationMs: 180000, notes: [], sections: [] }),
    { startMs: 45000, label: 'Preview' });
  assert.equal(logic.previewPointMs({ durationMs: 10000, notes: [], sections: [] }).startMs, 0);
  // A chorus too close to the end to preview is skipped.
  const late = { durationMs: 70000, notes: [], sections: [{ time: 65000, label: 'Chorus' }] };
  assert.equal(logic.previewPointMs(late).label, 'Preview');
});

test('leadInMs: first note readable even with countdown skipped', () => {
  // First note at 300ms, default scroll: approach ~1652ms, so the
  // stage must start ~1.22s before song time 0.
  const lead = logic.leadInMs({ countdownMs: 0, firstNoteMs: 300, scrollSpeed: 1.15 });
  assert.ok(lead >= 1200 && lead <= 1300, 'lead ' + lead);
  assert.ok(300 + lead <= 1900 / 1.15, 'first note inside approach window at stage start');
  // Late first note: countdown setting rules, with a 650ms floor.
  assert.equal(logic.leadInMs({ countdownMs: 1800, firstNoteMs: 8000, scrollSpeed: 1.15 }), 1800);
  assert.equal(logic.leadInMs({ countdownMs: 0, firstNoteMs: 8000, scrollSpeed: 1.15 }), 650);
  // Slow scroll speed is capped, fast scroll needs less lead-in.
  assert.equal(logic.leadInMs({ countdownMs: 0, firstNoteMs: 0, scrollSpeed: 0.4 }), 3200);
  assert.ok(logic.leadInMs({ countdownMs: 0, firstNoteMs: 0, scrollSpeed: 2.8 }) < 900);
});

test('volume hotkeys: mapping, reserved binds, clamping', () => {
  assert.deepEqual(logic.volumeHotkey('BracketLeft', []), { kind: 'music', delta: -0.05 });
  assert.deepEqual(logic.volumeHotkey('BracketRight', []), { kind: 'music', delta: 0.05 });
  assert.deepEqual(logic.volumeHotkey('Semicolon', []), { kind: 'sfx', delta: -0.05 });
  assert.deepEqual(logic.volumeHotkey('Quote', []), { kind: 'sfx', delta: 0.05 });
  assert.equal(logic.volumeHotkey('KeyD', []), null);
  // A lane/pause/restart bind on the same code wins over volume.
  assert.equal(logic.volumeHotkey('BracketLeft', ['BracketLeft']), null);
  assert.equal(logic.stepVolume(0.8, 0.05), 0.85);
  assert.equal(logic.stepVolume(0.98, 0.05), 1);
  assert.equal(logic.stepVolume(0.02, -0.05), 0);
  assert.equal(logic.stepVolume(NaN, 0.05), 0.05);
});

test('fps cap: merge validation, restart boundary, effective cap', () => {
  assert.equal(logic.mergeSettings(null).fpsCap, 'display');
  assert.equal(logic.mergeSettings({ fpsCap: '360' }).fpsCap, '360');
  assert.equal(logic.mergeSettings({ fpsCap: 240 }).fpsCap, '240');
  assert.equal(logic.mergeSettings({ fpsCap: 'unlimited' }).fpsCap, 'unlimited');
  assert.equal(logic.mergeSettings({ fpsCap: '9000' }).fpsCap, 'display');
  assert.equal(logic.mergeSettings({ fpsCap: 'garbage' }).fpsCap, 'display');
  // Restart only when crossing display <-> uncapped.
  assert.equal(logic.fpsCapNeedsRestart('240', 'display'), true);
  assert.equal(logic.fpsCapNeedsRestart('display', '240'), true);
  assert.equal(logic.fpsCapNeedsRestart('360', '240'), false);
  assert.equal(logic.fpsCapNeedsRestart('unlimited', '120'), false);
  assert.equal(logic.fpsCapNeedsRestart('display', 'display'), false);
  // Effective pacing cap before any restart.
  assert.equal(logic.effectiveFpsCap('240', 'display'), 'display');
  assert.equal(logic.effectiveFpsCap('display', '240'), '240');
  assert.equal(logic.effectiveFpsCap('360', '240'), '360');
  assert.equal(logic.effectiveFpsCap('unlimited', 'unlimited'), 'unlimited');
  assert.equal(logic.fpsCapLabel('display'), 'Display (vsync)');
  assert.equal(logic.fpsCapLabel('240'), '240 FPS');
});

test('offsetFromTaps: phase, BPM estimate, wrap-around, too few taps', () => {
  // 120 BPM (500ms beats), first beat at 268ms, slight human jitter.
  const taps = [268, 770, 1265, 1771, 2266, 2769];
  const r = logic.offsetFromTaps(taps, 120);
  assert.ok(Math.abs(r.offsetMs - 268) <= 4, 'phase ' + r.offsetMs);
  assert.equal(r.consistent, true);
  assert.ok(Math.abs(r.bpm - 120) < 1, 'bpm ' + r.bpm);
  // Phase near 0: taps straddle the wrap, must not average to ~250.
  const wrap = logic.offsetFromTaps([495, 1002, 1498, 2001, 2497], 120);
  assert.ok(wrap.offsetMs <= 8 || wrap.offsetMs >= 492, 'wrap phase ' + wrap.offsetMs);
  assert.equal(logic.offsetFromTaps([0, 500, 1000], 120), null);
  // Inconsistent intervals: phase still returned, no BPM claim.
  const messy = logic.offsetFromTaps([100, 700, 1150, 1900, 2300], 120);
  assert.equal(messy.consistent, false);
  assert.equal(messy.bpm, null);
});

test('detectBeatPhase: finds grid phase of a click track', () => {
  const sr = 44100, bpm = 100, beatMs = 600, phase = 268;
  const dur = 30, samples = new Float32Array(sr * dur);
  for (let t = phase; t < dur * 1000; t += beatMs) {
    const start = Math.round(t / 1000 * sr);
    const bar = Math.round((t - phase) / beatMs) % 4 === 0;
    for (let i = 0; i < sr * 0.03 && start + i < samples.length; i++) {
      samples[start + i] += (bar ? 0.9 : 0.6) * Math.sin(i / sr * 2 * Math.PI * 180) *
        Math.exp(-i / (sr * 0.008));
    }
  }
  const r = logic.detectBeatPhase(samples, sr, bpm);
  assert.ok(r, 'result');
  assert.ok(Math.abs(r.offsetMs - phase) <= 15, 'phase ' + r.offsetMs + ' vs ' + phase);
  assert.ok(r.confidence > 1.3, 'confidence ' + r.confidence);
  assert.equal(logic.detectBeatPhase(new Float32Array(sr), sr, bpm), null, 'too short');
  assert.equal(logic.detectBeatPhase(new Float32Array(sr * 10), sr, bpm), null, 'silence');
});

/* Synthetic song: pitch-drop kick on every beat, high-passed
 * noise clap on every offbeat — the XOXZ/Magnetic trap where
 * broadband-only detection locks half a beat off. Amplitudes match
 * the measured real-song balance (clap wins broadband, kick wins
 * the low band). */
function offbeatTrapTrack(sr, bpm, phase, durSec) {
  const beatMs = 60000 / bpm;
  const samples = new Float32Array(sr * durSec);
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 * 2 - 1;
  };
  for (let t = phase; t < durSec * 1000; t += beatMs) {
    let start = Math.round(t / 1000 * sr), ph = 0;
    for (let i = 0; i < sr * 0.12 && start + i < samples.length; i++) {
      const f = 55 + 85 * Math.exp(-i / (sr * 0.02));
      ph += 2 * Math.PI * f / sr;
      samples[start + i] += 0.95 * Math.sin(ph) * Math.exp(-i / (sr * 0.055));
    }
    start = Math.round((t + beatMs / 2) / 1000 * sr);
    let prev = 0;
    for (let i = 0; i < sr * 0.06 && start + i < samples.length; i++) {
      const n = rnd(), hp = n - prev;
      prev = n;
      samples[start + i] += 0.38 * hp * Math.exp(-i / (sr * 0.014));
    }
  }
  return samples;
}

test('detectBeatPhase: half-beat guard beats the offbeat-clap trap', () => {
  const sr = 44100, bpm = 98, phase = 20;
  const samples = offbeatTrapTrack(sr, bpm, phase, 60);
  const r = logic.detectBeatPhase(samples, sr, bpm);
  assert.ok(r, 'result');
  const beatMs = 60000 / bpm;
  const err = Math.abs(((r.offsetMs - phase + beatMs / 2) % beatMs + beatMs) % beatMs - beatMs / 2);
  assert.ok(err <= 20, 'phase ' + r.offsetMs + ' vs ' + phase + ' (err ' + err + ')');
});

test('detectTempoAndPhase: finds BPM + offset with no BPM given', () => {
  const sr = 44100;
  for (const [bpm, phase] of [[98, 20], [131, 290], [100, 268]]) {
    const samples = offbeatTrapTrack(sr, bpm, phase, 60);
    const r = logic.detectTempoAndPhase(samples, sr, { referenceBpm: 120 });
    assert.ok(r, 'result for ' + bpm);
    assert.equal(r.bpm, bpm, 'bpm ' + r.bpm + ' vs ' + bpm);
    const beatMs = 60000 / bpm;
    const err = Math.abs(((r.offsetMs - phase + beatMs / 2) % beatMs + beatMs) % beatMs - beatMs / 2);
    assert.ok(err <= 20, 'phase ' + r.offsetMs + ' vs ' + phase);
    assert.ok(r.confidence > 1.5, 'confidence ' + r.confidence);
    assert.ok(r.margin == null || r.margin > 1, 'margin ' + r.margin);
  }
  assert.equal(logic.detectTempoAndPhase(new Float32Array(sr * 10), sr), null, 'silence');
});

test('parseSeekTime: seconds and m:ss forms', () => {
  assert.equal(logic.parseSeekTime('83'), 83000);
  assert.equal(logic.parseSeekTime('83.5'), 83500);
  assert.equal(logic.parseSeekTime('1:23'), 83000);
  assert.equal(logic.parseSeekTime('1:23.4'), 83400);
  assert.equal(logic.parseSeekTime('0:34.31'), 34310);
  assert.equal(logic.parseSeekTime(' 2:00 '), 120000);
  assert.equal(logic.parseSeekTime(''), null);
  assert.equal(logic.parseSeekTime('abc'), null);
  assert.equal(logic.parseSeekTime('1:75'), null);
  assert.equal(logic.parseSeekTime('-5'), null);
});

test('admin test channel: admin-build only, defaults, config, ordering', () => {
  // Public build (adminBuild false OR omitted): always off. A
  // persisted/imported true and a beta-looking version are both
  // ignored/reset — players cannot opt into prereleases.
  assert.equal(logic.mergeSettings(null).adminTestChannel, false);
  assert.equal(logic.mergeSettings(null, '1.7.3').adminTestChannel, false);
  assert.equal(logic.mergeSettings(null, '1.7.3', false).adminTestChannel, false);
  assert.equal(logic.mergeSettings({ adminTestChannel: true }, '1.7.3', false).adminTestChannel, false);
  assert.equal(logic.mergeSettings({ adminTestChannel: true }, '1.7.4-beta.42', false).adminTestChannel, false);
  assert.equal(logic.mergeSettings({}, '1.7.4-beta.42', false).adminTestChannel, false);
  assert.equal(logic.mergeSettings({ adminTestChannel: true }, '1.7.3').adminTestChannel, false);
  assert.equal(logic.mergeSettings({}, '1.7.4-beta.42').adminTestChannel, false);
  assert.equal(logic.mergeSettings({ adminTestChannel: true }, '1.7.3', 'yes').adminTestChannel, false);
  // Admin build: beta version with no choice defaults on (never
  // offers a downgrade before the toggle is found); explicit
  // choice sticks, including off = return to stable.
  assert.equal(logic.mergeSettings({}, '1.7.4-beta.42', true).adminTestChannel, true);
  assert.equal(logic.mergeSettings({ adminTestChannel: false }, '1.7.4-beta.42', true).adminTestChannel, false);
  assert.equal(logic.mergeSettings({ adminTestChannel: true }, '1.7.3', true).adminTestChannel, true);
  assert.equal(logic.mergeSettings({ adminTestChannel: 'yes' }, '1.7.3', true).adminTestChannel, false);
  assert.equal(logic.mergeSettings(null, '1.7.3', true).adminTestChannel, false);
  // Channel config, admin build: on gets prereleases, never
  // downgrades; off is stable-only, downgrade only to leave a
  // prerelease build.
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.3', true),
    { allowPrerelease: true, allowDowngrade: false, channel: 'beta' });
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.4-beta.42', true),
    { allowPrerelease: true, allowDowngrade: false, channel: 'beta' });
  assert.deepEqual(logic.updateChannelConfig(false, '1.7.3', true),
    { allowPrerelease: false, allowDowngrade: false, channel: 'latest' });
  assert.deepEqual(logic.updateChannelConfig(false, '1.7.4-beta.42', true),
    { allowPrerelease: false, allowDowngrade: true, channel: 'latest' });
  // Channel config, public build: stable forced regardless of
  // the toggle value or version; omitted adminBuild fails closed.
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.3', false),
    { allowPrerelease: false, allowDowngrade: false, channel: 'latest' });
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.4-beta.42', false),
    { allowPrerelease: false, allowDowngrade: true, channel: 'latest' });
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.3'),
    { allowPrerelease: false, allowDowngrade: false, channel: 'latest' });
  assert.deepEqual(logic.updateChannelConfig(true, '1.7.4-beta.42', 'yes'),
    { allowPrerelease: false, allowDowngrade: true, channel: 'latest' });
  // Feed config: admin builds read betas from the private repo
  // (token only when one is supplied locally); channel off reads
  // public stable; public builds get null (baked-in feed kept).
  assert.deepEqual(logic.updateFeedConfig(true, true, ' tok '),
    { provider: 'github', owner: 'Cliftan', repo: 'bias-beat-admin',
      private: true, channel: 'beta', token: 'tok' });
  assert.deepEqual(logic.updateFeedConfig(true, true, ''),
    { provider: 'github', owner: 'Cliftan', repo: 'bias-beat-admin',
      private: true, channel: 'beta' });
  assert.deepEqual(logic.updateFeedConfig(false, true, 'tok'),
    { provider: 'github', owner: 'Cliftan', repo: 'bias-beat',
      channel: 'latest' });
  assert.equal(logic.updateFeedConfig(true, false, 'tok'), null);
  assert.equal(logic.updateFeedConfig(true, undefined, 'tok'), null);
  // Version scheme: next patch prerelease, run-ordered.
  // Friendly update errors: no raw HttpError dump reaches Settings.
  const e404 = logic.friendlyUpdateError(new Error('HttpError: 404 Not Found latest.yml {"stack":"x"}'));
  assert.match(e404, /still be publishing/); assert.doesNotMatch(e404, /HttpError|404|stack/);
  assert.match(logic.friendlyUpdateError(new Error('getaddrinfo ENOTFOUND github.com')), /internet connection/);
  assert.match(logic.friendlyUpdateError(new Error('403 rate limit')), /rate-limiting/);
  assert.equal(logic.friendlyUpdateError(null), 'Update check failed — try again in a few minutes.');
  assert.equal(logic.adminBuildVersion('1.7.3', 42), '1.7.4-beta.42');
  assert.equal(logic.adminBuildVersion('1.7.4', 43), '1.7.5-beta.43');
  assert.equal(logic.adminBuildVersion('2.0.0-beta.9', 10), '2.0.1-beta.10');
  // Semver ordering (prerelease < its release, > previous stable):
  const key = v => { const [core, pre] = v.split('-'); const n = core.split('.').map(Number);
    return [n[0], n[1], n[2], pre ? 0 : 1, pre ? Number(pre.split('.')[1]) : 0]; };
  const lt = (a, b) => { const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) { if (x[i] !== y[i]) return x[i] < y[i]; } return false; };
  assert.ok(lt('1.7.3', logic.adminBuildVersion('1.7.3', 1)));
  assert.ok(lt(logic.adminBuildVersion('1.7.3', 1), logic.adminBuildVersion('1.7.3', 2)));
  assert.ok(lt(logic.adminBuildVersion('1.7.3', 999), '1.7.4'));
  assert.ok(lt('1.7.4', logic.adminBuildVersion('1.7.4', 1000)));
});

test('shorts portrait layout: safe areas, lanes, touch hit-test', () => {
  assert.equal(logic.SHORTS_WIDTH, 1080);
  assert.equal(logic.SHORTS_HEIGHT, 1920);
  assert.ok(logic.isPortraitViewport(1080, 1920));
  assert.ok(logic.isPortraitViewport(390, 844)); // phone
  assert.ok(!logic.isPortraitViewport(1920, 1080));
  assert.ok(!logic.isPortraitViewport(1360, 860));
  // Setting defaults off, garbage rejected. Persisted on is
  // honoured ONLY admin build + admin channel (see gate test).
  assert.equal(logic.mergeSettings(null).shortsMode, false);
  assert.equal(logic.mergeSettings({ shortsMode: true, adminTestChannel: true },
    '1.7.4-beta.42', true).shortsMode, true);
  assert.equal(logic.mergeSettings({ shortsMode: 'yes', adminTestChannel: true },
    '1.7.4-beta.42', true).shortsMode, false);
  for (const keys of [4, 7]) {
    const pl = logic.portraitLayout(1080, 1920, keys, 1);
    // Receptors + labels + hit-error stay above the caption zone.
    assert.ok(pl.receptorY < 1920 - pl.safe.bottom, 'receptor above caption');
    assert.ok(pl.receptorY + 56 < 1920 - pl.safe.bottom, 'key labels clear');
    assert.ok(pl.hitErrorY < 1920 - pl.safe.bottom, 'hit error clear');
    // Lane centre is the frame centre (2026-12-29 centring fix),
    // field clear of left margin + right action rail.
    assert.ok(Math.abs(pl.centerX - 540) < 0.01, 'centred ' + pl.centerX);
    assert.ok(pl.fieldX >= pl.safe.left - 1, 'left margin clear');
    assert.ok(pl.fieldX + pl.fieldW <= 1080 - pl.safe.rightRail + 1);
    assert.ok(pl.laneW >= 100, 'thumb lane width ' + pl.laneW);
    // Vertically balanced in the clear zone: field box centre near
    // the clear-zone centre, top below the header safe zone.
    const clearCentre = (pl.safe.top + (1920 - pl.safe.bottom)) / 2;
    assert.ok(pl.fieldTop >= pl.safe.top, 'field below header zone');
    assert.ok(pl.fieldBottom <= 1920 - pl.safe.bottom, 'field above caption');
    assert.ok(Math.abs(pl.centerY - clearCentre) < 40,
      'vertical balance ' + pl.centerY + ' vs ' + clearCentre);
    assert.ok(pl.hudTop >= pl.safe.top);
    // Touch hit-test: lane centres map back, outside misses.
    for (let lane = 0; lane < keys; lane++) {
      assert.equal(logic.laneFromPoint(
        pl.fieldX + lane * pl.laneW + pl.laneW / 2, pl), lane);
    }
    assert.equal(logic.laneFromPoint(pl.fieldX - 5, pl), -1);
    assert.equal(logic.laneFromPoint(pl.fieldX + pl.fieldW + 5, pl), -1);
    assert.equal(logic.laneFromPoint(NaN, pl), -1);
  }
  // Lane-width setting scales portrait lanes, clamped to safe area.
  const wide = logic.portraitLayout(1080, 1920, 4, 1.3);
  const narrow = logic.portraitLayout(1080, 1920, 4, 0.75);
  assert.ok(wide.laneW > narrow.laneW);
  assert.ok(wide.fieldX + wide.fieldW <= 1080 - wide.safe.rightRail + 1);
  assert.ok(Math.abs(wide.centerX - 540) < 0.01, 'wide centred');
  assert.ok(Math.abs(narrow.centerX - 540) < 0.01, 'narrow centred');
  // Small phone viewport still yields usable geometry.
  const phone = logic.portraitLayout(390, 844, 4, 1);
  assert.ok(phone.laneW > 60 && phone.receptorY < 844 - phone.safe.bottom);
  assert.ok(Math.abs(phone.centerX - 195) < 0.01, 'phone centred');
});

test('shorts admin-only gate: never public', () => {
  assert.equal(logic.shortsFeatureEnabled(true, true), true);
  assert.equal(logic.shortsFeatureEnabled(true, false), false);
  assert.equal(logic.shortsFeatureEnabled(false, true), false);
  assert.equal(logic.shortsFeatureEnabled(false, false), false);
  assert.equal(logic.shortsFeatureEnabled('yes', true), false);
  assert.equal(logic.shortsFeatureEnabled(true, 'yes'), false);
  assert.equal(logic.shortsFeatureEnabled(undefined, undefined), false);
  // Public build: persisted shortsMode AND admin channel reset,
  // even with both persisted on / a beta version.
  assert.equal(logic.mergeSettings({ shortsMode: true, adminTestChannel: true },
    '1.7.3', false).shortsMode, false);
  assert.equal(logic.mergeSettings({ shortsMode: true, adminTestChannel: true },
    '1.7.4-beta.42', false).adminTestChannel, false);
  assert.equal(logic.mergeSettings({ shortsMode: true, adminTestChannel: true },
    '1.7.3').shortsMode, false);
  // Admin build, channel off: reset (return-to-stable path).
  assert.equal(logic.mergeSettings({ shortsMode: true, adminTestChannel: false },
    '1.7.4-beta.42', true).shortsMode, false);
  // Admin build, no explicit channel choice: defaults on, kept.
  assert.equal(logic.mergeSettings({ shortsMode: true },
    '1.7.4-beta.42', true).shortsMode, true);
  // Committed config is the public value; stamp script flips it.
  const config = require('../src/core/config.js');
  assert.equal(config.ADMIN_BUILD, false);
  const stamp = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'tools', 'stamp-admin-version.js'), 'utf8');
  assert.ok(stamp.includes('ADMIN_BUILD: true'));
});

test('favourites + bias pick helpers', () => {
  // Bias artist sanitize/match: trim, collapse, case-insensitive.
  assert.equal(logic.sanitizeBiasArtist('  tripleS  '), 'tripleS');
  assert.equal(logic.sanitizeBiasArtist('LE   SSERAFIM'), 'LE SSERAFIM');
  assert.equal(logic.sanitizeBiasArtist(42), '');
  assert.equal(logic.sanitizeBiasArtist('x'.repeat(200)).length, 80);
  assert.ok(logic.isBiasArtist('triples', 'tripleS'));
  assert.ok(logic.isBiasArtist(' ENHYPEN ', 'enhypen'));
  assert.ok(!logic.isBiasArtist('ENHYPEN', ''));
  assert.ok(!logic.isBiasArtist('', 'ENHYPEN'));
  assert.ok(!logic.isBiasArtist('IVE', 'tripleS'));
  // Settings: pre-picker saves default to auto (''), pick persists.
  assert.equal(logic.mergeSettings(null).biasArtist, '');
  assert.equal(logic.mergeSettings({ biasArtist: ' tripleS ' }).biasArtist, 'tripleS');
  assert.equal(logic.mergeSettings({ biasArtist: { evil: 1 } }).biasArtist, '');
  // Favourites sanitize: strings only, deduped, capped length.
  assert.deepEqual(logic.sanitizeFavourites('nope'), []);
  assert.deepEqual(logic.sanitizeFavourites(['a', 'a', '', 7, null, 'b']), ['a', 'b']);
  assert.deepEqual(logic.sanitizeFavourites(['x'.repeat(401)]), []);
  // Toggle is pure and reversible.
  const start = ['set-a'];
  assert.deepEqual(logic.toggleFavourite(start, 'set-b'), ['set-a', 'set-b']);
  assert.deepEqual(logic.toggleFavourite(['set-a', 'set-b'], 'set-a'), ['set-b']);
  assert.deepEqual(start, ['set-a']);
  assert.deepEqual(logic.toggleFavourite(null, 'set-a'), ['set-a']);
  assert.deepEqual(logic.toggleFavourite(['set-a'], ''), ['set-a']);
  // Artist options: most-charted first, variants collapsed.
  const opts = logic.artistOptions([
    { artist: 'tripleS' }, { artist: 'ENHYPEN' }, { artist: 'triples' },
    { artist: 'tripleS' }, { artist: '' }, { artist: 'IVE' }, {}
  ]);
  assert.deepEqual(opts, [
    { name: 'tripleS', count: 3 },
    { name: 'ENHYPEN', count: 1 },
    { name: 'IVE', count: 1 }
  ]);
});

test('best stage performance value beats raw score', () => {
  const mk = (over) => Object.assign({
    mapId: 'm', title: 'Song', artist: 'Artist', difficultyName: 'Comeback',
    score: 100000, accuracy: 95, grade: 'S', rate: 1,
    mods: { mirror: false, random: false, noFail: false },
    counts: { Miss: 1 }, date: '2027-01-01T00:00:00.000Z'
  }, over || {});
  const entry = (score, rating, map) => ({ score, rating, map: map || { source: 'custom' } });
  // Long easy chart, huge raw score, mediocre accuracy loses to a
  // shorter hard chart played well (the reported Auto-bias bug).
  const longEasy = entry(mk({ mapId: 'easy', title: 'Long Easy', artist: 'AND2BLE',
    score: 2400000, accuracy: 88, grade: 'B' }), 3.80);
  const hardGood = entry(mk({ mapId: 'hard', title: 'Curious', artist: 'Other',
    score: 900000, accuracy: 96.20, grade: 'S' }), 7.43);
  assert.ok(Math.abs(logic.performanceValue(longEasy.score, 3.80) - 1.37) < 0.01);
  assert.ok(Math.abs(logic.performanceValue(hardGood.score, 7.43) - 5.45) < 0.01);
  assert.equal(logic.pickBestStage([longEasy, hardGood]).score.artist, 'Other');
  assert.equal(logic.pickBestStage([hardGood, longEasy]).score.artist, 'Other');
  // S on a hard chart beats S on an easy chart; accuracy can
  // outweigh a rating gap (★5 at 98% > ★7 at 90%).
  assert.equal(logic.pickBestStage([
    entry(mk({ mapId: 's3', accuracy: 97 }), 3),
    entry(mk({ mapId: 's7', accuracy: 96 }), 7)]).score.mapId, 's7');
  assert.equal(logic.pickBestStage([
    entry(mk({ mapId: 'a', accuracy: 90, grade: 'A' }), 7),
    entry(mk({ mapId: 'b', accuracy: 98 }), 5)]).score.mapId, 'b');
  // Full combo separates otherwise-equal clears.
  assert.ok(logic.performanceValue(mk({ counts: { Miss: 0 } }), 5) >
    logic.performanceValue(mk({ counts: { Miss: 2 } }), 5));
  // Excluded: tutorial, F/fail, rate, Mirror, Random.
  for (const bad of [
    entry(mk({ mapId: 'tut' }), 9, { source: 'tutorial' }),
    entry(mk({ mapId: 'f', grade: 'F' }), 9),
    entry(mk({ mapId: 'fail', failed: true }), 9),
    entry(mk({ mapId: 'rate', rate: 1.25 }), 9),
    entry(mk({ mapId: 'mir', mods: { mirror: true } }), 9),
    entry(mk({ mapId: 'rnd', mods: { random: true } }), 9),
  ]) assert.equal(logic.pickBestStage([bad]), null, bad.score.mapId);
  // No-fail still counts (leaderboard rule: accuracy is earned).
  assert.ok(logic.performanceValue(
    mk({ mods: { mirror: false, random: false, noFail: true } }), 5) > 0);
  // Orphans (map deleted, no rating) are skipped, never crash,
  // and never beat a rated performance.
  assert.equal(logic.pickBestStage([
    { score: mk({ mapId: 'gone', accuracy: 99.9 }), map: null, rating: null },
    entry(mk({ mapId: 'here', accuracy: 90, grade: 'A' }), 4)]).score.mapId, 'here');
  assert.equal(logic.pickBestStage([
    { score: mk({ mapId: 'gone' }), map: null, rating: null }]), null);
  assert.equal(logic.pickBestStage(null), null);
  assert.equal(logic.pickBestStage([null, {}, { score: null }]), null);
  // Deterministic tiebreak regardless of input order: newer date
  // wins an exact value/accuracy/rating tie, then title.
  const t1 = entry(mk({ mapId: 't1', title: 'Beta', date: '2027-01-01T00:00:00.000Z' }), 5);
  const t2 = entry(mk({ mapId: 't2', title: 'Alpha', date: '2027-01-02T00:00:00.000Z' }), 5);
  assert.equal(logic.pickBestStage([t1, t2]).score.mapId, 't2');
  assert.equal(logic.pickBestStage([t2, t1]).score.mapId, 't2');
  const t3 = entry(mk({ mapId: 't3', title: 'Alpha', date: '2027-01-02T00:00:00.000Z' }), 5);
  assert.equal(logic.pickBestStage([t2, t3]).score.mapId, 't2');
  assert.equal(logic.pickBestStage([t3, t2]).score.mapId, 't2');
});

test('modded/rate plays never overwrite a standard personal best', () => {
  const std = { score: 500000, accuracy: 95, grade: 'S', rate: 1, mods: {} };
  const modded = { score: 900000, accuracy: 99, grade: 'SS', rate: 1,
    mods: { mirror: true } };
  const rated = { score: 900000, accuracy: 99, grade: 'SS', rate: 0.8, mods: {} };
  assert.equal(logic.shouldReplaceBest(std, modded), false);
  assert.equal(logic.shouldReplaceBest(std, rated), false);
  // A standard play always replaces a non-standard stored best,
  // even at a lower raw score.
  assert.equal(logic.shouldReplaceBest(modded, std), true);
  // Same class: higher raw score on the same chart wins.
  assert.equal(logic.shouldReplaceBest(std, { ...std, score: 500001 }), true);
  assert.equal(logic.shouldReplaceBest(std, { ...std, score: 499999 }), false);
  assert.equal(logic.shouldReplaceBest(modded, { ...modded, score: 900001 }), true);
  assert.equal(logic.shouldReplaceBest(null, std), true);
  assert.equal(logic.shouldReplaceBest(std, null), false);
});

test('delete all levels removes the whole song set only', () => {
  const mk = (id, difficultyName, extra) => Object.assign({
    id, difficultyName, source: 'custom', title: 'Lit Pop',
    artist: 'tripleS', creator: 'Cliftan',
    audio: { storedName: 'litpop.mp3' }
  }, extra || {});
  const debut = mk('a', 'Debut');
  // Case/spacing variants of the same set still group together.
  const spotlight = mk('b', 'Spotlight', { title: ' lit  pop ', artist: 'TRIPLES' });
  const comeback = mk('c', 'Comeback');
  const duplicate = mk('c2', 'Comeback'); // duplicate copy, same set
  const otherCreator = mk('d', 'Debut', { creator: 'SomeoneElse' });
  const otherAudio = mk('e', 'Debut', { audio: { storedName: 'remix.mp3' } });
  const otherSong = mk('f', 'Debut', { title: 'Girls Never Die' });
  const tutorial = { id: 't1', source: 'tutorial', title: 'Lit Pop' };
  const library = [debut, spotlight, comeback, duplicate,
    otherCreator, otherAudio, otherSong, tutorial];
  const key = logic.beatmapSetKey(debut);
  assert.equal(logic.beatmapSetKey(spotlight), key);
  assert.notEqual(logic.beatmapSetKey(otherCreator), key);
  assert.notEqual(logic.beatmapSetKey(otherAudio), key);
  assert.equal(logic.beatmapSetKey(tutorial), 'tutorial:t1');
  assert.deepEqual(logic.songSetMaps(library, key).map(m => m.id),
    ['a', 'b', 'c', 'c2']);
  const favourites = [key, 'other-set'];
  const result = logic.deleteSongSet(library, favourites, key);
  assert.deepEqual(result.removed.map(m => m.id), ['a', 'b', 'c', 'c2']);
  assert.deepEqual(result.kept.map(m => m.id), ['d', 'e', 'f', 't1']);
  // Favourite entry for the deleted set is dropped, others stay.
  assert.deepEqual(result.favourites, ['other-set']);
  // Pure: inputs untouched; deleting again is a no-op.
  assert.equal(library.length, 8);
  assert.deepEqual(favourites, [key, 'other-set']);
  const again = logic.deleteSongSet(result.kept, result.favourites, key);
  assert.deepEqual(again.removed, []);
  assert.deepEqual(again.kept.map(m => m.id), ['d', 'e', 'f', 't1']);
  // Degenerate inputs never throw.
  assert.deepEqual(logic.songSetMaps(null, key), []);
  assert.deepEqual(logic.deleteSongSet(null, null, '').kept, []);
});

test('2.0: Binder is the only skin in every build, saved skins dormant, dark defaults light', () => {
  const skin = require('../src/core/skin.js');
  const saved = {
    skin: 'seoul-neon',
    activeSkin: skin.presetSkin('mint-stage'),
    customSkins: [{ id: 'x1', skin: skin.presetSkin('sky-pop') }],
    activeCustomSkinId: 'x1'
  };
  const admin = logic.mergeSettings(saved, '1.8.4-beta.26', true);
  assert.equal(admin.skin, 'photocard-binder');
  assert.equal(admin.activeSkin.basePreset, 'photocard-binder');
  // Saved-skin data kept dormant (graceful migration), not active.
  assert.equal(admin.customSkins.length, 1);
  assert.equal(admin.customSkins[0].id, 'x1');
  assert.equal(admin.activeCustomSkinId, null);
  assert.equal(admin.binderDarkMode, false);
  assert.equal(logic.mergeSettings({ binderDarkMode: true }, '1.8.4-beta.26', true).binderDarkMode, true);
  // Note shape: Bar default; Diamond persists and drives skin.
  assert.equal(admin.binderNoteShape, 'bar');
  assert.equal(admin.activeSkin.noteShape, 'bar');
  assert.equal(admin.activeSkin.receptorStyle, 'bar');
  const dia = logic.mergeSettings({ binderNoteShape: 'diamond' }, '1.8.4-beta.27', true);
  assert.equal(dia.binderNoteShape, 'diamond');
  assert.equal(dia.activeSkin.noteShape, 'diamond');
  assert.equal(dia.activeSkin.receptorStyle, 'diamond');
  assert.equal(logic.mergeSettings({ binderNoteShape: 'nope' }, '1.8.4-beta.27', true).binderNoteShape, 'bar');
  // Redesign ungated for public v2.0.0: every build gets it.
  assert.equal(logic.adminRedesignEnabled(true), true);
  assert.equal(logic.adminRedesignEnabled(false), true);
  assert.equal(logic.adminRedesignEnabled(undefined), true);
  // Public build: same Binder default; saved skin dormant, and
  // Shorts/admin channel still reset off (admin-only, unchanged).
  const pub = logic.mergeSettings(Object.assign({}, saved,
    { shortsMode: true, adminTestChannel: true }), '2.0.0', false);
  assert.equal(pub.skin, 'photocard-binder');
  assert.equal(pub.activeSkin.basePreset, 'photocard-binder');
  assert.equal(pub.customSkins.length, 1);
  assert.equal(pub.activeCustomSkinId, null);
  assert.equal(pub.shortsMode, false);
  assert.equal(pub.adminTestChannel, false);
});

test('daily spotlight mirrors library rotation, favourites cannot move it', () => {
  // Python date.toordinal() golden values (library formula).
  assert.equal(logic.dateOrdinal(1970, 1, 1), 719163);
  assert.equal(logic.dateOrdinal(2027, 1, 1), 739982);
  assert.equal(logic.dailySpotlightIndex(2027, 1, 1, 34), 739982 % 34);
  assert.equal(logic.dailySpotlightIndex(2027, 1, 1, 0), -1);
  const mk = (title, artist, creator) => ({
    key: logic.beatmapSetKey({ title, artist, creator, source: 'custom',
      audio: { storedName: title + '.mp3' } }),
    rep: { title, artist, creator, source: 'custom' } });
  const sets = [mk('WDA', 'aespa', 'Cliftan'), mk('Gnarly', 'KATSEYE', 'Cliftan'),
    mk('Catch Catch', 'YENA', 'Cliftan'), mk('LOVE ATTACK', 'RESCENE', 'Cliftan')];
  const pick = logic.pickDailySpotlightSet(sets, 2027, 1, 1);
  // Import order cannot move the pick (sorted by set key).
  assert.equal(logic.pickDailySpotlightSet(sets.slice().reverse(), 2027, 1, 1), pick);
  // Favouriting every other set / changing bias: pick function takes
  // no favourites/bias input, so the result is invariant by design.
  let favs = [];
  for (const s of sets) {
    favs = logic.toggleFavourite(favs, s.key);
    assert.equal(logic.pickDailySpotlightSet(sets, 2027, 1, 1), pick);
  }
  assert.equal(favs.length, sets.length);
  // Consecutive days rotate by exactly one slot (library behaviour).
  const sorted = sets.slice().sort((a, b) => a.key.localeCompare(b.key));
  const i1 = sorted.indexOf(logic.pickDailySpotlightSet(sets, 2027, 1, 1));
  const i2 = sorted.indexOf(logic.pickDailySpotlightSet(sets, 2027, 1, 2));
  assert.equal(i2, (i1 + 1) % sorted.length);
  assert.equal(logic.pickDailySpotlightSet([], 2027, 1, 1), null);
});

test('daily spotlight library pick matching (title/artist, mapper tiebreak)', () => {
  const mk = (title, artist, creator) => ({
    key: title + '|' + creator,
    rep: { title, artist, creator, source: 'custom' } });
  const sets = [mk('WDA', 'aespa', 'Cliftan'), mk('WDA', 'aespa', 'other'),
    mk('Gnarly', 'KATSEYE', 'Cliftan')];
  assert.equal(logic.matchSpotlightSet(sets,
    { title: '  wda ', artist: 'AESPA', mapper_name: 'other' }), sets[1]);
  assert.equal(logic.matchSpotlightSet(sets,
    { title: 'Gnarly', artist: 'KATSEYE', mapper_name: 'whoever' }), sets[2]);
  assert.equal(logic.matchSpotlightSet(sets,
    { title: 'Not Installed', artist: 'aespa', mapper_name: 'Cliftan' }), null);
  assert.equal(logic.matchSpotlightSet(sets, null), null);
});
