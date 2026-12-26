const { test } = require('node:test');
const assert = require('node:assert');
const hs = require('../src/core/hitsound.js');
const logic = require('../src/core/logic.js');

test('hitsound: Stream Pop is the default style', () => {
  assert.equal(hs.DEFAULT_HITSOUND_STYLE, 'pop');
  assert.deepEqual(hs.HITSOUND_STYLES, ['pop', 'pro', 'tick', 'punch', 'clap',
    'thock', 'rim', 'glass', 'argon', 'neon', 'classic', 'soft', 'click', 'off']);
  for (const id of hs.HITSOUND_STYLES) {
    assert.ok(hs.HITSOUND_LABELS[id], 'label for ' + id);
    assert.ok(hs.HITSOUND_DESCRIPTIONS[id], 'description for ' + id);
  }
  assert.equal(logic.DEFAULT_SETTINGS.hitsoundStyle, 'pop');
  assert.equal(logic.mergeSettings(null).hitsoundStyle, 'pop');
});

test('hitsound: pro is a narrowband ~2.2kHz resonant click', () => {
  const voice = hs.hitsoundVoice('pro', { judgement: 'Perfect' });
  const fund = voice.layers[0];
  assert.ok(fund.freq >= 2000 && fund.freq <= 2500, 'fundamental ~2.2kHz');
  assert.ok(fund.attackSec <= 0.0005, 'peak within 0.5ms');
  assert.ok(hs.voiceDurationSec(voice) >= 0.1 && hs.voiceDurationSec(voice) <= 0.14,
    'ring ~120ms like measured reference');
  // Narrowband: no low-frequency body layers.
  for (const l of voice.layers) {
    if (l.kind === 'osc') assert.ok(l.freq >= 1500, 'no low end');
  }
  assert.ok(hs.peakBound(voice) > hs.peakBound(hs.hitsoundVoice('neon', {})),
    'pro more present than neon');
  assert.ok(hs.peakBound(voice) <= 0.8, 'headroom kept');
});

test('hitsound migration: old classic/missing -> neon once, choices kept', () => {
  // Pre-v1.4.9 saves have no migration flag.
  assert.equal(logic.mergeSettings({ hitsoundStyle: 'classic' }).hitsoundStyle, 'pop');
  assert.equal(logic.mergeSettings({}).hitsoundStyle, 'pop');
  assert.equal(logic.mergeSettings({ hitsoundStyle: 'airhorn' }).hitsoundStyle, 'pop');
  // Deliberate non-default choices survive the upgrade.
  for (const style of ['soft', 'click', 'off']) {
    assert.equal(logic.mergeSettings({ hitsoundStyle: style }).hitsoundStyle, style);
  }
  // After migration, re-selecting classic sticks (flag is saved).
  const migrated = logic.mergeSettings({ hitsoundStyle: 'neon' });
  assert.equal(migrated.hitsoundStyle, 'pop', 'neon default moves to current default once');
  assert.equal(migrated.hitsoundStyleMigratedV2, true);
  const reselected = Object.assign({}, migrated, { hitsoundStyle: 'neon' });
  assert.equal(logic.mergeSettings(reselected).hitsoundStyle, 'neon',
    're-selecting neon sticks');
});

test('hitsound migration V3: pro default -> pop once, choices kept', () => {
  // v1.6.1 save on the Pro Click default (no V3 flag yet).
  const migrated = logic.mergeSettings({
    hitsoundStyle: 'pro', hitsoundStyleMigrated: true, hitsoundStyleMigratedV2: true
  });
  assert.equal(migrated.hitsoundStyle, 'pop', 'pro default moves to pop once');
  assert.equal(migrated.hitsoundStyleMigratedV3, true);
  // Re-selecting Pro after the move sticks.
  const reselected = Object.assign({}, migrated, { hitsoundStyle: 'pro' });
  assert.equal(logic.mergeSettings(reselected).hitsoundStyle, 'pro',
    're-selecting pro sticks');
  // Deliberate picker choices from v1.6.1 are kept.
  for (const style of ['tick', 'punch', 'clap', 'thock', 'rim', 'glass',
    'argon', 'neon', 'soft', 'click', 'off']) {
    assert.equal(logic.mergeSettings({
      hitsoundStyle: style, hitsoundStyleMigrated: true, hitsoundStyleMigratedV2: true
    }).hitsoundStyle, style, style + ' kept');
  }
});

