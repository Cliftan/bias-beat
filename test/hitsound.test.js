const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const hs = require('../src/core/hitsound.js');
const logic = require('../src/core/logic.js');

test('hitsound: Stream Pop + Creamy Keyboard built-ins, pop default', () => {
  assert.deepEqual(hs.HITSOUND_STYLES, ['pop', 'creamy']);
  assert.equal(hs.DEFAULT_HITSOUND_STYLE, 'pop');
  assert.equal(hs.HITSOUND_LABELS.pop, 'Stream Pop');
  assert.equal(hs.HITSOUND_LABELS.creamy, 'Creamy Keyboard');
  assert.equal(logic.DEFAULT_SETTINGS.hitsoundStyle, 'pop');
  assert.equal(logic.DEFAULT_SETTINGS.customHitsound, null);
});

test('hitsound migration: saved pop/creamy preserved, legacy -> pop', () => {
  assert.equal(logic.mergeSettings({ hitsoundStyle: 'pop' }).hitsoundStyle, 'pop');
  assert.equal(logic.mergeSettings({ hitsoundStyle: 'creamy' }).hitsoundStyle, 'creamy');
  for (const style of ['pro', 'tick', 'punch', 'clap', 'thock',
    'rim', 'glass', 'argon', 'neon', 'classic', 'soft', 'click',
    'off', 'airhorn', undefined, null]) {
    assert.equal(logic.mergeSettings({ hitsoundStyle: style }).hitsoundStyle,
      'pop', String(style) + ' -> pop');
  }
});

test('hitsound: same sound per style for tap/hold head/tail, ticks silent', () => {
  const creamyTap = hs.hitsoundVoice('creamy', { judgement: 'Perfect', kind: 'hit' });
  const creamyTail = hs.hitsoundVoice('creamy', { kind: 'hold-release' });
  const creamyTick = hs.hitsoundVoice('creamy', { kind: 'hold-tick' });
  for (const v of [creamyTap, creamyTail, creamyTick]) {
    assert.equal(v.style, 'creamy'); assert.equal(v.sample, true);
    assert.deepEqual(v.layers, []);
    assert.equal(v.durationSec, hs.BUILTIN_SAMPLE_DURATION_SEC);
  }
  assert.ok(creamyTail.gain < creamyTap.gain && creamyTail.gain > creamyTap.gain * 0.7);
  assert.equal(creamyTick.gain, 0, 'creamy hold tick silent');
  const popTap = hs.hitsoundVoice('pop', { judgement: 'Perfect', kind: 'hit' });
  const popTail = hs.hitsoundVoice('pop', { kind: 'hold-release' });
  const popTick = hs.hitsoundVoice('pop', { kind: 'hold-tick' });
  for (const v of [popTap, popTail, popTick]) {
    assert.equal(v.style, 'pop'); assert.equal(v.sample, false);
    assert.equal(v.layers.length, 3);
    assert.deepEqual(v.layers.map(l => [l.kind, l.freq || l.filter.freq]),
      popTap.layers.map(l => [l.kind, l.freq || l.filter.freq]));
  }
  assert.ok(popTail.gain < popTap.gain);
  assert.equal(popTick.gain, 0, 'pop hold tick silent');
  assert.ok(hs.peakBound(popTap) <= 0.95);
  for (const style of ['pro', 'neon', 'classic', 'off', 'nonsense']) {
    assert.equal(hs.hitsoundVoice(style, { judgement: 'Perfect' }).style, 'pop');
  }
});

test('hitsound: gain staging by judgement, peak-bounded', () => {
  const voice = hs.hitsoundVoice('creamy', { judgement: 'Perfect' });
  assert.ok(hs.voiceDurationSec(voice) <= 0.2);
  assert.ok(hs.peakBound(voice) <= 0.95);
  assert.ok(hs.peakBound(voice) * logic.DEFAULT_SETTINGS.sfxVolume <= 0.5);
  const marvelous = hs.hitsoundVoice('creamy', { judgement: 'Marvelous' });
  const good = hs.hitsoundVoice('creamy', { judgement: 'Good' });
  const bad = hs.hitsoundVoice('creamy', { judgement: 'Bad' });
  assert.ok(marvelous.gain > good.gain);
  assert.ok(bad.gain < good.gain, 'bad same keystroke, quieter');
});

test('hitsound: built-in sample asset + embedded copy are one WAV', () => {
  const wavPath = path.join(__dirname, '..', 'src', 'assets', 'creamy-keyboard.wav');
  const wav = fs.readFileSync(wavPath);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  const sampleRate = wav.readUInt32LE(24);
  const channels = wav.readUInt16LE(22);
  const bits = wav.readUInt16LE(34);
  assert.equal(channels, 1);
  assert.equal(bits, 16);
  const duration = (wav.length - 44) / (sampleRate * channels * bits / 8);
  assert.ok(Math.abs(duration - hs.BUILTIN_SAMPLE_DURATION_SEC) < 0.01,
    'duration matches spec: ' + duration);
  const js = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'core', 'hitsoundSample.js'), 'utf8');
  const b64 = js.split('\n')
    .map(l => (l.match(/^\s+'([A-Za-z0-9+/=]{3,})'/) || [])[1])
    .filter(Boolean).join('');
  assert.ok(Buffer.from(b64, 'base64').equals(wav),
    'embedded sample matches asset wav');
  const license = fs.readFileSync(path.join(
    __dirname, '..', 'src', 'assets', 'MECHVIBES-LICENSE.txt'), 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2021 Hai Nguyen/);
});

test('custom hitsound: sanitize accepts audio data URLs, rejects junk', () => {
  const wav = { name: 'my-key.wav', dataUrl: 'data:audio/wav;base64,UklGRg==' };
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
  assert.deepEqual(logic.mergeSettings({ customHitsound: wav }).customHitsound, wav);
  assert.equal(logic.mergeSettings({ customHitsound: { name: 'x' } }).customHitsound, null);
});

test('custom hitsound gain mirrors tap/hold balance', () => {
  const tap = hs.customHitsoundGain({ judgement: 'Perfect', kind: 'hit' });
  assert.equal(tap, hs.hitsoundGain({ judgement: 'Perfect', kind: 'hit' }));
  assert.ok(hs.customHitsoundGain({ kind: 'hold-release' }) < tap);
  assert.equal(hs.customHitsoundGain({ kind: 'hold-tick' }), 0, 'custom hold tick silent');
  assert.ok(hs.customHitsoundGain({ judgement: 'Bad' }) < tap);
});

test('hitsound: chord gain sanity', () => {
  assert.equal(hs.chordGain(0), 1);
  assert.ok(hs.chordGain(3) >= 0.45);
  assert.ok(hs.chordGain(3) < hs.chordGain(1));
});
