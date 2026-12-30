/* Render a preview WAV of the one built-in hit sound
 * (Creamy Keyboard, src/assets/creamy-keyboard.wav) at game
 * gain staging: singles, a stream, hold ticks/tail and a chord.
 * Usage: node tools/render-hitsound-samples.js [outDir] */
'use strict';
const fs = require('fs');
const path = require('path');
const hs = require('../src/core/hitsound.js');

const SR = 44100;
const wav = fs.readFileSync(path.join(__dirname, '..', 'src', 'assets', 'creamy-keyboard.wav'));
const n = (wav.length - 44) / 2;
const sample = new Float64Array(n);
for (let i = 0; i < n; i++) sample[i] = wav.readInt16LE(44 + i * 2) / 32767;

const outDir = process.argv[2] || path.join(__dirname, '..', 'hitsound-samples');
fs.mkdirSync(outDir, { recursive: true });
const buf = new Float64Array(SR * 4);
function hit(atSec, opts, chordIndex) {
  const gain = hs.hitsoundGain(opts) * hs.chordGain(chordIndex || 0) * 0.5;
  const start = Math.round(atSec * SR);
  for (let i = 0; i < n && start + i < buf.length; i++) {
    buf[start + i] += sample[i] * gain;
  }
}
hit(0.1, { judgement: 'Perfect' });
hit(0.7, { judgement: 'Marvelous' });
hit(1.3, { judgement: 'Bad' });
for (let i = 0; i < 8; i++) hit(1.9 + i * 0.16, { judgement: 'Perfect' });
hit(3.3, { kind: 'hold-tick' });
hit(3.55, { kind: 'hold-release' });
for (let c = 0; c < 4; c++) hit(3.8, { judgement: 'Perfect' }, c);

const out = Buffer.alloc(44 + buf.length * 2);
out.write('RIFF', 0); out.writeUInt32LE(36 + buf.length * 2, 4);
out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 2, 28);
out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
out.write('data', 36); out.writeUInt32LE(buf.length * 2, 40);
for (let i = 0; i < buf.length; i++) {
  out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i])) * 32767), 44 + i * 2);
}
const file = path.join(outDir, 'creamy-keyboard-preview.wav');
fs.writeFileSync(file, out);
console.log(file);
