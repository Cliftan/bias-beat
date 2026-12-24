const test = require('node:test');
const assert = require('node:assert/strict');
const fflate = require('fflate');
const packages = require('../src/core/packages.js');
const parsers = require('../src/core/parsers.js');
const fileImport = require('../src/core/fileImport.js');

/* Synthetic 1s silence-ish WAV bytes (no copyrighted material). */
function wavBytes() {
  const rate = 8000, n = rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, n * 2, true);
  return new Uint8Array(buf);
}

const SAMPLE = {
  title: 'Package Stage', artist: 'Tester', creator: 'Clifton',
  difficultyName: 'Comeback', genre: 'K-Pop', tags: ['k-pop'],
  keys: 4, bpm: 120, offsetMs: 0, durationMs: 60000,
  audio: { type: 'file', fileName: 'song.wav' },
  sections: [], lyrics: [],
  notes: [{ time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2500 }]
};

test('.biasbeatset round-trip: chart + audio + background + manifest', () => {
  const zip = packages.buildBiasBeatSet({
    charts: [{ fileName: 'Package Stage [Comeback].biasbeat', text: parsers.serializeNative(SAMPLE) }],
    audio: { fileName: 'song.wav', bytes: wavBytes() },
    background: { fileName: 'bg.png', bytes: new Uint8Array([137, 80, 78, 71]) },
    title: 'Package Stage', artist: 'Tester'
  });
  const pkg = packages.parsePackage('tester-package-stage.biasbeatset', zip);
  assert.equal(pkg.charts.length, 1);
  assert.equal(parsers.parseAnyMapFile(pkg.charts[0].name, pkg.charts[0].text).title, 'Package Stage');
  assert.equal(pkg.audio.name, 'song.wav');
  assert.equal(pkg.audio.bytes.length, wavBytes().length);
  assert.equal(pkg.background.name, 'bg.png');
  assert.equal(pkg.manifest.format, 'biasbeat-set');
  assert.equal(fileImport.fileKind('x.biasbeatset'), 'package');
});

const OSU_CHART = `osu file format v14

[General]
AudioFilename: song.wav
Mode: 3

[Metadata]
Title:Synthetic Osu Stage
Artist:Tester
Creator:Clifton
Version:Comeback

[Difficulty]
CircleSize:4

[TimingPoints]
0,500,4,2,0,100,1,0

[HitObjects]
64,192,1000,1,0,0:0:0:0:
192,192,1500,128,0,2500:0:0:0:0:
`;

test('.osz import: charts + packaged audio, junk entries ignored', () => {
  const zip = fflate.zipSync({
    'Tester - Synthetic Osu Stage (Clifton) [Comeback].osu': fflate.strToU8(OSU_CHART),
    'song.wav': wavBytes(),
    'bg.jpg': new Uint8Array([255, 216, 255]),
    'evil.exe': new Uint8Array([77, 90]),
    'script.js': fflate.strToU8('alert(1)')
  });
  const pkg = packages.parsePackage('synthetic.osz', zip);
  assert.equal(pkg.charts.length, 1);
  const map = parsers.parseAnyMapFile(pkg.charts[0].name, pkg.charts[0].text);
  assert.equal(map.title, 'Synthetic Osu Stage');
  assert.equal(map.notes.length, 2);
  assert.equal(pkg.audio.name, 'song.wav');
  assert.equal(pkg.background.name, 'bg.jpg');
  assert.equal(fileImport.fileKind('x.osz'), 'package');
});

const QUA_CHART = `AudioFile: song.wav
Title: Synthetic Qua Stage
Artist: Tester
Creator: Clifton
DifficultyName: Comeback
Mode: Keys4
TimingPoints:
- StartTime: 0
  Bpm: 120
HitObjects:
- StartTime: 1000
  Lane: 1
- StartTime: 1500
  Lane: 2
  EndTime: 2500
`;

test('.qp import: charts + packaged audio', () => {
  const zip = fflate.zipSync({
    'chart.qua': fflate.strToU8(QUA_CHART),
    'song.wav': wavBytes()
  });
  const pkg = packages.parsePackage('synthetic.qp', zip);
  assert.equal(pkg.charts.length, 1);
  const map = parsers.parseAnyMapFile(pkg.charts[0].name, pkg.charts[0].text);
  assert.equal(map.title, 'Synthetic Qua Stage');
  assert.equal(pkg.audio.name, 'song.wav');
  assert.equal(fileImport.fileKind('x.qp'), 'package');
});

test('package safety: traversal, corrupt, no charts, entry flood', () => {
  const traversal = fflate.zipSync({
    '../evil.biasbeat': fflate.strToU8(parsers.serializeNative(SAMPLE)),
    'song.wav': wavBytes()
  });
  assert.throws(() => packages.parsePackage('evil.biasbeatset', traversal), /unsafe path/);

  const absolute = fflate.zipSync({ '/abs/chart.biasbeat': fflate.strToU8('{}') });
  assert.throws(() => packages.parsePackage('abs.osz', absolute), /unsafe path/);

  assert.throws(
    () => packages.parsePackage('bad.biasbeatset', new Uint8Array([1, 2, 3, 4])),
    /not a valid map package/);
  assert.throws(
    () => packages.parsePackage('bad.osz', fflate.strToU8('PK not really a zip')),
    /could not be opened|no beatmap/);

  const noCharts = fflate.zipSync({ 'song.wav': wavBytes() });
  assert.throws(() => packages.parsePackage('empty.qp', noCharts), /no beatmap charts/);

  const many = {};
  for (let i = 0; i < 205; i++) many['chart' + i + '.biasbeat'] = fflate.strToU8('{}');
  assert.throws(() => packages.parsePackage('many.biasbeatset', fflate.zipSync(many)), /too many files/);
});
