'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const skin = require('../src/core/skin.js');
const logic = require('../src/core/logic.js');

// 1x1 transparent PNG.
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('presets: 11 skins, 4K colors are first four of 7K (pre-v1.4 look)', () => {
  assert.equal(skin.PRESET_IDS.length, 11);
  for (const id of skin.PRESET_IDS) {
    const s = skin.presetSkin(id);
    assert.equal(s.laneColors7.length, 7);
    assert.deepEqual(s.laneColors4, s.laneColors7.slice(0, 4));
    assert.equal(s.receptorFollowLane, true);
    // Only the v1.7 Seoul Neon default shows its judgement glow line.
    assert.equal(s.judgementLine.show, id === 'seoul-neon' || id === 'photocard-binder');
  }
  // v1.7: Seoul Neon is the A2 playfield default (wide rounded bar
  // notes, glowing outline receptors, dark lane field); the other
  // original presets keep the pre-v1.4 look.
  const seoul = skin.presetSkin('seoul-neon');
  assert.deepEqual(seoul.laneColors4, ['#ff4fa3', '#7c5cff', '#ffd166', '#38b6ff']);
  assert.equal(seoul.noteShape, 'rounded');
  assert.equal(seoul.receptorStyle, 'outline');
  assert.ok(seoul.playfield.opacity >= 0.8, 'dark lane field');
  assert.equal(seoul.judgementLine.style, 'glow');
  for (const id of skin.PRESET_IDS.slice(1, 7)) {
    const s = skin.presetSkin(id);
    assert.equal(s.noteShape, 'rounded');
    assert.equal(s.receptorStyle, 'outline');
    assert.equal(s.playfield.opacity, 0);
  }
  assert.equal(skin.presetSkin('mania-classic').noteShape, 'bar');
  assert.ok(skin.presetSkin('tournament-dark').playfield.opacity > 0.5);
  assert.equal(skin.presetSkin('pastel-pop').noteShape, 'circle');
  assert.equal(skin.presetSkin('nope').basePreset, 'seoul-neon');
  // Lightstick's old '#fff' normalizes to #ffffff.
  assert.equal(skin.presetSkin('lightstick').laneColors7[6], '#ffffff');
});

test('sanitizeSkin: validates colors, enums, ranges; drops junk', () => {
  const s = skin.sanitizeSkin({
    name: '  Garish  ', basePreset: 'mint-stage',
    laneColors4: ['#F00', 'red', '#123456', null, '#000000'],
    laneColors7: 'nope',
    noteShape: 'star', receptorStyle: 'ring', receptorSize: 99,
    judgementLine: { show: true, style: 'wavy', color: '#0f0', opacity: 5 },
    playfield: { color: 'blue', opacity: -1 },
    judgementColors: { Perfect: '#abcdef', Miss: 'junk' },
    hitEffect: 'explosion', hitEffectColorMode: 'fixed',
    images: { tap: { dataUrl: PNG_1PX, name: 'note.png' },
      receptor: { dataUrl: 'data:image/jpeg;base64,/9j/abc', name: 'x.jpg' },
      holdBody: { dataUrl: 'data:image/png;base64,notapngsignature', name: 'y.png' } },
    evil: '<script>'
  });
  assert.equal(s.name, 'Garish');
  assert.deepEqual(s.laneColors4, ['#ff0000', skin.PRESETS['mint-stage'].laneColors7[1], '#123456',
    skin.PRESETS['mint-stage'].laneColors7[3]]);
  assert.deepEqual(s.laneColors7, skin.PRESETS['mint-stage'].laneColors7);
  assert.equal(s.noteShape, 'rounded');
  assert.equal(s.receptorStyle, 'ring');
  assert.equal(s.receptorSize, 1.8);
  assert.equal(s.judgementLine.style, 'solid');
  assert.equal(s.judgementLine.color, '#00ff00');
  assert.equal(s.judgementLine.opacity, 1);
  assert.equal(s.playfield.color, '#000000');
  assert.equal(s.playfield.opacity, 0);
  assert.equal(s.judgementColors.Perfect, '#abcdef');
  assert.equal(s.judgementColors.Miss, skin.DEFAULT_JUDGEMENT_COLORS.Miss);
  assert.equal(s.hitEffect, 'burst');
  assert.equal(s.hitEffectColorMode, 'fixed');
  assert.equal(s.images.tap.name, 'note.png');
  assert.equal(s.images.receptor, null, 'jpeg rejected');
  assert.equal(s.images.holdBody, null, 'bad PNG signature rejected');
  assert.equal(s.evil, undefined);
  assert.equal(skin.sanitizeSkin(null).name, 'Seoul Neon');
  assert.equal(skin.sanitizeSkin('garbage').basePreset, 'seoul-neon');
});

