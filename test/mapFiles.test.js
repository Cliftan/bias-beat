'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMapFileStore, mapFileStem } = require('../src/core/mapFiles.js');
const parsers = require('../src/core/parsers.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biasbeat-maps-'));
}
function makeMap(over) {
  return Object.assign({
    id: 'map-1', title: 'Lit Pop', artist: 'tripleS', creator: 'Clifton',
    difficultyName: 'Comeback', keys: 4, bpm: 106, offsetMs: 120,
    durationMs: 60000,
    audio: { type: 'file', fileName: 'litpop.mp3', storedName: 'abc-litpop.mp3' },
    background: { fileName: 'bg.png', storedName: 'def-bg.png' },
    notes: [{ time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2000 }],
    source: 'custom'
  }, over || {});
}
function list(dir) {
  return fs.readdirSync(dir).filter(n => n.endsWith('.biasbeat')).sort();
}

test('file stem is readable and Windows-safe', () => {
  assert.equal(mapFileStem(makeMap()), 'tripleS - Lit Pop [Comeback]');
  assert.equal(
    mapFileStem(makeMap({ artist: 'A/B:C*D?', title: 'Hi. ', difficultyName: 'X|Y' })),
    'A B C D - Hi [X Y]');
  assert.ok(mapFileStem(makeMap({ title: 'x'.repeat(300) })).length <= 120);
});

test('migration writes one file per map, preserving id/audio/background refs', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  const maps = [makeMap(), makeMap({ id: 'map-2', difficultyName: 'Debut' })];
  const { maps: scanned, errors } = await store.migrate(maps);
  assert.deepEqual(errors, []);
  assert.deepEqual(list(dir), [
    'tripleS - Lit Pop [Comeback].biasbeat',
    'tripleS - Lit Pop [Debut].biasbeat'
  ]);
  assert.equal(scanned.length, 2);
  const one = scanned.find(m => m.id === 'map-1');
  assert.equal(one.audio.storedName, 'abc-litpop.mp3');
  assert.equal(one.background.storedName, 'def-bg.png');
  assert.equal(one.source, 'custom');
});

test('migration is resumable: existing file for an id wins', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  const file = path.join(dir, list(dir)[0]);
  const edited = parsers.parseStoredNative(fs.readFileSync(file, 'utf8'));
  edited.title = 'Edited In Explorer';
  fs.writeFileSync(file, parsers.serializeStoredNative(edited));
  const { maps } = await store.migrate([makeMap()]);
  assert.equal(maps.length, 1);
  assert.equal(maps[0].title, 'Edited In Explorer');
});

test('scan: deleted file = map gone, added file = map appears, corrupt skipped+reported', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap(), makeMap({ id: 'map-2', title: 'Other' })]);
  fs.unlinkSync(path.join(dir, 'tripleS - Other [Comeback].biasbeat'));
  fs.writeFileSync(path.join(dir, 'New - Song [Debut].biasbeat'),
    parsers.serializeStoredNative(makeMap({ id: 'map-3', artist: 'New', title: 'Song', difficultyName: 'Debut' })));
  fs.writeFileSync(path.join(dir, 'broken.biasbeat'), '{nope');
  const { maps, errors } = await store.scan();
  assert.deepEqual(maps.map(m => m.id).sort(), ['map-1', 'map-3']);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fileName, 'broken.biasbeat');
  assert.ok(fs.existsSync(path.join(dir, 'broken.biasbeat')),
    'corrupt file is never deleted');
});

test('sync: create/edit/import write files, in-game delete removes file', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.scan();
  await store.sync([makeMap()]);
  assert.deepEqual(list(dir), ['tripleS - Lit Pop [Comeback].biasbeat']);
  // Edit metadata -> file renamed, no duplicate left behind.
  await store.sync([makeMap({ difficultyName: 'Encore' })]);
  assert.deepEqual(list(dir), ['tripleS - Lit Pop [Encore].biasbeat']);
  // In-game delete -> file gone.
  await store.sync([]);
  assert.deepEqual(list(dir), []);
});

