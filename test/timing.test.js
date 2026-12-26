/* Timing points / BPM changes (v1.6) + editor pattern operations. */
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../src/core/logic.js');
const parsers = require('../src/core/parsers.js');
const { createEditorState, mirrorNotes, flipNotesTime, quantizeNotes,
  duplicatePattern, notesInRange } = require('../src/core/editorModel.js');

// 120 BPM (500ms beats) from 0, then 150 BPM (400ms) from 10000.
const POINTS = [{ timeMs: 0, bpm: 120 }, { timeMs: 10000, bpm: 150 }];

test('sanitize: old chart synthesizes one point, junk dropped, sorted', () => {
  assert.deepEqual(logic.sanitizeTimingPoints(null, 128, 120),
    [{ timeMs: 120, bpm: 128 }]);
  assert.deepEqual(logic.sanitizeTimingPoints([
    { timeMs: 10000, bpm: 150 }, { timeMs: 0, bpm: 120 },
    { timeMs: 5000, bpm: 120 }, // same bpm as previous: dropped
    { timeMs: 'x', bpm: 999 }, { timeMs: 20000, bpm: 90 }
  ], 120, 0), [
    { timeMs: 0, bpm: 120 }, { timeMs: 10000, bpm: 150 },
    { timeMs: 20000, bpm: 90 }
  ]);
  // First point normalizes to phase; later points keep absolute time.
  assert.deepEqual(logic.sanitizeTimingPoints(
    [{ timeMs: 1394, bpm: 122 }, { timeMs: 30000, bpm: 140 }], 122, 0)[0],
    { timeMs: 1394 % Math.round(60000 / 122) >= 0
      ? logic.normalizeChartOffset(1394, 122) : 0, bpm: 122 });
});

test('piecewise beat<->time conversion round-trips across the change', () => {
  assert.equal(logic.beatAtTime(POINTS, 0), 0);
  assert.equal(logic.beatAtTime(POINTS, 10000), 20);
  assert.equal(logic.beatAtTime(POINTS, 10400), 21);
  assert.equal(logic.beatAtTime(POINTS, 10200), 20.5);
  assert.equal(logic.timeAtBeat(POINTS, 20), 10000);
  assert.equal(logic.timeAtBeat(POINTS, 24), 11600);
  for (const t of [0, 1234, 9999, 10000, 10001, 54321]) {
    assert.ok(Math.abs(logic.timeAtBeat(POINTS, logic.beatAtTime(POINTS, t)) - t) < 0.001,
      'round-trip at ' + t);
  }
  assert.equal(logic.bpmAtTime(POINTS, 9999), 120);
  assert.equal(logic.bpmAtTime(POINTS, 10000), 150);
  assert.equal(logic.bpmRangeLabel({ timingPoints: POINTS }), '120–150 BPM');
  assert.equal(logic.bpmRangeLabel({ bpm: 128, offsetMs: 0 }), '128 BPM');
});

test('grid snap uses the section grid, incl. across the change', () => {
  // 1/4 snap: 125ms steps before, 100ms steps after.
  assert.equal(logic.snapTimeToGrid(5060, POINTS, 4), 5000);
  assert.equal(logic.snapTimeToGrid(5130, POINTS, 4), 5125);
  assert.equal(logic.snapTimeToGrid(10160, POINTS, 4), 10200);
  assert.equal(logic.snapTimeToGrid(10040, POINTS, 4), 10000);
  // Just before the change, the change beat itself is a candidate.
  assert.equal(logic.snapTimeToGrid(9970, POINTS, 1), 10000);
  assert.equal(logic.snapTimeToGrid(9600, POINTS, 1), 9500);
});

test('grid lines: bar resets at tempo change, metronome accents follow', () => {
  const lines = logic.gridLinesInRange(POINTS, 9000, 12000, 1);
  const times = lines.map(l => l.time);
  assert.deepEqual(times, [9000, 9500, 10000, 10400, 10800, 11200, 11600, 12000]);
  const change = lines.find(l => l.time === 10000);
  assert.equal(change.isBar, true, 'tempo change beat is a downbeat');
  const beats = logic.metronomeBeatsInRange(POINTS, 9800, 11700);
  assert.deepEqual(beats.map(b => b.time), [10000, 10400, 10800, 11200, 11600]);
  assert.deepEqual(beats.map(b => b.accent), [true, false, false, false, true]);
});