test('color mapping: 4K vs 7K lane index, receptor follow/custom', () => {
  const s = skin.presetSkin('seoul-neon');
  s.laneColors4 = ['#111111', '#222222', '#333333', '#444444'];
  s.laneColors7 = ['#a11111', '#a22222', '#a33333', '#a44444', '#a55555', '#a66666', '#a77777'];
  assert.equal(skin.laneColor(s, 4, 2), '#333333');
  assert.equal(skin.laneColor(s, 7, 2), '#a33333');
  assert.equal(skin.laneColor(s, 7, 6), '#a77777');
  assert.equal(skin.laneColor(s, 4, 99), '#444444', 'clamped');
  assert.equal(skin.receptorColor(s, 4, 1), '#222222', 'follows lane');
  s.receptorFollowLane = false;
  s.receptorColors4[1] = '#999999';
  assert.equal(skin.receptorColor(s, 4, 1), '#999999');
  s.hitEffectColorMode = 'fixed';
  s.hitEffectColor = '#010203';
  assert.equal(skin.hitEffectColor(s, 4, 0), '#010203');
  s.hitEffectColorMode = 'lane';
  assert.equal(skin.hitEffectColor(s, 7, 4), '#a55555');
});

test('images: per-lane override wins, all-lanes fallback', () => {
  const s = skin.presetSkin('seoul-neon');
  s.images.tap = { dataUrl: PNG_1PX, name: 'all.png' };
  s.images.tapByLane[2] = { dataUrl: PNG_1PX, name: 'lane3.png' };
  assert.equal(skin.imageFor(s, 'tap', 2).name, 'lane3.png');
  assert.equal(skin.imageFor(s, 'tap', 0).name, 'all.png');
  assert.equal(skin.imageFor(s, 'receptor', 0), null);
  assert.ok(skin.skinImageBytes(s) > 0);
});

test('export/import round-trip incl. embedded image', () => {
  const s = skin.presetSkin('violet-encore');
  s.name = 'My Garish Skin!';
  s.noteShape = 'diamond';
  s.laneColors4[0] = '#00ff00';
  s.images.tap = { dataUrl: PNG_1PX, name: 'note.png' };
  const text = skin.exportSkin(s);
  const back = skin.importSkin(text);
  assert.deepEqual(back, skin.sanitizeSkin(s));
  assert.equal(skin.skinFileName(s), 'my-garish-skin.biasbeat-skin.json');
  // Bare skin object also imports; junk throws friendly errors.
  assert.equal(skin.importSkin(JSON.stringify(s)).name, 'My Garish Skin!');
  assert.throws(() => skin.importSkin('not json'), /not valid JSON/);
  assert.throws(() => skin.importSkin('{"format":"other"}'), /not a Bias Beat skin/);
  assert.throws(() => skin.importSkin(''), /empty/);
});

test('custom skins list: dedupes ids, caps count, sanitizes', () => {
  const list = skin.sanitizeCustomSkins([
    { id: 'a', skin: { name: 'One' } },
    { id: 'a', skin: { name: 'Dupe' } },
    { id: 'bad id!', skin: { name: 'Nope' } },
    { skin: { name: 'No id' } },
    'garbage'
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].skin.name, 'One');
  assert.deepEqual(skin.sanitizeCustomSkins(null), []);
});

