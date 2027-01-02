'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDataStore } = require('../src/core/dataStore.js');
const logic = require('../src/core/logic.js');
const skin = require('../src/core/skin.js');

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function tmpStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biasbeat-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: createDataStore(path.join(dir, 'data.json')) };
}

test('dataStore: save/load round-trip, backup written', async t => {
  const { dir, store } = tmpStore(t);
  assert.equal(await store.load(), null, 'first run: no data');
  await store.save({ settings: { musicVolume: 0.33 }, scores: {} });
  assert.deepEqual(await store.load(), { settings: { musicVolume: 0.33 }, scores: {} });
  assert.ok(fs.existsSync(path.join(dir, 'data.json.bak')), 'backup exists');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'data.json.bak'), 'utf8')),
    { settings: { musicVolume: 0.33 }, scores: {} });
});

test('dataStore: concurrent saves serialize, last payload wins intact', async t => {
  const { store } = tmpStore(t);
  const saves = [];
  for (let i = 0; i < 25; i++) saves.push(store.save({ n: i, pad: 'x'.repeat(5000) }));
  await Promise.all(saves);
  await store.flush();
  const loaded = await store.load();
  assert.equal(loaded.n, 24);
  assert.equal(loaded.pad.length, 5000);
});

test('dataStore: payload is snapshotted at save() time', async t => {
  const { store } = tmpStore(t);
  const data = { settings: { musicVolume: 0.5 } };
  const pending = store.save(data);
  data.settings.musicVolume = 0.99; // mutate after queueing
  await pending;
  assert.equal((await store.load()).settings.musicVolume, 0.5);
});

test('dataStore: corrupt data.json falls back to backup + quarantines', async t => {
  const { dir, store } = tmpStore(t);
  await store.save({ settings: { offsetMs: -45 } });
  fs.writeFileSync(path.join(dir, 'data.json'), '{"settings":{"offsetMs":'); // truncated
  const loaded = await store.load();
  assert.equal(loaded.settings.offsetMs, -45, 'recovered from backup');
  const files = fs.readdirSync(dir);
  assert.ok(files.some(f => f.startsWith('data.json.corrupt-')), 'corrupt file quarantined');
  // Main file restored from backup, so the next load is clean too.
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'))
    .settings.offsetMs, -45);
});

test('dataStore: missing main file recovers from backup; both gone = null', async t => {
  const { dir, store } = tmpStore(t);
  await store.save({ ok: 1 });
  fs.rmSync(path.join(dir, 'data.json'));
  assert.deepEqual(await store.load(), { ok: 1 });
  fs.rmSync(path.join(dir, 'data.json'));
  fs.rmSync(path.join(dir, 'data.json.bak'));
  assert.equal(await store.load(), null);
});

test('full settings object survives save -> load -> merge unchanged', async t => {
  const { store } = tmpStore(t);
  const custom = logic.mergeSettings(null);
  Object.assign(custom, {
    scrollSpeed: 1.9, offsetMs: -72, musicVolume: 0.33, sfxVolume: 0.44,
    masterVolume: 0.66, previewVolume: 0.22, hitsoundStyle: 'creamy',
    customHitsound: { name: 'my-pop.wav', dataUrl: 'data:audio/wav;base64,UklGRg==' },
    muteOnBlur: true, skin: 'sky-pop', bgDim: 0.61, bgBlur: 7,
    judgementY: 0.35, showEarlyLate: false, showHitError: false,
    showCombo: false, comboSize: 1.4, judgementSize: 0.8,
    countdownMs: 2500, countInBeats: 8, countInVolume: 0.31,
    laneCover: 0.25, effects: 'high', noteSize: 1.3, laneWidthScale: 1.15,
    showFps: true, fpsCap: '240', fullscreen: true, reduceMotion: true, uiScale: 1.1,
    noFail: true, rate: 1.1, mirror: true, random: true,
    autoCheckUpdates: false, pauseKey: 'KeyP', restartKey: 'KeyR',
    keybinds4: ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
    keybinds7: ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyJ', 'KeyK', 'KeyL']
  });
  custom.activeSkin = skin.sanitizeSkin({
    name: 'Persist Test', basePreset: 'sky-pop',
    laneColors4: ['#00ff00', '#ff00ff', '#ffff00', '#00ffff'],
    noteShape: 'diamond', receptorStyle: 'ring',
    images: { tap: { dataUrl: PNG_1PX, name: 'note.png' } }
  }, 'sky-pop');
  custom.customSkins = [{ id: 'skin-test-1', skin: skin.cloneSkin(custom.activeSkin) }];
  custom.activeCustomSkinId = 'skin-test-1';

  await store.save({ settings: custom, scores: {}, customMaps: [],
    tutorialDone: { 'tutorial-1': true }, seenTutorialPrompt: true });
  const loaded = await store.load();
  const restored = logic.mergeSettings(loaded.settings);
  // 2.0: Binder becomes the active skin on load; saved-skin data
  // (colors/image) is kept dormant, everything else round-trips.
  const expected = Object.assign({}, custom, {
    skin: 'photocard-binder', activeCustomSkinId: null,
    activeSkin: skin.presetSkin('photocard-binder') });
  assert.deepEqual(restored, expected,
    'every setting incl. dormant saved skins/keybinds round-trips');
});

test('upgrade v1.8.3 -> 2.0.0: settings/scores/favourites preserved, Binder default', async t => {
  const { store } = tmpStore(t);
  // A v1.8.3 public data.json: custom skin active, scores,
  // favourites, bias pick, keybinds (maps live in maps/ since
  // v1.8.1 and are untouched by settings migration).
  const v183 = {
    settings: {
      scrollSpeed: 1.7, offsetMs: -35, musicVolume: 0.42,
      hitsoundStyle: 'creamy', skin: 'mint-stage',
      activeSkin: skin.presetSkin('mint-stage'),
      customSkins: [{ id: 'mine', skin: skin.presetSkin('sky-pop') }],
      activeCustomSkinId: 'mine', biasArtist: 'tripleS',
      keybinds4: ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
      noteSize: 1.45, adminTestChannel: true, shortsMode: true
    },
    scores: { 'map-1': { score: 987654, accuracy: 0.991, grade: 'S' } },
    favourites: ['set-key-1', 'set-key-2'],
    tutorialDone: { 'tutorial-1': true }
  };
  await store.save(v183);
  const loaded = await store.load();
  // Public 2.0.0 load path (ADMIN_BUILD false).
  const s = logic.mergeSettings(loaded.settings, '2.0.0', false);
  assert.equal(s.scrollSpeed, 1.7);
  assert.equal(s.offsetMs, -35);
  assert.equal(s.musicVolume, 0.42);
  assert.equal(s.hitsoundStyle, 'creamy');
  assert.equal(s.biasArtist, 'tripleS');
  assert.deepEqual(s.keybinds4, v183.settings.keybinds4);
  assert.equal(s.noteSize, 1.45);
  assert.equal(s.skin, 'photocard-binder');
  assert.equal(s.activeSkin.basePreset, 'photocard-binder');
  assert.equal(s.binderDarkMode, false);
  assert.equal(s.binderNoteShape, 'bar');
  assert.equal(s.customSkins.length, 1, 'saved skin kept dormant');
  assert.equal(s.activeCustomSkinId, null);
  assert.equal(s.adminTestChannel, false, 'admin channel never public');
  assert.equal(s.shortsMode, false, 'Shorts never public');
  assert.deepEqual(loaded.scores, v183.scores);
  assert.deepEqual(loaded.favourites, v183.favourites);
  assert.deepEqual(loaded.tutorialDone, v183.tutorialDone);
});