test('hitsound: neon attack is sub-millisecond, decay stream-safe', () => {
  const voice = hs.hitsoundVoice('neon', { judgement: 'Perfect' });
  assert.ok(voice.layers.length >= 4, 'layered voice');
  const first = voice.layers[0];
  assert.ok(first.attackSec <= 0.001, 'timing edge attack <=1ms, got ' + first.attackSec);
  assert.equal(first.delaySec, 0, 'no leading delay');
  assert.ok(hs.voiceDurationSec(voice) <= 0.1,
    'ordinary hit decays within 100ms, got ' + hs.voiceDurationSec(voice));
  for (const l of voice.layers) {
    assert.ok(l.attackSec <= 0.002, 'every layer attacks fast');
    assert.ok(l.peak > 0 && l.decaySec > l.attackSec);
  }
});

test('hitsound: neon is far more present than classic, gain-staged', () => {
  const neon = hs.hitsoundVoice('neon', { judgement: 'Perfect' });
  const classic = hs.hitsoundVoice('classic', { judgement: 'Perfect' });
  assert.ok(hs.peakBound(neon) > hs.peakBound(classic) * 3,
    'neon peak bound ' + hs.peakBound(neon) + ' vs classic ' + hs.peakBound(classic));
  assert.ok(hs.peakBound(neon) <= 0.75, 'single voice leaves headroom');
  // At the default sfx volume (0.5) the worst-case peak is ~0.33,
  // clearly audible over music at 0.8 without clipping.
  assert.ok(hs.peakBound(neon) * logic.DEFAULT_SETTINGS.sfxVolume <= 0.38);
});

test('hitsound: judgement changes brightness, not timing', () => {
  const marvelous = hs.hitsoundVoice('neon', { judgement: 'Marvelous' });
  const good = hs.hitsoundVoice('neon', { judgement: 'Good' });
  assert.equal(marvelous.layers.length, good.layers.length);
  for (let i = 0; i < marvelous.layers.length; i++) {
    assert.equal(marvelous.layers[i].attackSec, good.layers[i].attackSec);
    assert.equal(marvelous.layers[i].decaySec, good.layers[i].decaySec);
  }
  assert.ok(hs.peakBound(marvelous) > hs.peakBound(good));
  const bad = hs.hitsoundVoice('neon', { judgement: 'Bad' });
  assert.ok(hs.peakBound(bad) < hs.peakBound(good), 'bad is duller/quieter');
});

test('hitsound: combo milestone shimmer only every 100', () => {
  const plain = hs.hitsoundVoice('neon', { judgement: 'Perfect', combo: 99 });
  const milestone = hs.hitsoundVoice('neon', { judgement: 'Perfect', combo: 100 });
  assert.ok(milestone.layers.length > plain.layers.length);
  assert.ok(hs.voiceDurationSec(milestone) <= 0.25);
  assert.equal(hs.hitsoundVoice('neon', { judgement: 'Perfect', combo: 0 }).layers.length,
    plain.layers.length);
});

test('hitsound: hold-release tick is distinct and softer', () => {
  const hit = hs.hitsoundVoice('neon', { judgement: 'Perfect' });
  const release = hs.hitsoundVoice('neon', { kind: 'hold-release' });
  assert.ok(release.layers.length > 0);
  assert.ok(hs.peakBound(release) < hs.peakBound(hit) * 0.6);
  // Legacy styles stay silent on release, as before v1.4.9.
  assert.equal(hs.hitsoundVoice('classic', { kind: 'hold-release' }).layers.length, 0);
});

