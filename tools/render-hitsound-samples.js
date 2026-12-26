/* Render hit-sound sample WAVs from the exact layer specs the game
 * plays (src/core/hitsound.js), for A/B listening and numeric
 * analysis. Usage: node tools/render-hitsound-samples.js [outDir]
 * Levels match the game defaults: hit-sound volume 0.5 applied,
 * music bed at 0.8. The renderer's sfx limiter is not modelled
 * (it only engages on loud chords); chord gain staging is. */
'use strict';
const fs = require('fs');
const path = require('path');
const hs = require('../src/core/hitsound.js');

const SR = 44100;
const SFX_VOLUME = 0.5;   // DEFAULT_SETTINGS.sfxVolume
const MUSIC_VOLUME = 0.8; // DEFAULT_SETTINGS.musicVolume

// Deterministic noise so samples are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* RBJ biquad, same formulas WebAudio's BiquadFilterNode uses. */
function biquadCoeffs(type, freq, q) {
  const w = 2 * Math.PI * freq / SR;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass') {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else { // bandpass (constant 0 dB peak gain, as WebAudio)
    b0 = alpha; b1 = 0; b2 = -alpha;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function renderLayer(l, voiceGain, rng) {
  const dur = (l.delaySec || 0) + l.decaySec + 0.05;
  const n = Math.ceil(dur * SR);
  const out = new Float64Array(n);
  const coeffs = l.filter ? biquadCoeffs(l.filter.type, l.filter.freq, l.filter.q || 0.7) : null;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let x;
    if (l.kind === 'noise') {
      x = rng() * 2 - 1;
    } else {
      const local = Math.max(0, t - (l.delaySec || 0));
      const frac = Math.min(1, local / l.decaySec);
      const freq = l.freqEnd && l.freqEnd !== l.freq
        ? l.freq * Math.pow(l.freqEnd / l.freq, frac) : l.freq;
      phase += 2 * Math.PI * freq / SR;
      if (l.wave === 'square') x = Math.sin(phase) >= 0 ? 1 : -1;
      else if (l.wave === 'sawtooth') x = 2 * ((phase / (2 * Math.PI)) % 1) - 1;
      else if (l.wave === 'triangle') x = 2 * Math.abs(2 * ((phase / (2 * Math.PI)) % 1) - 1) - 1;
      else x = Math.sin(phase);
    }
    if (coeffs) {
      const y = coeffs.b0 * x + coeffs.b1 * x1 + coeffs.b2 * x2
        - coeffs.a1 * y1 - coeffs.a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y; x = y;
    }
    out[i] = x * hs.envelopeAt(l, t) * voiceGain;
  }
  return out;
}

function mixVoice(buf, atSec, style, opts, chordIndex, rng) {
  const voice = hs.hitsoundVoice(style, opts);
  const gain = voice.gain * hs.chordGain(chordIndex || 0) * SFX_VOLUME;
  for (const l of voice.layers) {
    const rendered = renderLayer(l, gain, rng);
    const start = Math.round(atSec * SR);
    for (let i = 0; i < rendered.length && start + i < buf.length; i++) {
      buf[start + i] += rendered[i];
    }
  }
}

function writeWav(file, buf) {
  const n = buf.length;
  const data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4);
  data.write('WAVE', 8); data.write('fmt ', 12);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22); data.writeUInt32LE(SR, 24);
  data.writeUInt32LE(SR * 2, 28); data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, buf[i]));
    data.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, data);
}

/* Simple original pop bed (kick/hat/bass/chord stabs) so cut-through
 * over music can be judged; not any real song. */
