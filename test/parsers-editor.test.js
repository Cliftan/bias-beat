const { test } = require('node:test');
const assert = require('node:assert');
const parsers = require('../src/core/parsers.js');
const { createEditorState } = require('../src/core/editorModel.js');
const logic = require('../src/core/logic.js');

const SAMPLE_MAP = {
  id: 'map-test', title: 'Test Comeback', artist: 'FICTIONAL', creator: 'Clifton',
  difficultyName: 'Encore', genre: 'K-Pop', tags: ['k-pop'], keys: 4,
  bpm: 128, offsetMs: 120, durationMs: 90000,
  audio: { type: 'file', fileName: 'song.mp3', storedName: 'secret-local-name.mp3' },
  sections: [{ time: 0, label: 'Intro' }, { time: 30000, label: 'Chorus' }],
  lyrics: [{ time: 31000, text: 'fanchant line' }],
  notes: [
    { time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2500 },
    { time: 3000, lane: 3 }, { time: 3000, lane: 2 }
  ],
  source: 'custom'
};

test('native export/import round-trip (sections, lyrics, holds preserved)', () => {
  const text = parsers.serializeNative(SAMPLE_MAP);
  assert.ok(!text.includes('secret-local-name'), 'export must not leak local stored filename');
  const back = parsers.parseNative(text);
  assert.equal(back.title, 'Test Comeback');
  assert.equal(back.genre, 'K-Pop');
  assert.deepEqual(back.notes, logic.sortNotes(SAMPLE_MAP.notes));
  assert.deepEqual(back.sections, SAMPLE_MAP.sections);
  assert.deepEqual(back.lyrics, SAMPLE_MAP.lyrics);
  assert.notEqual(back.id, SAMPLE_MAP.id);
});

test('native parser rejects garbage with a clear error', () => {
  assert.throws(() => parsers.parseNative('not json'), /valid/);
  assert.throws(() => parsers.parseNative('{"hello":1}'), /no notes/);
  assert.throws(() => parsers.parseAnyMapFile('x.txt', 'hello'), /valid|no notes/);
});

const OSU_FIXTURE = [
  'osu file format v14',
  '',
  '[General]',
  'AudioFilename: song.mp3',
  'Mode: 3',
  '',
  '[Metadata]',
  'Title:Synthetic Stage',
  'Artist:FICTIONAL',
  'Creator:Mapper',
  'Version:Encore',
  '',
  '[Difficulty]',
  'CircleSize:4',
  '',
  '[TimingPoints]',
  '120,468.75,4,2,0,100,1,0',
  '',
  '[HitObjects]',
  '64,192,1000,1,0,0:0:0:0:',
  '192,192,1500,128,0,2500:0:0:0:0:',
  '448,192,3000,1,0,0:0:0:0:',
  '320,192,3000,1,0,0:0:0:0:'
].join('\n');

test('.osu parser: metadata, BPM/offset, lanes, hold endTime', () => {
  const map = parsers.parseOsu(OSU_FIXTURE);
  assert.equal(map.title, 'Synthetic Stage');
  assert.equal(map.keys, 4);
  assert.equal(map.bpm, 128);
  assert.equal(map.offsetMs, 120);
  assert.equal(map.audio.fileName, 'song.mp3');
  assert.deepEqual(map.notes, [
    { time: 1000, lane: 0 },
    { time: 1500, lane: 1, endTime: 2500 },
    { time: 3000, lane: 2 },
    { time: 3000, lane: 3 }
  ]);
  assert.throws(() => parsers.parseOsu('hello'), /Not an .osu/);
  assert.throws(() => parsers.parseOsu(OSU_FIXTURE.replace('CircleSize:4', 'CircleSize:5')), /4K and 7K/);
});

const QUA_FIXTURE = [
  'AudioFile: song.mp3',
  'Title: Synthetic Qua Stage',
  'Artist: FICTIONAL',
  'Creator: Mapper',
  'DifficultyName: Comeback',
  'Mode: Keys7',
  'TimingPoints:',
  '- StartTime: 200',
  '  Bpm: 150',
  'HitObjects:',
  '- StartTime: 1000',
  '  Lane: 1',
  '- StartTime: 1500',
  '  Lane: 4',
  '  EndTime: 2500',
  '- StartTime: 3000',
  '  Lane: 7'
].join('\n');