test('sync: same artist/title/difficulty collisions get suffixes, survivor kept', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.scan();
  const a = makeMap({ id: 'map-a' });
  const b = makeMap({ id: 'map-b' });
  await store.sync([a, b]);
  assert.deepEqual(list(dir), [
    'tripleS - Lit Pop [Comeback] (2).biasbeat',
    'tripleS - Lit Pop [Comeback].biasbeat'
  ]);
  // Delete the first in game: second survives (may take base name).
  await store.sync([b]);
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.id), ['map-b']);
  assert.equal(list(dir).length, 1);
});

test('sync does not resurrect externally deleted or overwrite externally edited maps', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  const a = makeMap({ id: 'map-a' });
  const b = makeMap({ id: 'map-b', title: 'Second' });
  await store.migrate([a, b]);
  // Explorer: delete a, edit b's title.
  fs.unlinkSync(path.join(dir, 'tripleS - Lit Pop [Comeback].biasbeat'));
  const bFile = path.join(dir, 'tripleS - Second [Comeback].biasbeat');
  const bEdited = parsers.parseStoredNative(fs.readFileSync(bFile, 'utf8'));
  bEdited.title = 'Second (explorer edit)';
  fs.writeFileSync(bFile, parsers.serializeStoredNative(bEdited));
  // A stale renderer save (e.g. a settings change) must respect both.
  const result = await store.sync([a, b]);
  assert.equal(result.externallyChanged, true);
  assert.ok(!fs.existsSync(path.join(dir, 'tripleS - Lit Pop [Comeback].biasbeat')));
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.title), ['Second (explorer edit)']);
});

test('sync preserves files added externally while running', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  fs.writeFileSync(path.join(dir, 'Dropped - In [Debut].biasbeat'),
    parsers.serializeStoredNative(makeMap({ id: 'map-x', artist: 'Dropped', title: 'In', difficultyName: 'Debut' })));
  await store.sync([makeMap()]); // renderer doesn't know map-x yet
  assert.ok(fs.existsSync(path.join(dir, 'Dropped - In [Debut].biasbeat')));
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.id).sort(), ['map-1', 'map-x']);
});

test('renamed file in Explorer is still found by id, no duplicate', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  fs.renameSync(path.join(dir, 'tripleS - Lit Pop [Comeback].biasbeat'),
    path.join(dir, 'my favourite map.biasbeat'));
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.id), ['map-1']);
  await store.sync(maps);
  assert.equal(list(dir).length, 1);
});

test('legacy map with invalid chart (duplicate notes) survives migration', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  const bad = makeMap({ notes: [{ time: 1000, lane: 0 }, { time: 1000, lane: 0 }] });
  const { maps, errors } = await store.migrate([bad]);
  assert.deepEqual(errors, []);
  assert.equal(maps.length, 1);
  const again = await store.scan();
  assert.equal(again.maps.length, 1, 'still there after restart scan');
});

test('duplicate ids in legacy data migrate once, no duplicate error', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  const { maps, errors } = await store.migrate([makeMap(), makeMap({ title: 'Copy' })]);
  assert.deepEqual(errors, []);
  assert.equal(maps.length, 1);
  assert.equal(list(dir).length, 1);
});

test('sync with a malformed map does not throw and preserves its file', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  await store.sync([makeMap({ notes: 'oops' })]);
  assert.deepEqual(list(dir), ['tripleS - Lit Pop [Comeback].biasbeat']);
  const { maps } = await store.scan();
  assert.equal(maps.length, 1);
});

test('file corrupted in Explorer heals from renderer copy on next save', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  fs.writeFileSync(path.join(dir, list(dir)[0]), '{broken');
  await store.sync([makeMap()]);
  const { maps, errors } = await store.scan();
  assert.deepEqual(errors, []);
  assert.equal(maps.length, 1);
  assert.equal(list(dir).length, 1, 'healed in place, no (2) copy');
});

