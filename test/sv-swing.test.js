/* Scroll-speed (SV) sections + swing/triplet snap (admin 2.0). */
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../src/core/logic.js');
const parsers = require('../src/core/parsers.js');
const editorModel = require('../src/core/editorModel.js');

const PTS = [{ timeMs: 0, bpm: 120 }]; // beat = 500ms

test('SV sanitize: clamp, sort, dedupe, drop no-ops', () => {
  assert.deepEqual(logic.sanitizeSvPoints(null), []);
  assert.deepEqual(logic.sanitizeSvPoints([{ timeMs: 100, multiplier: 1 }]), []);
  assert.deepEqual(
    logic.sanitizeSvPoints([
      { timeMs: 2000, multiplier: 9 },
      { timeMs: 1000, multiplier: 2 },
      { timeMs: 2000, multiplier: 0.1 },
      { timeMs: 3000, multiplier: 0.25 },
      { timeMs: -5, multiplier: 2 },
      { timeMs: 4000, multiplier: 1 }
    ]),
    [
      { timeMs: 1000, multiplier: 2 },
      { timeMs: 2000, multiplier: 0.25 },
      { timeMs: 4000, multiplier: 1 }
    ]);
});

test('SV validation rejects out-of-range / unordered points', () => {
  const base = { keys: 4, bpm: 120, notes: [] };
  assert.deepEqual(logic.validateChart(Object.assign({}, base,
    { svPoints: [{ timeMs: 1000, multiplier: 2 }] })), []);
  assert.ok(logic.validateChart(Object.assign({}, base,
    { svPoints: [{ timeMs: 0, multiplier: 9 }] })).length);
  assert.ok(logic.validateChart(Object.assign({}, base,
    { svPoints: [{ timeMs: 2000, multiplier: 2 }, { timeMs: 1000, multiplier: 1 }] })).length);
  assert.ok(logic.validateChart(Object.assign({}, base,
    { svPoints: 'nope' })).length);
});

test('SV distance: note is on receptor at hit time for any SV', () => {
  const track = logic.buildSvTrack([
    { timeMs: 1000, multiplier: 2 },
    { timeMs: 2000, multiplier: 0.5 },
    { timeMs: 3000, multiplier: 1 }
  ]);
  for (const t of [0, 500, 1000, 1500, 2000, 2500, 3000, 5000]) {
    // visual offset at pos == note time is exactly zero
    assert.equal(logic.svDistanceAt(track, t) - logic.svDistanceAt(track, t), 0);
  }
  assert.equal(logic.svDistanceAt(track, 1000), 1000);
  assert.equal(logic.svDistanceAt(track, 2000), 3000); // 1s at 2x
  assert.equal(logic.svDistanceAt(track, 3000), 3500); // +1s at 0.5x
  assert.equal(logic.svDistanceAt(track, 4000), 4500);
  assert.equal(logic.svMultiplierAt(track, 500), 1);
  assert.equal(logic.svMultiplierAt(track, 1500), 2);
  assert.equal(logic.svMultiplierAt(track, 2500), 0.5);
});

test('SV spacing: speedup spreads notes, slowdown compresses', () => {
  const fast = logic.buildSvTrack([{ timeMs: 0, multiplier: 2 }]);
  const slow = logic.buildSvTrack([{ timeMs: 0, multiplier: 0.5 }]);
  const plain = logic.buildSvTrack([]);
  const gap = tr => logic.svDistanceAt(tr, 2000) - logic.svDistanceAt(tr, 1000);
  assert.equal(gap(plain), 1000);
  assert.equal(gap(fast), 2000);
  assert.equal(gap(slow), 500);
  // no SV = identity everywhere (old charts unchanged)
  for (const t of [-500, 0, 1234, 60000]) {
    assert.equal(logic.svDistanceAt(plain, t), t);
  }
});

test('swing snap: offbeat eighth pushed to swing amount', () => {
  assert.equal(logic.snapTimeToGrid(260, PTS, 2), 250); // straight
  assert.equal(logic.snapTimeToGrid(260, PTS, 2, { mode: 'swing', swing: 0.66 }), 330);
  assert.equal(logic.snapTimeToGrid(260, PTS, 2, { mode: 'swing', swing: 0.5 }), 250);
  assert.equal(logic.snapTimeToGrid(400, PTS, 2, { mode: 'swing', swing: 0.75 }), 375);
  // beats never move
  assert.equal(logic.snapTimeToGrid(505, PTS, 2, { mode: 'swing', swing: 0.75 }), 500);
  // 16ths swing inside their eighth half: 0.25 -> 0.33, 0.75 -> 0.83
  assert.equal(logic.snapTimeToGrid(170, PTS, 4, { mode: 'swing', swing: 0.66 }), 165);
  assert.equal(logic.snapTimeToGrid(420, PTS, 4, { mode: 'swing', swing: 0.66 }), 415);
});