function musicBed(buf, seconds) {
  const bpm = 124, beat = 60 / bpm;
  const rng = mulberry32(7);
  const add = (at, fn, dur) => {
    const start = Math.round(at * SR), n = Math.round(dur * SR);
    for (let i = 0; i < n && start + i < buf.length; i++) buf[start + i] += fn(i / SR) * MUSIC_VOLUME;
  };
  for (let b = 0; b * beat < seconds; b++) {
    const t = b * beat;
    add(t, x => Math.sin(2 * Math.PI * (150 * Math.exp(-x * 30) + 45) * x) * Math.exp(-x * 18) * 0.7, 0.25);
    add(t + beat / 2, () => (rng() * 2 - 1) * 0.12, 0.04);
    const bassHz = [55, 55, 65.41, 49][b % 4];
    add(t, x => Math.sin(2 * Math.PI * bassHz * x) * Math.exp(-x * 4) * 0.45, beat);
    if (b % 2 === 0) for (const hz of [440, 523.25, 659.25]) {
      add(t, x => Math.sin(2 * Math.PI * hz * x) * Math.exp(-x * 6) * 0.10, 0.4);
    }
  }
}

function analyse(buf, label) {
  let peak = 0, sumSq = 0;
  for (const v of buf) { peak = Math.max(peak, Math.abs(v)); sumSq += v * v; }
  const rms = Math.sqrt(sumSq / buf.length);
  const db = v => (20 * Math.log10(Math.max(v, 1e-9))).toFixed(1);
  return { label, seconds: +(buf.length / SR).toFixed(2),
    peak: +peak.toFixed(4), peakDbfs: +db(peak),
    rmsDbfs: +db(rms), clipped: peak >= 1 };
}