test('cleanMap: timingPoints win, bpm/offset mirror first point, old compat', () => {
  const m = parsers.cleanMap({
    title: 'T', bpm: 999, offsetMs: 5, timingPoints: POINTS, notes: []
  });
  assert.equal(m.bpm, 120);
  assert.equal(m.offsetMs, 0);
  assert.deepEqual(m.timingPoints, POINTS);
  const old = parsers.cleanMap({ title: 'T', bpm: 128, offsetMs: 120, notes: [] });
  assert.deepEqual(old.timingPoints, [{ timeMs: 120, bpm: 128 }]);
  assert.deepEqual(logic.validateChart(Object.assign({}, m, {
    keys: 4, notes: [{ time: 0, lane: 0 }]
  })), []);
  assert.ok(logic.validateChart(Object.assign({}, m, {
    keys: 4, notes: [], timingPoints: [{ timeMs: 100, bpm: 120 }, { timeMs: 50, bpm: 130 }]
  })).length > 0);
});

test('.biasbeat round-trip preserves timing points', () => {
  const map = parsers.cleanMap({
    title: 'Tempo Song', artist: 'A', creator: 'C', difficultyName: 'Comeback',
    keys: 4, timingPoints: POINTS, durationMs: 60000,
    notes: [{ time: 0, lane: 0 }, { time: 10400, lane: 1, endTime: 11200 }]
  });
  const back = parsers.parseNative(parsers.serializeNative(map));
  assert.deepEqual(back.timingPoints, POINTS);
  assert.equal(back.bpm, 120);
});

const OSU_MULTI = `osu file format v14

[General]
AudioFilename: song.mp3
Mode: 3

[Metadata]
Title:Tempo Song
Artist:Tester
Creator:Clifton
Version:Comeback

[Difficulty]
CircleSize:4

[TimingPoints]
0,500,4,2,0,100,1,0
5000,-100,4,2,0,100,0,0
10000,400,4,2,0,100,1,0

[HitObjects]
64,192,0,1,0,0:0:0:0:
192,192,10400,128,0,11200:0:0:0:0:
`;

test('.osu import keeps all uninherited points, export writes them back', () => {
  const map = parsers.parseOsu(OSU_MULTI);
  assert.deepEqual(map.timingPoints, POINTS);
  assert.equal(map.bpm, 120);
  const text = parsers.serializeOsu(map);
  assert.match(text, /10000,400\.000000,4,2,0,100,1,0/);
  const back = parsers.parseOsu(text);
  assert.deepEqual(back.timingPoints, POINTS);
  assert.equal(back.notes.length, 2);
  assert.equal(back.notes[1].endTime, 11200);
});

const QUA_MULTI = `AudioFile: song.mp3
Title: Tempo Song
Artist: Tester
Creator: Clifton
DifficultyName: Comeback
Mode: Keys4
TimingPoints:
- StartTime: 0
  Bpm: 120
- StartTime: 10000
  Bpm: 150
HitObjects:
- StartTime: 0
  Lane: 1
- StartTime: 10400
  Lane: 2
  EndTime: 11200
`;

test('.qua import/export round-trips timing points', () => {
  const map = parsers.parseQua(QUA_MULTI);
  assert.deepEqual(map.timingPoints, POINTS);
  const back = parsers.parseQua(parsers.serializeQua(map));
  assert.deepEqual(back.timingPoints, POINTS);
  assert.equal(back.notes.length, 2);
});

test('editor state: timing edits undo/redo with notes', () => {
  const ed = createEditorState([{ time: 0, lane: 0 }], { bpm: 120, offsetMs: 0 });
  assert.deepEqual(ed.timingPoints, [{ timeMs: 0, bpm: 120 }]);
  assert.equal(ed.setTiming({ timingPoints: POINTS }), true);
  assert.equal(ed.bpm, 120);
  assert.equal(ed.timingPoints.length, 2);
  assert.equal(ed.setTiming({ timingPoints: POINTS }), false, 'no-op not recorded');
  ed.addNote({ time: 10400, lane: 1 });
  assert.equal(ed.undo(), true); // note gone, timing stays
  assert.equal(ed.notes.length, 1);
  assert.equal(ed.timingPoints.length, 2);
  assert.equal(ed.undo(), true); // timing back to single section
  assert.deepEqual(ed.timingPoints, [{ timeMs: 0, bpm: 120 }]);
  assert.equal(ed.redo(), true);
  assert.equal(ed.timingPoints.length, 2);
  // bpm/offset edit touches first point only.
  ed.setTimingLive({ bpm: 122 });
  assert.deepEqual(ed.timingPoints,
    [{ timeMs: 0, bpm: 122 }, { timeMs: 10000, bpm: 150 }]);
});

