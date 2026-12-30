/* Bias Beat hit sound: Stream Pop is the only built-in sound
 * (Clifton, 2026-12-29 — all other built-in styles removed).
 * Original synthesis, no samples copied from any game/skin.
 * Pure layer spec shared by the WebAudio renderer, unit tests
 * and the offline sample-render tool.
 *
 * The same Stream Pop voice plays for tap notes, hold heads,
 * hold ticks and hold tails/releases — only the gain changes
 * (ticks quieter, tail slightly softer) so sliders never speak
 * a different feedback language from single notes. Judgement
 * scales brightness/gain only; the attack never moves.
 *
 * Players may import one custom hitsound file instead
 * (Settings → Audio); it replaces Stream Pop everywhere,
 * including holds and the editor preview. Requirements are
 * documented in docs/SKINS-AND-HITSOUNDS.md. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.hitsound = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const HITSOUND_STYLES = ['pop'];
  const DEFAULT_HITSOUND_STYLE = 'pop';
  const HITSOUND_LABELS = { pop: 'Stream Pop' };
  const HITSOUND_DESCRIPTIONS = {
    pop: 'Soft rounded pop, clear but quiet — stream-skin family, no buzz in dense choruses. The only built-in hit sound; the same pop plays for taps and sliders/holds.'
  };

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
   * clean copy or null (→ fall back to Stream Pop). Never throws. */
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

  function layer(kind, peak, attackSec, decaySec, extra) {
    return Object.assign({ kind, peak, attackSec, decaySec, delaySec: 0 }, extra || {});
  }

  /* Stream Pop layers — unchanged from the v1.6.1 picker recipe
   * Clifton chose as default in v1.6.2. */
  function popLayers(bright) {
    return [
      layer('osc', 0.42, 0.0008, 0.055,
        { wave: 'sine', freq: 880, freqEnd: 460 }),
      layer('noise', 0.12 * bright, 0.0006, 0.018,
        { filter: { type: 'lowpass', freq: 1600, q: 0.7 } }),
      layer('osc', 0.05 * bright, 0.0006, 0.025,
        { wave: 'sine', freq: 2600, freqEnd: 2400 })
    ];
  }

  /* Full voice spec for one hit. opts: {judgement, combo, kind}
   * kind: 'hit' (tap / hold head) | 'hold-tick' | 'hold-release'
   * (hold tail). Every kind is the same Stream Pop layers; only
   * gain differs. The style argument is accepted for call-site
   * compatibility and ignored — there is only one built-in. */
  function hitsoundVoice(style, opts) {
    opts = opts || {};
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    const bright = judgement === 'Marvelous' ? 1.12
      : judgement === 'Perfect' ? 1.0
      : judgement === 'Great' ? 0.9
      : judgement === 'Good' ? 0.78 : 0.6; // Bad / Miss: same pop, duller+quieter
    const layers = popLayers(bright);
    let gain = 0.68;
    if (judgement === 'Bad' || judgement === 'Miss') gain *= 0.7;
    if (kind === 'hold-release') gain *= 0.85; // tail: same pop, a touch softer
    if (kind === 'hold-tick') gain *= 0.35;    // ticks: same pop, quiet pulse
    const combo = Number(opts.combo) || 0;
    if (kind === 'hit' && combo > 0 && combo % 100 === 0) {
      layers.push(
        layer('osc', 0.08, 0.002, 0.24, { wave: 'sine', freq: 1568, freqEnd: 1568 }),
        layer('osc', 0.055, 0.002, 0.24, { wave: 'sine', freq: 2093, freqEnd: 2093 })
      );
    }
    return { gain, layers };
  }

  /* Gain multiplier for a custom hitsound file, mirroring the
   * built-in voice gains so taps/holds feel the same either way. */
  function customHitsoundGain(opts) {
    opts = opts || {};
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    let gain = 0.9;
    if (judgement === 'Bad' || judgement === 'Miss') gain *= 0.6;
    else if (judgement === 'Good') gain *= 0.85;
    if (kind === 'hold-release') gain *= 0.85;
    if (kind === 'hold-tick') gain *= 0.35;
    return gain;
  }

  /* Chords: each extra simultaneous voice is scaled down so a
   * 4-note chord is bigger than a single hit but cannot sum to
   * 4x and clip (a dedicated sfx limiter in the renderer is the
   * second line of defence). Index 0 = first voice of the chord. */
  function chordGain(index) {
    const i = Math.max(0, Math.floor(Number(index) || 0));
    return Math.max(0.45, 1 / Math.sqrt(i + 1));
  }

  /* Envelope value at time t (seconds from voice start), mirroring
   * the renderer's linear-attack / exponential-decay gain ramps. */
  function envelopeAt(l, t) {
    const local = t - (l.delaySec || 0);
    if (local <= 0) return 0;
    if (local < l.attackSec) return l.peak * (local / l.attackSec);
    if (local >= l.decaySec) return 0.0001;
    const span = l.decaySec - l.attackSec;
    const frac = (local - l.attackSec) / span;
    return l.peak * Math.pow(0.0001 / l.peak, frac);
  }

  function peakBound(voice) {
    return voice.gain * voice.layers.reduce((sum, l) => sum + l.peak, 0);
  }

  function voiceDurationSec(voice) {
    return voice.layers.reduce(
      (max, l) => Math.max(max, (l.delaySec || 0) + l.decaySec), 0);
  }

  return {
    HITSOUND_STYLES, DEFAULT_HITSOUND_STYLE, HITSOUND_LABELS, HITSOUND_DESCRIPTIONS,
    CUSTOM_HITSOUND_MAX_BYTES, CUSTOM_HITSOUND_MIME_TYPES, CUSTOM_HITSOUND_ACCEPT,
    sanitizeCustomHitsound, customHitsoundGain,
    hitsoundVoice, chordGain, envelopeAt, peakBound, voiceDurationSec
  };
});