test('hitsound: legacy styles preserved exactly for A/B', () => {
  const classic = hs.hitsoundVoice('classic', { judgement: 'Perfect' });
  assert.equal(classic.layers.length, 1);
  assert.equal(classic.layers[0].freq, 1320);
  assert.equal(classic.layers[0].peak, 0.12);
  assert.equal(hs.hitsoundVoice('soft', {}).layers[0].freq, 880);
  assert.equal(hs.hitsoundVoice('click', {}).layers[0].freq, 2200);
  assert.equal(hs.hitsoundVoice('off', {}).layers.length, 0);
  assert.equal(hs.hitsoundVoice('nonsense', {}).layers.length,
    hs.hitsoundVoice(hs.DEFAULT_HITSOUND_STYLE, {}).layers.length);
});

test('hitsound: chord gain staging bounds a 4-note chord', () => {
  assert.equal(hs.chordGain(0), 1);
  assert.ok(hs.chordGain(1) < 1 && hs.chordGain(3) >= 0.45);
  const single = hs.peakBound(hs.hitsoundVoice('neon', { judgement: 'Perfect' }));
  const chordBound = single * (hs.chordGain(0) + hs.chordGain(1) +
    hs.chordGain(2) + hs.chordGain(3));
  // Worst case (perfect phase alignment, impossible with noise)
  // at default sfx volume stays under full scale; the renderer
  // limiter covers music summed on top.
  assert.ok(chordBound * logic.DEFAULT_SETTINGS.sfxVolume < 1.0,
    'chord bound ' + chordBound);
});

test('hitsound: envelope attacks fast and decays to silence', () => {
  const voice = hs.hitsoundVoice('neon', { judgement: 'Perfect' });
  const edge = voice.layers[0];
  assert.equal(hs.envelopeAt(edge, 0), 0);
  assert.ok(hs.envelopeAt(edge, edge.attackSec) >= edge.peak * 0.99);
  assert.ok(hs.envelopeAt(edge, 0.001) >= edge.peak * 0.8);
  assert.ok(hs.envelopeAt(edge, 0.02) <= 0.001);
  assert.ok(hs.envelopeAt(edge, 0.01) < hs.envelopeAt(edge, 0.002));
});


test('hitsound: v1.6.1 family options are present, safe and distinct', () => {
  const families = ['tick', 'punch', 'pop', 'clap', 'thock', 'rim', 'glass', 'argon'];
  for (const style of families) {
    const voice = hs.hitsoundVoice(style, { judgement: 'Perfect' });
    assert.ok(voice.layers.length >= 3, style + ' layered');
    // Timing transient at t=0 with fast attack (osu! <=5ms guidance).
    assert.ok(voice.layers.some(l => (l.delaySec || 0) === 0 && l.attackSec <= 0.001),
      style + ' timing edge');
    assert.ok(hs.peakBound(voice) <= 1.0, style + ' headroom ' + hs.peakBound(voice));
    assert.ok(hs.voiceDurationSec(voice) <= 0.18, style + ' stream-safe decay');
    // Hold release + Bad speak the shared feedback language.
    assert.ok(hs.hitsoundVoice(style, { kind: 'hold-release' }).layers.length > 0,
      style + ' hold tick');
    assert.ok(hs.hitsoundVoice(style, { judgement: 'Bad' }).layers.length > 0,
      style + ' bad thud');
    // Deliberate choice survives settings merge; default stays pro.
    assert.equal(logic.mergeSettings({ hitsoundStyle: style }).hitsoundStyle, style);
  }
  // Character anchors: tick is shortest/highest, thock is lowest.
  assert.ok(hs.voiceDurationSec(hs.hitsoundVoice('tick', {})) <
    hs.voiceDurationSec(hs.hitsoundVoice('glass', {})));
  const thockFund = Math.min(...hs.hitsoundVoice('thock', {}).layers
    .filter(l => l.kind === 'osc').map(l => l.freq));
  assert.ok(thockFund <= 250, 'thock fundamental low');
});