test('Explorer rename sticks across stale saves until map is edited', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  fs.renameSync(path.join(dir, list(dir)[0]), path.join(dir, 'my favourite.biasbeat'));
  await store.sync([makeMap()]); // stale save, map unchanged
  assert.deepEqual(list(dir), ['my favourite.biasbeat']);
  await store.sync([makeMap({ difficultyName: 'Encore' })]); // edited in game
  assert.deepEqual(list(dir), ['tripleS - Lit Pop [Encore].biasbeat']);
});

test('scan reports unchanged when folder untouched (focus rescan fast path)', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap(), makeMap({ id: 'map-2', title: 'Other' })]);
  const again = await store.scan();
  assert.equal(again.unchanged, true);
  assert.equal(again.maps.length, 2);
  fs.unlinkSync(path.join(dir, 'tripleS - Other [Comeback].biasbeat'));
  const afterDelete = await store.scan();
  assert.equal(afterDelete.unchanged, false);
  assert.deepEqual(afterDelete.maps.map(m => m.id), ['map-1']);
  const settled = await store.scan();
  assert.equal(settled.unchanged, true);
});

test('applyChanges writes only changed maps and deletes by id', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  const a = makeMap({ id: 'map-a' });
  const b = makeMap({ id: 'map-b', title: 'Second' });
  await store.migrate([a, b]);
  const aFile = path.join(dir, 'tripleS - Lit Pop [Comeback].biasbeat');
  const aMtime = fs.statSync(aFile).mtimeMs;
  // Edit b only: a's file must not be rewritten.
  await store.applyChanges([makeMap({ id: 'map-b', title: 'Second', difficultyName: 'Encore' })], []);
  assert.deepEqual(list(dir), [
    'tripleS - Lit Pop [Comeback].biasbeat',
    'tripleS - Second [Encore].biasbeat'
  ]);
  assert.equal(fs.statSync(aFile).mtimeMs, aMtime);
  // External rename of a, then in-game delete by id still finds it.
  fs.renameSync(aFile, path.join(dir, 'renamed by explorer.biasbeat'));
  await store.applyChanges([], ['map-a']);
  assert.deepEqual(list(dir), ['tripleS - Second [Encore].biasbeat']);
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.id), ['map-b']);
});

test('applyChanges deletes every level of a set in one save', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([
    makeMap({ id: 'lvl-debut', difficultyName: 'Debut' }),
    makeMap({ id: 'lvl-spot', difficultyName: 'Spotlight' }),
    makeMap({ id: 'lvl-come', difficultyName: 'Comeback' }),
    makeMap({ id: 'keep', title: 'Other Song', difficultyName: 'Debut' })
  ]);
  assert.equal(list(dir).length, 4);
  // Delete-all-levels sends all ids at once.
  await store.applyChanges([], ['lvl-debut', 'lvl-spot', 'lvl-come']);
  assert.deepEqual(list(dir), ['tripleS - Other Song [Debut].biasbeat']);
  const { maps } = await store.scan();
  assert.deepEqual(maps.map(m => m.id), ['keep']);
});

test('applyChanges preserves unknown external files and malformed edits', async () => {
  const dir = tmpDir();
  const store = createMapFileStore(dir);
  await store.migrate([makeMap()]);
  fs.writeFileSync(path.join(dir, 'Dropped - In [Debut].biasbeat'),
    parsers.serializeStoredNative(makeMap({ id: 'map-x', artist: 'Dropped', title: 'In', difficultyName: 'Debut' })));
  await store.applyChanges([makeMap({ notes: 'oops' })], []);
  assert.ok(fs.existsSync(path.join(dir, 'Dropped - In [Debut].biasbeat')));
  assert.ok(fs.existsSync(path.join(dir, 'tripleS - Lit Pop [Comeback].biasbeat')));
});