function main() {
  const outDir = process.argv[2] || path.join(__dirname, '..', 'hitsound-samples');
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  const make = (name, seconds, build) => {
    const buf = new Float64Array(Math.ceil(seconds * SR));
    build(buf, mulberry32(42));
    const file = path.join(outDir, name);
    writeWav(file, buf);
    results.push(Object.assign({ file: name }, analyse(buf, name)));
    return buf;
  };

  make('01-old-classic-ping.wav', 1.6, (buf, rng) => {
    for (let i = 0; i < 4; i++) mixVoice(buf, 0.1 + i * 0.35, 'classic', { judgement: 'Perfect' }, 0, rng);
  });
  make('02-new-neon-snap.wav', 1.6, (buf, rng) => {
    for (let i = 0; i < 4; i++) mixVoice(buf, 0.1 + i * 0.35, 'neon', { judgement: 'Perfect' }, 0, rng);
  });
  make('03-ab-classic-then-neon.wav', 3.2, (buf, rng) => {
    for (let i = 0; i < 4; i++) mixVoice(buf, 0.1 + i * 0.35, 'classic', { judgement: 'Perfect' }, 0, rng);
    for (let i = 0; i < 4; i++) mixVoice(buf, 1.7 + i * 0.35, 'neon', { judgement: 'Perfect' }, 0, rng);
  });
  make('04-neon-stream-chord-milestone.wav', 3.4, (buf, rng) => {
    // 16th stream at 140 BPM, then a 4-note chord, hold release,
    // 100-combo milestone and a Bad thud.
    for (let i = 0; i < 16; i++) {
      mixVoice(buf, 0.1 + i * (60 / 140 / 4), 'neon',
        { judgement: i % 4 === 0 ? 'Marvelous' : 'Perfect', combo: 84 + i }, 0, rng);
    }
    for (let c = 0; c < 4; c++) mixVoice(buf, 2.0, 'neon', { judgement: 'Perfect', combo: 100 }, c, rng);
    mixVoice(buf, 2.5, 'neon', { kind: 'hold-release' }, 0, rng);
    mixVoice(buf, 2.9, 'neon', { judgement: 'Bad' }, 0, rng);
  });
  make('05-neon-over-music-bed.wav', 4.0, (buf, rng) => {
    musicBed(buf, 4.0);
    const beat = 60 / 124;
    for (let i = 0; i < 16; i++) {
      mixVoice(buf, 0.05 + i * beat / 2, 'neon',
        { judgement: i % 4 === 0 ? 'Marvelous' : 'Perfect', combo: i + 1 }, 0, rng);
    }
  });
  make('06-classic-over-music-bed.wav', 4.0, (buf, rng) => {
    musicBed(buf, 4.0);
    const beat = 60 / 124;
    for (let i = 0; i < 16; i++) {
      mixVoice(buf, 0.05 + i * beat / 2, 'classic', { judgement: 'Perfect' }, 0, rng);
    }
  });

  make('07-pro-click.wav', 1.6, (buf, rng) => {
    for (let i = 0; i < 4; i++) mixVoice(buf, 0.1 + i * 0.35, 'pro', { judgement: 'Perfect' }, 0, rng);
  });
  make('08-ab-pro-neon-classic.wav', 4.6, (buf, rng) => {
    for (let i = 0; i < 4; i++) mixVoice(buf, 0.1 + i * 0.35, 'pro', { judgement: 'Perfect' }, 0, rng);
    for (let i = 0; i < 4; i++) mixVoice(buf, 1.7 + i * 0.35, 'neon', { judgement: 'Perfect' }, 0, rng);
    for (let i = 0; i < 4; i++) mixVoice(buf, 3.3 + i * 0.35, 'classic', { judgement: 'Perfect' }, 0, rng);
  });
  make('09-pro-stream-chord.wav', 3.4, (buf, rng) => {
    for (let i = 0; i < 16; i++) {
      mixVoice(buf, 0.1 + i * (60 / 140 / 4), 'pro',
        { judgement: i % 4 === 0 ? 'Marvelous' : 'Perfect', combo: 84 + i }, 0, rng);
    }
    for (let c = 0; c < 4; c++) mixVoice(buf, 2.0, 'pro', { judgement: 'Perfect', combo: 100 }, c, rng);
    mixVoice(buf, 2.5, 'pro', { kind: 'hold-release' }, 0, rng);
    mixVoice(buf, 2.9, 'pro', { judgement: 'Bad' }, 0, rng);
  });
  make('10-pro-over-music-bed.wav', 4.0, (buf, rng) => {
    musicBed(buf, 4.0);
    const beat = 60 / 124;
    for (let i = 0; i < 16; i++) {
      mixVoice(buf, 0.05 + i * beat / 2, 'pro',
        { judgement: i % 4 === 0 ? 'Marvelous' : 'Perfect', combo: i + 1 }, 0, rng);
    }
  });

  // v1.6.1 picker options: each family alone (4 hits) + over the
  // music bed (8th-note stream), numbered for Clifton to pick from.
  const families = [
    ['tick', 'sharp-tick'], ['punch', 'aesthetic-punch'],
    ['pop', 'stream-pop'], ['clap', 'hand-clap'],
    ['thock', 'deep-thock'], ['rim', 'rimshot-stick'],
    ['glass', 'glass-chime'], ['argon', 'argon-polish']
  ];
  let n = 11;
  for (const [style, slug] of families) {
    make(String(n).padStart(2, '0') + '-' + slug + '.wav', 1.6, (buf, rng) => {
      for (let i = 0; i < 4; i++) {
        mixVoice(buf, 0.1 + i * 0.35, style,
          { judgement: i === 2 ? 'Marvelous' : 'Perfect' }, 0, rng);
      }
    });
    n++;
    make(String(n).padStart(2, '0') + '-' + slug + '-over-music-bed.wav', 4.0, (buf, rng) => {
      musicBed(buf, 4.0);
      const beat = 60 / 124;
      for (let i = 0; i < 16; i++) {
        mixVoice(buf, 0.05 + i * beat / 2, style,
          { judgement: i % 4 === 0 ? 'Marvelous' : 'Perfect', combo: i + 1 }, 0, rng);
      }
    });
    n++;
  }

  fs.writeFileSync(path.join(outDir, 'analysis.json'), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.file, 'peak', r.peak, '(' + r.peakDbfs + ' dBFS)',
    'rms', r.rmsDbfs, 'dBFS', r.clipped ? 'CLIPPED' : 'no clip');
}
if (require.main === module) main();
module.exports = { renderLayer, mixVoice, analyse, SR };
