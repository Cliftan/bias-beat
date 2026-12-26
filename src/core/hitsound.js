/* Original synthesized hit sounds (no samples, nothing copied from
 * osu! or any other game). Pure layer specs shared by the WebAudio
 * renderer, unit tests and the offline sample-render tool, so what
 * Clifton hears in the sample WAVs is what the game plays.
 *
 * Design notes (from osu!/osu!mania practice, see CHANGELOG v1.4.9):
 * a hit sound is timing feedback first — the attack must land with
 * no perceptible delay (osu! skinning guidance: <=5 ms), be clear
 * and impactful at the click instant, then get out of the way so
 * dense streams stay readable. "Neon Snap" therefore stacks a
 * sub-millisecond noise transient (the timing edge), a short
 * band-passed snap, a pitch-dropping body and a quiet sparkle,
 * all decaying inside ~90 ms. Judgement only changes brightness,
 * never the attack timing, so feedback stays honest. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.hitsound = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const HITSOUND_STYLES = ['pro', 'neon', 'classic', 'soft', 'click', 'off'];
  const DEFAULT_HITSOUND_STYLE = 'pro';
  const HITSOUND_LABELS = {
    pro: 'Pro Click (new default)',
    neon: 'Neon Snap',
    classic: 'Classic ping',
    soft: 'Soft bell',
    click: 'Click',
    off: 'Off'
  };

  /* Layer fields:
   *   kind: 'noise' | 'osc'
   *   wave: oscillator type (osc only)
   *   freq / freqEnd: Hz, exponential pitch glide (osc)
   *   filter: {type, freq, q} (noise; optional for osc)
   *   peak: linear peak gain before voice gain
   *   attackSec / decaySec: linear attack, exponential decay to
   *     0.0001 at decaySec (mirrors the renderer's envelope)
   *   delaySec: start offset (kept 0 for the timing edge layers) */
  function layer(kind, peak, attackSec, decaySec, extra) {
    return Object.assign({ kind, peak, attackSec, decaySec, delaySec: 0 }, extra || {});
  }

  function neonVoice(opts) {
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    if (kind === 'hold-release') {
      // Softer, upward tick: "released cleanly", clearly not a hit.
      return { gain: 0.5, layers: [
        layer('noise', 0.16, 0.0008, 0.024, { filter: { type: 'bandpass', freq: 4200, q: 0.9 } }),
        layer('osc', 0.16, 0.0012, 0.07, { wave: 'sine', freq: 880, freqEnd: 1320 }),
        layer('osc', 0.07, 0.0012, 0.05, { wave: 'sine', freq: 1760, freqEnd: 2200 })
      ] };
    }
    if (judgement === 'Bad' || judgement === 'Miss') {
      // Dull low thud: present enough to register, no snap reward.
      return { gain: 0.55, layers: [
        layer('noise', 0.10, 0.0015, 0.045, { filter: { type: 'lowpass', freq: 900, q: 0.7 } }),
        layer('osc', 0.22, 0.002, 0.13, { wave: 'sawtooth', freq: 190, freqEnd: 120,
          filter: { type: 'lowpass', freq: 700, q: 0.7 } })
      ] };
    }
    // Brightness by judgement; attack/decay structure identical so
    // the timing edge never moves.
    const bright = judgement === 'Marvelous' ? 1.15
      : judgement === 'Perfect' ? 1.0
      : judgement === 'Great' ? 0.88 : 0.72; // Good
    const layers = [
      // Timing edge: near-instant broadband transient.
      layer('noise', 0.30 * bright, 0.0007, 0.020,
        { filter: { type: 'highpass', freq: 5200, q: 0.7 } }),
      // Snap body in the ear's most sensitive band.
      layer('noise', 0.24 * bright, 0.0009, 0.034,
        { filter: { type: 'bandpass', freq: 3400, q: 0.8 } }),
      // Pitched "thock" that makes it recognisably Bias Beat.
      layer('osc', 0.27, 0.0012, 0.082,
        { wave: 'triangle', freq: 1240, freqEnd: 760 }),
      // Low knock for weight on laptop speakers / earbuds alike.
      layer('osc', 0.15, 0.0015, 0.058,
        { wave: 'sine', freq: 380, freqEnd: 215 }),
      // Sparkle tail, gone before the next stream note.
      layer('osc', 0.11 * bright, 0.001, 0.046,
        { wave: 'sine', freq: 2480, freqEnd: 1980 })
    ];
    const combo = Number(opts.combo) || 0;
    if (combo > 0 && combo % 100 === 0) {
      // Combo milestone "finish" shimmer (osu! hitfinish idea,
      // original sound): quiet, short, never on ordinary hits.
      layers.push(
        layer('osc', 0.08, 0.002, 0.24, { wave: 'sine', freq: 1568, freqEnd: 1568 }),
        layer('osc', 0.055, 0.002, 0.24, { wave: 'sine', freq: 2093, freqEnd: 2093 }),
        layer('osc', 0.04, 0.002, 0.20, { wave: 'sine', freq: 2637, freqEnd: 2637 })
      );
    }
    return { gain: 0.62, layers };
  }


  /* "Pro Click" (v1.4.10): original synthesis matching the
   * measured character of BTMC's FREEDOM DiVE skin hitsound
   * (hitsounds by Kazu; analysed, not copied): a loud, narrowband
   * resonant click — ~97% of energy in 1-3 kHz around a ~2.2 kHz
   * fundamental, peak within 0.4 ms, ring decaying over ~120 ms,
   * almost no low end, identical sound across normal/soft/drum
   * sets. That narrowband loudness is why it reads so clearly
   * over music: all its energy sits where ears are most
   * sensitive, with a pitched ring the brain locks onto. */
  function proVoice(opts) {
    const judgement = opts.judgement || 'Perfect';
    const kind = opts.kind || 'hit';
    if (kind === 'hold-release') return neonVoice(opts);
    if (judgement === 'Bad' || judgement === 'Miss') return neonVoice(opts);
    const bright = judgement === 'Marvelous' ? 1.12
      : judgement === 'Perfect' ? 1.0
      : judgement === 'Great' ? 0.9 : 0.78;
    const layers = [
      // Resonant fundamental ~2.2 kHz, the whole identity.
      layer('osc', 0.58 * bright, 0.0004, 0.125,
        { wave: 'sine', freq: 2320, freqEnd: 2080 }),
      // Triangle partial adds woody click body, decays faster.
      layer('osc', 0.20 * bright, 0.0004, 0.055,
        { wave: 'triangle', freq: 2180, freqEnd: 2020 }),
      // Octave shimmer, quiet (measured spectrum is narrowband).
      layer('osc', 0.07 * bright, 0.0004, 0.04,
        { wave: 'sine', freq: 4380, freqEnd: 4160 }),
      // Tiny band-passed noise tick for the stick attack.
      layer('noise', 0.10 * bright, 0.0003, 0.012,
        { filter: { type: 'bandpass', freq: 2300, q: 1.1 } })
    ];
    const combo = Number(opts.combo) || 0;
    if (combo > 0 && combo % 100 === 0) {
      layers.push(
        layer('osc', 0.08, 0.002, 0.24, { wave: 'sine', freq: 1568, freqEnd: 1568 }),
        layer('osc', 0.055, 0.002, 0.24, { wave: 'sine', freq: 2093, freqEnd: 2093 })
      );
    }
    return { gain: 0.80, layers };
  }

  /* Pre-v1.4.9 voices, preserved exactly so A/B in Settings is a
   * fair comparison and nobody loses the sound they liked. */
  function legacyVoice(style, opts) {
    const judgement = opts.judgement || 'Perfect';
    if (judgement === 'Bad' || judgement === 'Miss') {
      return { gain: 1, layers: [
        layer('osc', 0.10, 0.005, 0.12, { wave: 'sawtooth', freq: 160, freqEnd: 160 })
      ] };
    }
    if ((opts.kind || 'hit') === 'hold-release') return { gain: 1, layers: [] };
    if (style === 'soft') return { gain: 1, layers: [
      layer('osc', 0.07, 0.005, 0.09, { wave: 'sine', freq: 880, freqEnd: 880 }) ] };
    if (style === 'click') return { gain: 1, layers: [
      layer('osc', 0.06, 0.005, 0.025, { wave: 'square', freq: 2200, freqEnd: 2200 }) ] };
    return { gain: 1, layers: [ // classic
      layer('osc', 0.12, 0.005, 0.05, { wave: 'sine', freq: 1320, freqEnd: 1320 }) ] };
  }

  /* Full voice spec for one hit. opts: {judgement, combo, kind}
   * kind: 'hit' | 'hold-release'. 'off' returns no layers. */
  function hitsoundVoice(style, opts) {
    opts = opts || {};
    const s = HITSOUND_STYLES.includes(style) ? style : DEFAULT_HITSOUND_STYLE;
    if (s === 'off') return { gain: 0, layers: [] };
    return s === 'pro' ? proVoice(opts) : s === 'neon' ? neonVoice(opts) : legacyVoice(s, opts);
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

  /* Worst-case peak if every layer aligned perfectly (it cannot:
   * noise and pitch glides decorrelate), used for gain staging. */
  function peakBound(voice) {
    return voice.gain * voice.layers.reduce((sum, l) => sum + l.peak, 0);
  }

  function voiceDurationSec(voice) {
    return voice.layers.reduce(
      (max, l) => Math.max(max, (l.delaySec || 0) + l.decaySec), 0);
  }

  return {
    HITSOUND_STYLES, DEFAULT_HITSOUND_STYLE, HITSOUND_LABELS,
    hitsoundVoice, chordGain, envelopeAt, peakBound, voiceDurationSec
  };
});