test('.qua parser: metadata, BPM, 1-based lanes, hold EndTime, 7K mode', () => {
  const map = parsers.parseQua(QUA_FIXTURE);
  assert.equal(map.title, 'Synthetic Qua Stage');
  assert.equal(map.keys, 7);
  assert.equal(map.bpm, 150);
  assert.equal(map.offsetMs, 200);
  assert.deepEqual(map.notes, [
    { time: 1000, lane: 0 },
    { time: 1500, lane: 3, endTime: 2500 },
    { time: 3000, lane: 6 }
  ]);
  assert.throws(() => parsers.parseQua('hello'), /Not a .qua/);
});

test('parseAnyMapFile dispatches by extension', () => {
  assert.equal(parsers.parseAnyMapFile('a.osu', OSU_FIXTURE).title, 'Synthetic Stage');
  assert.equal(parsers.parseAnyMapFile('a.qua', QUA_FIXTURE).title, 'Synthetic Qua Stage');
  assert.equal(parsers.parseAnyMapFile('a.biasbeat.json', parsers.serializeNative(SAMPLE_MAP)).title, 'Test Comeback');
});

test('editor ops: add tap/hold, duplicate rejected, move, delete, undo/redo', () => {
  const ed = createEditorState([]);
  assert.equal(ed.addNote({ time: 1000, lane: 0 }), true);
  assert.equal(ed.addNote({ time: 1000, lane: 0 }), false, 'duplicate rejected');
  assert.equal(ed.addNote({ time: 2000, lane: 1, endTime: 3000 }), true);
  assert.equal(ed.addNote({ time: 2500, lane: 1 }), false, 'note inside hold rejected');
  assert.equal(ed.notes.length, 2);
  // Move the tap.
  const idx = ed.findNote(1000, 0, 10);
  assert.equal(ed.moveNote(idx, 1200, 2), true);
  assert.deepEqual(ed.notes.find(n => n.time === 1200), { time: 1200, lane: 2 });
  // Move into a hold is rejected.
  const holdIdx = ed.findNote(2000, 1, 10);
  assert.equal(ed.moveNote(ed.findNote(1200, 2, 10), 2500, 1), false);
  assert.ok(holdIdx >= 0);
  // Undo/redo.
  assert.equal(ed.undo(), true);
  assert.ok(ed.notes.find(n => n.time === 1000 && n.lane === 0));
  assert.equal(ed.redo(), true);
  assert.ok(ed.notes.find(n => n.time === 1200 && n.lane === 2));
  // Delete.
  assert.equal(ed.removeNoteAt(ed.findNote(1200, 2, 10)), true);
  assert.equal(ed.notes.length, 1);
  // Replace all (auto-chart) is undoable.
  ed.replaceAll([{ time: 500, lane: 3 }]);
  assert.equal(ed.notes.length, 1);
  ed.undo();
  assert.equal(ed.notes.length, 1);
  assert.equal(ed.notes[0].lane, 1);
});

test('editor timing: offset/BPM changes undo and redo with notes', () => {
  const ed = createEditorState([{ time: 1000, lane: 0 }], { bpm: 120, offsetMs: 100 });
  assert.equal(ed.offsetMs, 100);
  assert.equal(ed.setTiming({ offsetMs: 268 }), true);
  assert.equal(ed.offsetMs, 268);
  assert.equal(ed.setTiming({ offsetMs: 268 }), false, 'no-op not recorded');
  ed.addNote({ time: 2000, lane: 1 });
  ed.undo(); // note
  assert.equal(ed.notes.length, 1);
  assert.equal(ed.offsetMs, 268);
  ed.undo(); // offset
  assert.equal(ed.offsetMs, 100);
  ed.redo();
  assert.equal(ed.offsetMs, 268);
  // Drag pattern: pushHistory once, live changes, single undo restores.
  ed.pushHistory();
  ed.setTimingLive({ offsetMs: 300 });
  ed.setTimingLive({ offsetMs: 340, bpm: 121 });
  assert.equal(ed.offsetMs, 340);
  ed.undo();
  assert.equal(ed.offsetMs, 268);
  assert.equal(ed.bpm, 120);
});