test('settings migration: 2.0 Binder default; saved custom skin data survives dormant', () => {
  const old = logic.mergeSettings({ skin: 'sky-pop', scrollSpeed: 1.4 });
  assert.equal(old.skin, 'photocard-binder');
  assert.deepEqual(old.activeSkin, skin.presetSkin('photocard-binder'));
  assert.equal(old.scrollSpeed, 1.4, 'non-skin settings preserved');
  assert.deepEqual(old.customSkins, []);
  assert.equal(old.activeCustomSkinId, null);
  assert.equal(old.countInBeats, 4, 'count-in defaults on');
  assert.equal(old.countInVolume, 0.8);

  const custom = skin.presetSkin('seoul-neon');
  custom.name = 'Mine';
  custom.laneColors4[0] = '#00ff00';
  const saved = logic.mergeSettings({
    skin: 'seoul-neon', activeSkin: custom,
    customSkins: [{ id: 'skin-1', skin: custom }],
    activeCustomSkinId: 'skin-1', countInBeats: 8, countInVolume: 0.3
  });
  assert.equal(saved.activeSkin.basePreset, 'photocard-binder');
  assert.equal(saved.activeCustomSkinId, null, 'saved skin no longer active');
  assert.equal(saved.customSkins[0].skin.name, 'Mine', 'saved skin data kept dormant');
  assert.equal(saved.customSkins[0].skin.laneColors4[0], '#00ff00');
  assert.equal(saved.countInBeats, 8);
  assert.equal(saved.countInVolume, 0.3);

  const bad = logic.mergeSettings({ activeCustomSkinId: 'ghost', countInBeats: 3, countInVolume: 9 });
  assert.equal(bad.activeCustomSkinId, null);
  assert.equal(bad.countInBeats, 4);
  assert.equal(bad.countInVolume, 1);
  assert.equal(logic.mergeSettings({ countInBeats: 0 }).countInBeats, 0);
});

test('countInSchedule: clicks on beat grid, last before first downbeat', () => {
  // 120 BPM, offset 0: beats every 500ms, anchor 0.
  assert.deepEqual(logic.countInSchedule({ bpm: 120, offsetMs: 0, beats: 4 }), [
    { songMs: -2000, count: 4, accent: 'first' },
    { songMs: -1500, count: 3, accent: null },
    { songMs: -1000, count: 2, accent: null },
    { songMs: -500, count: 1, accent: 'final' }
  ]);
  // LOVE DIVE-like: 118 BPM, offset 366. Beat = 508.47ms; anchor 366.
  const clicks = logic.countInSchedule({ bpm: 118, offsetMs: 366, beats: 4 });
  const beatMs = 60000 / 118;
  clicks.forEach((c, i) => {
    const gridBeat = 366 + Math.round((c.songMs - 366) / beatMs) * beatMs;
    assert.ok(Math.abs(c.songMs - gridBeat) <= 1, 'click ' + i + ' on grid');
    assert.ok(c.songMs < 0, 'click before song start / first note');
  });
  assert.ok(Math.abs((366 - clicks[3].songMs) - beatMs) <= 1, 'final click one beat before downbeat');
  // Offset larger than a beat normalizes by whole beats (same grid).
  const wrapped = logic.countInSchedule({ bpm: 120, offsetMs: 1394, beats: 2 });
  assert.deepEqual(wrapped.map(c => c.songMs), [-606, -106]); // phase 394
  // Negative offset likewise.
  assert.deepEqual(logic.countInSchedule({ bpm: 120, offsetMs: -100, beats: 2 })
    .map(c => c.songMs), [-600, -100]); // phase 400
  // Off / invalid.
  assert.deepEqual(logic.countInSchedule({ bpm: 120, offsetMs: 0, beats: 0 }), []);
  assert.deepEqual(logic.countInSchedule({ bpm: 120, offsetMs: 0, beats: 3 }), []);
  assert.equal(logic.countInSchedule({ bpm: 60, offsetMs: 0, beats: 8 }).length, 8);
  // Rate: clicks are song-ms; audio clock divides by rate, so at
  // 1.25x the wall-clock gap is beatMs/1.25 (BPM x rate) and the
  // final click still lands one song-beat before the downbeat.
  const c = logic.countInSchedule({ bpm: 120, offsetMs: 0, beats: 4 });
  const wallGap = (c[3].songMs - c[2].songMs) / 1.25;
  assert.equal(wallGap, 400);
});

