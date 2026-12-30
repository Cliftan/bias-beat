/* Bias Beat hit sound: Creamy Keyboard is the only built-in
 * sound (Clifton, 2026-12-29 — "take the creamy keyboard sound,
 * and i just want one hit sound, dont make multiple").
 *
 * It is one real keystroke recording: NK Cream (NovelKeys Cream
 * linear switch) from Mechvibes, originally recorded by Ryan,
 * MIT License (Copyright (c) 2021 Hai Nguyen; full text in
 * src/assets/MECHVIBES-LICENSE.txt, credit in Settings → Audio
 * and docs/SKINS-AND-HITSOUNDS.md). The sample lives in
 * src/core/hitsoundSample.js (data URL) and
 * src/assets/creamy-keyboard.wav (source file).
 *
 * The same creamy keystroke plays for tap notes, hold heads,
 * hold ticks and hold tails/releases — only the gain changes
 * (ticks quieter, tail slightly softer, Bad/Miss quieter) so
 * sliders never speak a different feedback language from
 * single notes. No picker, no other built-in styles: every
 * saved style migrates to 'creamy'.
 *
 * Players may still import one custom hitsound file instead
 * (Settings → Audio); it replaces Creamy Keyboard everywhere,
 * including holds and the editor preview. Requirements are
 * documented in docs/SKINS-AND-HITSOUNDS.md. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.hitsound = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const HITSOUND_STYLES = ['creamy'];
  const DEFAULT_HITSOUND_STYLE = 'creamy';
  const HITSOUND_LABELS = { creamy: 'Creamy Keyboard' };
  const HITSOUND_DESCRIPTIONS = {
    creamy: 'One real creamy keyboard keystroke (NK Cream linear switch, from Mechvibes). The only built-in hit sound; the same keystroke plays for taps and sliders/holds.'
  };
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
   * clean copy or null (→ fall back to Creamy Keyboard). Never throws. */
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
   * kind: 'hit' (tap / hold head) | 'hold-tick' | 'hold-release'. */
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
    if (kind === 'hold-tick') gain *= 0.35;    // ticks: same key, quiet pulse
    return gain;
  }
  const customHitsoundGain = hitsoundGain;

  /* Voice spec for one hit. There is exactly one built-in
   * sample; the style argument is accepted for call-site
   * compatibility and ignored. layers is empty — the renderer
   * plays the sample buffer, not synthesized layers. */
  function hitsoundVoice(style, opts) {
    return {
      gain: hitsoundGain(opts),
      layers: [],
      sample: true,
      durationSec: BUILTIN_SAMPLE_DURATION_SEC
    };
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
    return voice.gain * BUILTIN_SAMPLE_PEAK;
  }

  function voiceDurationSec(voice) {
    return (voice && voice.durationSec) || BUILTIN_SAMPLE_DURATION_SEC;
  }

  return {
    HITSOUND_STYLES, DEFAULT_HITSOUND_STYLE, HITSOUND_LABELS, HITSOUND_DESCRIPTIONS,
    BUILTIN_SAMPLE_DURATION_SEC, BUILTIN_SAMPLE_PEAK,
    CUSTOM_HITSOUND_MAX_BYTES, CUSTOM_HITSOUND_MIME_TYPES, CUSTOM_HITSOUND_ACCEPT,
    sanitizeCustomHitsound, hitsoundGain, customHitsoundGain,
    hitsoundVoice, chordGain, peakBound, voiceDurationSec
  };
});
