const { test } = require('node:test');
const assert = require('node:assert');
const logic = require('../src/core/logic.js');
const tracks = require('../src/core/tracks.js');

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

test('built-in K-pop stages: 5 tracks, valid charts, synced to BPM grid', () => {
  const maps = tracks.builtinMaps();
  assert.equal(maps.length, 5);
  assert.ok(maps.some(m => m.keys === 4) && maps.some(m => m.keys === 7));
  const bpms = new Set(maps.map(m => m.bpm));
  assert.ok(bpms.size >= 4, 'varied BPMs');
  for (const map of maps) {
    assert.equal(map.genre, 'K-Pop');
    assert.ok(map.notes.length > 40, map.title + ' has enough notes');
    assert.deepEqual(logic.validateChart(map), [], map.title + ' valid');
    const stepMs = 60000 / map.bpm / 4;
    for (const n of map.notes) {
      assert.ok(Math.abs(n.time / stepMs - Math.round(n.time / stepMs)) < 0.02,
        map.title + ' note off beat grid at ' + n.time);
      assert.ok(n.time < map.durationMs, map.title + ' note within song');
    }
    assert.ok(map.sections.length >= 5, map.title + ' has section markers');
    assert.ok(map.sections.some(s => s.label === 'Chorus'), map.title + ' has a chorus marker');
  }
});

test('procedural music events land on 16th grid and cover drums/bass/melody', () => {
  for (const track of tracks.TRACKS) {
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
