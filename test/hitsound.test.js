const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const hs = require('../src/core/hitsound.js');
const logic = require('../src/core/logic.js');

test('hitsound: Creamy Keyboard is the only built-in style', () => {
  assert.deepEqual(hs.HITSOUND_STYLES, ['creamy']);
  assert.equal(hs.DEFAULT_HITSOUND_STYLE, 'creamy');
  assert.equal(hs.HITSOUND_LABELS.creamy, 'Creamy Keyboard');
  assert.equal(logic.DEFAULT_SETTINGS.hitsoundStyle, 'creamy');
  assert.equal(logic.DEFAULT_SETTINGS.customHitsound, null);
});

test('hitsound migration: every saved style becomes Creamy Keyboard', () => {
  for (const style of ['pop', 'pro', 'tick', 'punch', 'clap', 'thock',
    'rim', 'glass', 'argon', 'neon', 'classic', 'soft', 'click',
    'off', 'airhorn', undefined, null]) {
    assert.equal(logic.mergeSettings({ hitsoundStyle: style }).hitsoundStyle,
      'creamy', String(style) + ' -> creamy');
  }
});

test('hitsound: same creamy sample for tap, hold head/tick/tail', () => {
  const tap = hs.hitsoundVoice('creamy', { judgement: 'Perfect', kind: 'hit' });
  const tail = hs.hitsoundVoice('creamy', { kind: 'hold-release' });
  const tick = hs.hitsoundVoice('creamy', { kind: 'hold-tick' });
  for (const v of [tap, tail, tick]) {
    assert.equal(v.sample, true);
    assert.deepEqual(v.layers, []);
    assert.equal(v.durationSec, hs.BUILTIN_SAMPLE_DURATION_SEC);
  }
  assert.ok(tail.gain < tap.gain && tail.gain > tap.gain * 0.7,
    'tail slightly softer');
  assert.ok(tick.gain < tap.gain * 0.5, 'ticks quiet');
  for (const style of ['pop', 'pro', 'neon', 'classic', 'off', 'nonsense']) {
    assert.equal(hs.hitsoundVoice(style, { judgement: 'Perfect' }).gain,
      tap.gain, style + ' plays Creamy Keyboard');
  }
  // No combo-milestone extra sound: one hit sound only.
  assert.equal(
    hs.hitsoundVoice('creamy', { judgement: 'Perfect', combo: 100 }).gain,
    tap.gain);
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
  assert.ok(hs.customHitsoundGain({ kind: 'hold-tick' }) < tap * 0.5);
  assert.ok(hs.customHitsoundGain({ judgement: 'Bad' }) < tap);
});

test('hitsound: chord gain sanity', () => {
  assert.equal(hs.chordGain(0), 1);
  assert.ok(hs.chordGain(3) >= 0.45);
  assert.ok(hs.chordGain(3) < hs.chordGain(1));
});
