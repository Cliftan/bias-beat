/* Bias Beat hit sounds: two built-ins (Clifton, 2026-12-29 —
 * "Add that to whatever is currently in the game").
 *  - 'pop' Stream Pop: original synthesis, the existing default.
 *  - 'creamy' Creamy Keyboard: one real NK Cream keystroke from
 *    Mechvibes, originally recorded by Ryan, MIT License
 *    (Copyright (c) 2021 Hai Nguyen; src/assets/MECHVIBES-LICENSE.txt).
 * Saved choice is preserved; unknown/legacy styles fall back to
 * Stream Pop. Within either style the same sound plays for taps,
 * hold heads and tails — only gain changes. No sound ticks
 * during a hold (press + release only).
 * A custom imported file (Settings → Audio) overrides both. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.hitsound = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const HITSOUND_STYLES = ['pop', 'creamy'];
  const DEFAULT_HITSOUND_STYLE = 'pop';
  const HITSOUND_LABELS = { pop: 'Stream Pop', creamy: 'Creamy Keyboard' };
  const HITSOUND_DESCRIPTIONS = {
    pop: 'Soft rounded pop, clear but quiet — stream-skin family, no buzz in dense choruses. The same pop plays for taps and sliders/holds.',
    creamy: 'One real creamy keyboard keystroke (NK Cream linear switch, from Mechvibes). The same keystroke plays for taps and sliders/holds.'
  };
  function normalizeHitsoundStyle(style) {
    return HITSOUND_STYLES.includes(style) ? style : DEFAULT_HITSOUND_STYLE;
  }
  /* Built-in sample facts (src/assets/creamy-keyboard.wav):
   * 190 ms, peak-normalized to 0.92, onset at ~0 ms. */
  const BUILTIN_SAMPLE_DURATION_SEC = 0.19;
  const BUILTIN_SAMPLE_PEAK = 0.92;

  /* Custom hitsound import limits (docs/SKINS-AND-HITSOUNDS.md):
   * one short audio file, stored as a data URL in settings. */
  const CUSTOM_HITSOUND_MAX_BYTES = 2 * 1024 * 1024; // decoded file size
  const CUSTOM_HITSOUND_MAX_DATA_URL =
    Math.ceil(CUSTOM_HITSOUND_MAX_BYTES * 4 / 3) + 64;
  const CUSTOM_HITSOUND_MIME_TYPES = [
    'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg',
    'audio/ogg', 'audio/mp4', 'audio/x-m4a'
  ];
  const CUSTOM_HITSOUND_ACCEPT = '.wav,.mp3,.ogg,.m4a,audio/*';

  /* Validate a saved custom hitsound {name, dataUrl}. Returns a
   * clean copy or null (→ fall back to selected built-in). Never throws. */
  function sanitizeCustomHitsound(v) {
    if (!v || typeof v !== 'object') return null;
    const dataUrl = typeof v.dataUrl === 'string' ? v.dataUrl : '';
    const m = dataUrl.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!m) return null;
    if (!CUSTOM_HITSOUND_MIME_TYPES.includes(m[1].toLowerCase())) return null;
    if (dataUrl.length > CUSTOM_HITSOUND_MAX_DATA_URL) return null;
    const name = typeof v.name === 'string' && v.name.trim()
      ? v.name.trim().slice(0, 120) : 'custom-hitsound';
    return { name, dataUrl };
  }

  /* Gain for one hit — identical for the built-in creamy
   * keystroke and a custom file, so taps/holds feel the same
   * either way. opts: {judgement, kind}
   * kind: 'hit' (tap / hold head) | 'hold-release'. ('hold-tick'
   * is silent — gain 0 — kept only so stray callers stay quiet.) */
  function hitsoundGain(opts) {
    opts = opts || {};
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    let gain = 0.95;
    if (judgement === 'Marvelous') gain *= 1.05;
    else if (judgement === 'Great') gain *= 0.95;
    else if (judgement === 'Good') gain *= 0.85;
    else if (judgement === 'Bad' || judgement === 'Miss') gain *= 0.6;
    if (kind === 'hold-release') gain *= 0.85; // tail: same key, a touch softer
    if (kind === 'hold-tick') gain = 0;         // silent: press/release only
    return gain;
  }
  const customHitsoundGain = hitsoundGain;

  function layer(kind, peak, attackSec, decaySec, extra) {
    return Object.assign({ kind, peak, attackSec, decaySec, delaySec: 0 }, extra || {});
  }
  /* Stream Pop layers — exact recipe Clifton chose as default. */
  function popLayers(bright) {
    return [
      layer('osc', 0.42, 0.0008, 0.055, { wave: 'sine', freq: 880, freqEnd: 460 }),
      layer('noise', 0.12 * bright, 0.0006, 0.018,
        { filter: { type: 'lowpass', freq: 1600, q: 0.7 } }),
      layer('osc', 0.05 * bright, 0.0006, 0.025,
        { wave: 'sine', freq: 2600, freqEnd: 2400 })
    ];
  }
  /* Voice spec. Creamy = sample buffer; Stream Pop = synth layers.
   * Same sound for tap/hold head/tail; hold ticks silent. */
  function hitsoundVoice(style, opts) {
    opts = opts || {};
    const normalized = normalizeHitsoundStyle(style);
    if (normalized === 'creamy') {
      return { style: normalized, gain: hitsoundGain(opts), layers: [],
        sample: true, durationSec: BUILTIN_SAMPLE_DURATION_SEC };
    }
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    const bright = judgement === 'Marvelous' ? 1.12
      : judgement === 'Perfect' ? 1.0
      : judgement === 'Great' ? 0.9
      : judgement === 'Good' ? 0.78 : 0.6;
    const layers = popLayers(bright);
    let gain = 0.68;
    if (judgement === 'Bad' || judgement === 'Miss') gain *= 0.7;
    if (kind === 'hold-release') gain *= 0.85;
    if (kind === 'hold-tick') gain = 0;
    return { style: normalized, gain, layers, sample: false,
      durationSec: voiceDurationSec({ layers }) };
  }
  function envelopeAt(l, t) {
    const local = t - (l.delaySec || 0);
    if (local <= 0) return 0;
    if (local < l.attackSec) return l.peak * (local / l.attackSec);
    if (local >= l.decaySec) return 0.0001;
    const frac = (local - l.attackSec) / (l.decaySec - l.attackSec);
    return l.peak * Math.pow(0.0001 / l.peak, frac);
  }

  /* Chords: each extra simultaneous voice is scaled down so a
   * 4-note chord is bigger than a single hit but cannot sum to
   * 4x and clip (a dedicated sfx limiter in the renderer is the
   * second line of defence). Index 0 = first voice of the chord. */
  function chordGain(index) {
    const i = Math.max(0, Math.floor(Number(index) || 0));
    return Math.max(0.45, 1 / Math.sqrt(i + 1));
  }

  function peakBound(voice) {
    if (!voice) return 0;
    if (voice.sample) return voice.gain * BUILTIN_SAMPLE_PEAK;
    return voice.gain * (voice.layers || []).reduce((a, l) => a + l.peak, 0);
  }
  function voiceDurationSec(voice) {
    if (!voice) return BUILTIN_SAMPLE_DURATION_SEC;
    if (voice.durationSec) return voice.durationSec;
    return (voice.layers || []).reduce(
      (max, l) => Math.max(max, (l.delaySec || 0) + l.decaySec), 0);
  }

  return {
    HITSOUND_STYLES, DEFAULT_HITSOUND_STYLE, HITSOUND_LABELS, HITSOUND_DESCRIPTIONS,
    BUILTIN_SAMPLE_DURATION_SEC, BUILTIN_SAMPLE_PEAK,
    CUSTOM_HITSOUND_MAX_BYTES, CUSTOM_HITSOUND_MIME_TYPES, CUSTOM_HITSOUND_ACCEPT,
    normalizeHitsoundStyle, sanitizeCustomHitsound, hitsoundGain, customHitsoundGain,
    hitsoundVoice, chordGain, envelopeAt, peakBound, voiceDurationSec
  };
});