test('countInDisplay + lead-in extension', () => {
  const clicks = logic.countInSchedule({ bpm: 120, offsetMs: 0, beats: 4 });
  assert.equal(logic.countInDisplay(clicks, -2600).count, 4);
  assert.equal(logic.countInDisplay(clicks, -2000).count, 4);
  assert.equal(logic.countInDisplay(clicks, -2000).pulse, 1);
  assert.equal(logic.countInDisplay(clicks, -1400).count, 3);
  assert.equal(logic.countInDisplay(clicks, -100).count, 1);
  assert.equal(logic.countInDisplay(clicks, 0), null);
  assert.equal(logic.countInDisplay([], -100), null);
  // Lead-in stretches to fit count-in (first click -2000 -> 2300).
  assert.equal(logic.leadInMs({ countdownMs: 0, firstNoteMs: 300, scrollSpeed: 1.15,
    countInFirstClickMs: -2000 }), 2300);
  // 8 beats at 60 BPM exceeds the old 3.2s cap.
  assert.equal(logic.leadInMs({ countdownMs: 1800, firstNoteMs: 5000, scrollSpeed: 1.15,
    countInFirstClickMs: -8000 }), 8300);
  // No count-in: previous behaviour.
  assert.ok(logic.leadInMs({ countdownMs: 0, firstNoteMs: 300, scrollSpeed: 1.15 }) >= 1200);
});

test('v1.7 migration flags still set; 2.0 active skin is Binder', () => {
  // Reconstruct an untouched pre-v1.7 Seoul Neon save (explicit old values).
  const legacy = skin.presetSkin('seoul-neon');
  legacy.playfield = { color: '#000000', opacity: 0 };
  legacy.judgementLine = { show: false, style: 'solid', color: '#ffffff', opacity: 0.5 };
  legacy.laneTint = { alternate: true, color: '#ffffff', opacity: 0.045 };
  legacy.laneSeparators = { show: true, color: '#ffffff', opacity: 0.10 };
  assert.equal(skin.isLegacySeoulDefault(legacy), true);
  const migrated = logic.mergeSettings({ skin: 'seoul-neon', activeSkin: legacy });
  assert.equal(migrated.activeSkin.basePreset, 'photocard-binder');
  assert.equal(migrated.activeSkin.judgementLine.show, true);
  assert.equal(migrated.photocardSkinMigrated, true);
  const recreated = logic.mergeSettings({
    skin: 'seoul-neon', activeSkin: legacy, photocardSkinMigrated: true });
  assert.equal(recreated.activeSkin.basePreset, 'photocard-binder');
  const custom = JSON.parse(JSON.stringify(legacy));
  custom.laneColors4[0] = '#00ff00';
  assert.equal(skin.isLegacySeoulDefault(custom), false);
  const kept = logic.mergeSettings({ skin: 'seoul-neon', activeSkin: custom,
    customSkins: [{ id: 'c1', skin: custom }], activeCustomSkinId: 'c1' });
  assert.equal(kept.activeSkin.basePreset, 'photocard-binder');
  assert.equal(kept.customSkins[0].skin.laneColors4[0], '#00ff00',
    'custom skin data survives dormant');
  // Partial/garbage skin data sanitizes onto the new Seoul default.
  assert.ok(skin.sanitizeSkin({}).playfield.opacity >= 0.8);
});

test('photocard-binder preset: bar singles, bar receptors, light field', () => {
  const s = skin.presetSkin('photocard-binder');
  assert.equal(s.noteShape, 'bar');
  assert.equal(s.receptorStyle, 'bar');
  assert.equal(s.playfield.color, '#fff0f7');
  assert.equal(s.comboColor, '#7a3b69');
  assert.equal(skin.sanitizeSkin(s).basePreset, 'photocard-binder');
});

test('diamond receptor style sanitizes and persists in skin data', () => {
  const s = skin.sanitizeSkin({ basePreset: 'photocard-binder', noteShape: 'diamond', receptorStyle: 'diamond' });
  assert.equal(s.noteShape, 'diamond');
  assert.equal(s.receptorStyle, 'diamond');
});