test('pattern ops: mirror, flip, quantize, duplicate, range', () => {
  const notes = [
    { time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2000 },
    { time: 2000, lane: 3 }, { time: 9000, lane: 2 }
  ];
  assert.deepEqual(mirrorNotes(notes, 4).map(n => n.lane), [3, 2, 0, 1]);
  const flipped = flipNotesTime(notes.slice(0, 3), 1000, 2000);
  assert.deepEqual(flipped.map(n => n.time), [2000, 1000, 1000]);
  assert.equal(flipped[1].endTime, 1500);
  const q = quantizeNotes([{ time: 10160, lane: 0 }, { time: 5060, lane: 1 }], POINTS, 4);
  assert.deepEqual(q.map(n => n.time), [10200, 5000]);
  const dup = duplicatePattern(notes, 1000, 2500, 11000);
  assert.deepEqual(dup.map(n => n.time), [11000, 11500, 12000]);
  assert.equal(dup[1].endTime, 12000);
  assert.equal(notesInRange(notes, 1200, 9500).length, 3);
});

test('bulk addNotes skips overlaps as one undo step', () => {
  const ed = createEditorState([{ time: 1000, lane: 0 }], { bpm: 120, offsetMs: 0 });
  const added = ed.addNotes([
    { time: 1000, lane: 0 }, // overlap: skipped
    { time: 1500, lane: 1 }, { time: 2000, lane: 2 }
  ]);
  assert.equal(added, 2);
  assert.equal(ed.notes.length, 3);
  ed.undo();
  assert.equal(ed.notes.length, 1);
  assert.equal(ed.removeNotes([{ time: 1000, lane: 0 }]), 1);
  assert.equal(ed.notes.length, 0);
});

test('auto-chart follows the tempo map grid', () => {
  const notes = logic.autoChart({
    bpm: 120, offsetMs: 0, timingPoints: POINTS,
    durationMs: 30000, keys: 4, density: 0.9, seed: 7
  });
  assert.ok(notes.length > 20);
  for (const n of notes) {
    const snapped = logic.snapTimeToGrid(n.time, POINTS, 4);
    assert.equal(n.time, snapped, 'note on piecewise grid at ' + n.time);
  }
  assert.deepEqual(logic.validateChart({
    keys: 4, bpm: 120, timingPoints: POINTS, notes
  }), []);
});

/* Synthetic click track: 120 BPM for 30s, then 150 BPM. */
function clickTrack() {
  const sr = 22050, secs = 60;
  const samples = new Float32Array(sr * secs);
  const click = tMs => {
    const start = Math.floor(tMs / 1000 * sr);
    for (let i = 0; i < 600 && start + i < samples.length; i++) {
      samples[start + i] += Math.sin(i / 8) * Math.exp(-i / 90) * 0.9;
    }
  };
  for (let t = 0; t < 30000; t += 500) click(t);
  for (let t = 30000; t < 60000; t += 400) click(t);
  return { samples, sr };
}

test('tempo segment analysis finds the 120 -> 150 change', () => {
  const { samples, sr } = clickTrack();
  const segments = logic.analyzeTempoSegments(samples, sr, { referenceBpm: 120 });
  assert.ok(segments && segments.length >= 3, JSON.stringify(segments));
  assert.ok(Math.abs(segments[0].bpm - 120) <= 2, 'opening ' + segments[0].bpm);
  const last = segments[segments.length - 1];
  assert.ok(Math.abs(last.bpm - 150) <= 2, 'closing ' + last.bpm);
  const suggestion = logic.suggestTempoChange(segments);
  assert.ok(suggestion, 'suggestion made');
  assert.ok(Math.abs(suggestion.bpm - 150) <= 2);
  assert.ok(suggestion.timeMs >= 15000 && suggestion.timeMs <= 45000,
    'change near 30s, got ' + suggestion.timeMs);
});

test('steady tempo suggests no change', () => {
  const sr = 22050;
  const samples = new Float32Array(sr * 45);
  for (let t = 0; t < 45000; t += 500) {
    const start = Math.floor(t / 1000 * sr);
    for (let i = 0; i < 600; i++) {
      samples[start + i] += Math.sin(i / 8) * Math.exp(-i / 90) * 0.9;
    }
  }
  const segments = logic.analyzeTempoSegments(samples, sr, { referenceBpm: 120 });
  assert.equal(logic.suggestTempoChange(segments), null);
});