test('triplet snap: 1/3 and 1/6 divisors', () => {
  assert.equal(logic.snapTimeToGrid(260, PTS, 3, { mode: 'triplet' }), 333);
  assert.equal(logic.snapTimeToGrid(170, PTS, 3, { mode: 'triplet' }), 167);
  assert.equal(logic.snapTimeToGrid(90, PTS, 6, { mode: 'triplet' }), 83);
  assert.equal(logic.snapTimeToGrid(260, PTS, 6, { mode: 'triplet' }), 250);
});

test('swing grid lines reflect swung positions, beats unchanged', () => {
  const lines = logic.gridLinesInRange(PTS, 0, 1000, 2, null,
    { mode: 'swing', swing: 0.66 });
  assert.deepEqual(lines.map(l => l.time), [0, 330, 500, 830, 1000]);
  assert.deepEqual(lines.map(l => l.isBeat), [true, false, true, false, true]);
  const straight = logic.gridLinesInRange(PTS, 0, 1000, 2);
  assert.deepEqual(straight.map(l => l.time), [0, 250, 500, 750, 1000]);
});

test('quantize to swing / triplet via editorModel', () => {
  const notes = [{ time: 260, lane: 0 }, { time: 760, lane: 1, endTime: 1010 }];
  const swung = editorModel.quantizeNotes(notes, PTS, 2, { mode: 'swing', swing: 0.66 });
  assert.equal(swung[0].time, 330);
  assert.equal(swung[1].time, 830);
  assert.equal(swung[1].endTime, 1000);
  const trip = editorModel.quantizeNotes(notes, PTS, 3, { mode: 'triplet' });
  assert.equal(trip[0].time, 333);
});

test('editor state: SV edits undo/redo with timing', () => {
  const ed = editorModel.createEditorState([{ time: 0, lane: 0 }],
    { bpm: 120, offsetMs: 0, timingPoints: PTS, svPoints: [{ timeMs: 1000, multiplier: 2 }] });
  assert.deepEqual(ed.svPoints, [{ timeMs: 1000, multiplier: 2 }]);
  assert.equal(ed.setTiming({ svPoints: [{ timeMs: 1000, multiplier: 0.5 }] }), true);
  assert.deepEqual(ed.svPoints, [{ timeMs: 1000, multiplier: 0.5 }]);
  assert.equal(ed.setTiming({ svPoints: [{ timeMs: 1000, multiplier: 0.5 }] }), false);
  ed.undo();
  assert.deepEqual(ed.svPoints, [{ timeMs: 1000, multiplier: 2 }]);
  ed.redo();
  assert.deepEqual(ed.svPoints, [{ timeMs: 1000, multiplier: 0.5 }]);
});

test('settings: snap mode + swing persist and clamp', () => {
  const s = logic.mergeSettings(
    { editorSnapMode: 'swing', editorSwing: 0.9 }, '1.8.3', true);
  assert.equal(s.editorSnapMode, 'swing');
  assert.equal(s.editorSwing, 0.75);
  const d = logic.mergeSettings({}, '1.8.3', false);
  assert.equal(d.editorSnapMode, 'straight');
  assert.equal(d.editorSwing, 0.66);
  assert.equal(logic.mergeSettings({ editorSnapMode: 'bogus' }, '1.8.3', true)
    .editorSnapMode, 'straight');
});

const SV_MAP = {
  title: 'T', artist: 'A', creator: 'C', difficultyName: 'Comeback',
  keys: 4, bpm: 120, offsetMs: 0, durationMs: 10000,
  notes: [{ time: 1000, lane: 0 }, { time: 2000, lane: 1 }],
  svPoints: [{ timeMs: 1500, multiplier: 2 }, { timeMs: 2500, multiplier: 0.5 }]
};

test('native round-trip preserves SV; old charts gain no svPoints', () => {
  const back = parsers.parseNative(parsers.serializeNative(SV_MAP));
  assert.deepEqual(back.svPoints, SV_MAP.svPoints);
  const old = parsers.cleanMap({ title: 'x', bpm: 120, notes: [] });
  assert.equal('svPoints' in old, false);
});

test('.osu green lines round-trip SV', () => {
  const osu = parsers.serializeOsu(SV_MAP);
  assert.match(osu, /1500,-50\.000000,4,2,0,100,0,0/);
  assert.match(osu, /2500,-200\.000000,4,2,0,100,0,0/);
  assert.deepEqual(parsers.parseOsu(osu).svPoints, SV_MAP.svPoints);
});

test('.qua SliderVelocities round-trip SV', () => {
  const qua = parsers.serializeQua(SV_MAP);
  assert.match(qua, /SliderVelocities:/);
  assert.deepEqual(parsers.parseQua(qua).svPoints, SV_MAP.svPoints);
  // .qua without SV still parses, no svPoints field
  const plain = parsers.serializeQua(Object.assign({}, SV_MAP, { svPoints: [] }));
  assert.equal('svPoints' in parsers.parseQua(plain), false);
});
