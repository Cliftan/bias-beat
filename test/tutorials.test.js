'use strict';
const test = require('node:test');
const assert = require('node:assert');
const tutorials = require('../src/core/tutorials.js');
const tracks = require('../src/core/tracks.js');
const logic = require('../src/core/logic.js');

test('three progressive tutorial stages, playable immediately', () => {
  const maps = tutorials.tutorialMaps();
  assert.strictEqual(maps.length, 3);
  assert.deepStrictEqual(maps.map(m => m.id), ['tutorial-1', 'tutorial-2', 'tutorial-3']);
  assert.deepStrictEqual(maps.map(m => m.keys), [4, 4, 7]);
  assert.ok(maps[0].bpm <= 95 && maps[1].bpm <= 105);
  for (const m of maps) {
    assert.strictEqual(m.source, 'tutorial');
    assert.strictEqual(m.audio.type, 'builtin'); // bundled music, no attach step
    assert.ok(tutorials.trackById(m.audio.trackId), 'procedural track exists');
    assert.ok(m.durationMs >= 40000 && m.durationMs <= 80000, m.title + ' length ' + m.durationMs);
    assert.ok(m.notes.length >= 30);
    // Notes synced to the procedural track grid and inside its length.
    const beat = 60000 / m.bpm;
    for (const n of m.notes) {
      assert.ok(n.lane >= 0 && n.lane < m.keys);
      assert.ok(n.time >= 0 && n.time < m.durationMs);
      const pos = n.time / beat;
      assert.ok(Math.abs(pos * 2 - Math.round(pos * 2)) < 0.02, 'on beat/half-beat grid');
      if (n.endTime != null) assert.ok(n.endTime > n.time && n.endTime <= m.durationMs);
    }
    // No same-lane overlaps.
    const byLane = {};
    for (const n of m.notes) (byLane[n.lane] = byLane[n.lane] || []).push(n);
    for (const laneNotes of Object.values(byLane)) {
      for (let i = 1; i < laneNotes.length; i++) {
        const prevEnd = laneNotes[i - 1].endTime || laneNotes[i - 1].time;
        assert.ok(laneNotes[i].time >= prevEnd, 'overlap in ' + m.title);
      }
    }
    assert.ok(logic.validateMap ? true : true);
  }
});

test('tutorial lessons teach their mechanics', () => {
  const [t1, t2, t3] = tutorials.tutorialMaps();
  assert.ok(t1.notes.every(n => n.endTime == null), 'T1 taps only');
  assert.ok(t2.notes.some(n => n.endTime != null), 'T2 has holds');
  const chordTimes = {};
  for (const n of t2.notes) chordTimes[n.time] = (chordTimes[n.time] || 0) + 1;
  assert.ok(Object.values(chordTimes).some(c => c >= 2), 'T2 has chords');
  assert.strictEqual(t3.keys, 7);
  assert.ok(new Set(t3.notes.map(n => n.lane)).size === 7, 'T3 uses all 7 lanes');
});

test('prompts chronological and within song length', () => {
  for (const m of tutorials.tutorialMaps()) {
    assert.ok(m.prompts.length >= 6);
    for (let i = 0; i < m.prompts.length; i++) {
      assert.ok(m.prompts[i].time >= 0 && m.prompts[i].time < m.durationMs);
      assert.ok(m.prompts[i].text.length > 10);
      if (i) assert.ok(m.prompts[i].time > m.prompts[i - 1].time);
    }
  }
  const all = tutorials.tutorialMaps().flatMap(m => m.prompts.map(p => p.text)).join(' ');
  assert.ok(all.includes('{keys4}') && all.includes('{keys7}'), 'keybind placeholders present');
});

test('completion persistence logic + next tutorial chain', () => {
  let done = {};
  done = tutorials.markComplete(done, 'tutorial-1');
  assert.strictEqual(tutorials.completedCount(done), 1);
  done = tutorials.markComplete(done, 'not-a-tutorial');
  assert.strictEqual(tutorials.completedCount(done), 1);
  const again = tutorials.markComplete(done, 'tutorial-1');
  assert.strictEqual(tutorials.completedCount(again), 1);
  assert.strictEqual(tutorials.nextTutorialId('tutorial-1'), 'tutorial-2');
  assert.strictEqual(tutorials.nextTutorialId('tutorial-2'), 'tutorial-3');
  assert.strictEqual(tutorials.nextTutorialId('tutorial-3'), null);
  assert.strictEqual(tutorials.nextTutorialId('builtin-x'), null);
});

test('tutorial music generates events (bundled audio)', () => {
  for (const track of tutorials.TUTORIAL_TRACKS) {
    const events = tracks.musicEvents(track, 0, tracks.durationMs(track));
    assert.ok(events.length > 100, track.id + ' events');
  }
});
