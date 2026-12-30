const { test } = require('node:test');
const assert = require('node:assert');
const hs = require('../src/core/hitsound.js');
const logic = require('../src/core/logic.js');

test('hitsound: Stream Pop is the only built-in style', () => {
  assert.deepEqual(hs.HITSOUND_STYLES, ['pop']);
  assert.equal(hs.DEFAULT_HITSOUND_STYLE, 'pop');
  assert.equal(hs.HITSOUND_LABELS.pop, 'Stream Pop');
  assert.equal(logic.DEFAULT_SETTINGS.hitsoundStyle, 'pop');
  assert.equal(logic.DEFAULT_SETTINGS.customHitsound, null);
});

test('hitsound migration: every saved style becomes Stream Pop', () => {
  for (const style of ['pro', 'tick', 'punch', 'clap', 'thock', 'rim',
    'glass', 'argon', 'neon', 'classic', 'soft', 'click', 'off',
    'airhorn', undefined, null]) {
    assert.equal(logic.mergeSettings({ hitsoundStyle: style }).hitsoundStyle,
      'pop', String(style) + ' -> pop');
  }
  const merged = logic.mergeSettings({ hitsoundStyle: 'pro' });
  assert.equal(merged.hitsoundStyleMigrated, undefined);
  assert.equal(merged.hitsoundStyleMigratedV3, undefined);
});

test('hitsound: same Stream Pop layers for tap, hold head/tick/tail', () => {
  const tap = hs.hitsoundVoice('pop', { judgement: 'Perfect', kind: 'hit' });
  const tail = hs.hitsoundVoice('pop', { kind: 'hold-release' });
  const tick = hs.hitsoundVoice('pop', { kind: 'hold-tick' });
  // Identical sound: same layers, only gain differs.
  assert.deepEqual(tail.layers, tap.layers);
  assert.deepEqual(tick.layers, tap.layers);
  assert.ok(tail.gain < tap.gain && tail.gain > tap.gain * 0.7,
    'tail slightly softer');
  assert.ok(tick.gain < tap.gain * 0.5, 'ticks quiet');
  // Legacy style names cannot resurrect removed sounds.
  for (const style of ['pro', 'neon', 'classic', 'off', 'nonsense']) {
    assert.deepEqual(hs.hitsoundVoice(style, { judgement: 'Perfect' }).layers,
      tap.layers, style + ' plays Stream Pop');
  }
});

test('hitsound: pop attack is fast, decay stream-safe, gain-staged', () => {
  const voice = hs.hitsoundVoice('pop', { judgement: 'Perfect' });
  assert.ok(voice.layers.every(l => (l.delaySec || 0) === 0 && l.attackSec <= 0.001));
  assert.ok(hs.voiceDurationSec(voice) <= 0.06);
  assert.ok(hs.peakBound(voice) <= 0.45);
  assert.ok(hs.peakBound(voice) * logic.DEFAULT_SETTINGS.sfxVolume <= 0.25);
  const marvelous = hs.hitsoundVoice('pop', { judgement: 'Marvelous' });
  const good = hs.hitsoundVoice('pop', { judgement: 'Good' });
  const bad = hs.hitsoundVoice('pop', { judgement: 'Bad' });
  assert.ok(hs.peakBound(marvelous) > hs.peakBound(good));
  assert.ok(hs.peakBound(bad) < hs.peakBound(good), 'bad same pop, quieter');
  assert.deepEqual(bad.layers.map(l => l.freq), good.layers.map(l => l.freq),
    'bad is not a different sound');
});

test('hitsound: combo milestone shimmer only every 100 hits', () => {
  const plain = hs.hitsoundVoice('pop', { judgement: 'Perfect', combo: 99 });
  const milestone = hs.hitsoundVoice('pop', { judgement: 'Perfect', combo: 100 });
  assert.ok(milestone.layers.length > plain.layers.length);
  assert.equal(hs.hitsoundVoice('pop', { kind: 'hold-tick', combo: 100 }).layers.length,
    plain.layers.length, 'no shimmer on hold ticks');
});

test('custom hitsound: sanitize accepts audio data URLs, rejects junk', () => {
  const wav = { name: 'my-pop.wav', dataUrl: 'data:audio/wav;base64,UklGRg==' };
  assert.deepEqual(hs.sanitizeCustomHitsound(wav), wav);
  assert.ok(hs.sanitizeCustomHitsound(
    { name: 'a.mp3', dataUrl: 'data:audio/mpeg;base64,AAAA' }));
  assert.equal(hs.sanitizeCustomHitsound(null), null);
  assert.equal(hs.sanitizeCustomHitsound({ name: 'x', dataUrl: 'https://x/y.wav' }), null);
  assert.equal(hs.sanitizeCustomHitsound(
    { name: 'x.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }), null);
  assert.equal(hs.sanitizeCustomHitsound(
    { name: 'big.wav', dataUrl: 'data:audio/wav;base64,' + 'A'.repeat(3 * 1024 * 1024) }),
    null, 'over size cap rejected');
  // Settings merge keeps a valid custom file, drops an invalid one.
  assert.deepEqual(logic.mergeSettings({ customHitsound: wav }).customHitsound, wav);
  assert.equal(logic.mergeSettings({ customHitsound: { name: 'x' } }).customHitsound, null);
});

test('custom hitsound gain mirrors tap/hold balance', () => {
  const tap = hs.customHitsoundGain({ judgement: 'Perfect', kind: 'hit' });
  assert.ok(hs.customHitsoundGain({ kind: 'hold-release' }) < tap);
  assert.ok(hs.customHitsoundGain({ kind: 'hold-tick' }) < tap * 0.5);
  assert.ok(hs.customHitsoundGain({ judgement: 'Bad' }) < tap);
});

test('hitsound: chord gain + envelope sanity', () => {
  assert.equal(hs.chordGain(0), 1);
  assert.ok(hs.chordGain(3) >= 0.45);
  const edge = hs.hitsoundVoice('pop', {}).layers[0];
  assert.equal(hs.envelopeAt(edge, 0), 0);
  assert.ok(hs.envelopeAt(edge, edge.attackSec) >= edge.peak * 0.99);
});
