const test = require('node:test');
const assert = require('node:assert/strict');
const fileImport = require('../src/core/fileImport.js');
const parsers = require('../src/core/parsers.js');

test('fileKind detects maps, audio, unsupported', () => {
  assert.equal(fileImport.fileKind('song.biasbeat'), 'map');
  assert.equal(fileImport.fileKind('song.biasbeat.json'), 'map');
  assert.equal(fileImport.fileKind('C:\\maps\\Song.OSU'), 'map');
  assert.equal(fileImport.fileKind('chart.qua'), 'map');
  assert.equal(fileImport.fileKind('legacy.json'), 'map');
  assert.equal(fileImport.fileKind('Hype Boy.mp3'), 'audio');
  assert.equal(fileImport.fileKind('song.OGG'), 'audio');
  assert.equal(fileImport.fileKind('song.wav'), 'audio');
  assert.equal(fileImport.fileKind('song.m4a'), 'audio');
  assert.equal(fileImport.fileKind('notes.txt'), 'unsupported');
  assert.equal(fileImport.fileKind('archive.zip'), 'unsupported');
  assert.equal(fileImport.fileKind('noextension'), 'unsupported');
  assert.equal(fileImport.fileKind(''), 'unsupported');
});

test('extractFilePathsFromArgv: packaged launch with files', () => {
  assert.deepEqual(
    fileImport.extractFilePathsFromArgv(
      ['C:\\Bias Beat\\Bias Beat.exe', 'C:\\maps\\hype-boy.biasbeat']),
    ['C:\\maps\\hype-boy.biasbeat']);
  assert.deepEqual(
    fileImport.extractFilePathsFromArgv(
      ['Bias Beat.exe', 'a.biasbeat', 'song.mp3', 'a.biasbeat']),
    ['a.biasbeat', 'song.mp3']);
});

test('extractFilePathsFromArgv: dev launch, flags, no files', () => {
  assert.deepEqual(
    fileImport.extractFilePathsFromArgv(
      ['electron', '.', '--no-sandbox', '/tmp/map.osu']),
    ['/tmp/map.osu']);
  assert.deepEqual(
    fileImport.extractFilePathsFromArgv(['electron', '/home/user/bias-beat', 'song.qua']),
    ['song.qua']);
  assert.deepEqual(fileImport.extractFilePathsFromArgv(['Bias Beat.exe']), []);
  assert.deepEqual(fileImport.extractFilePathsFromArgv(['Bias Beat.exe', '--updated']), []);
  assert.deepEqual(fileImport.extractFilePathsFromArgv([]), []);
  assert.deepEqual(fileImport.extractFilePathsFromArgv(null), []);
});

test('pairFiles: map + audio together pair up', () => {
  const map = { name: 'hype-boy.biasbeat', kind: 'map', map: { title: 'Hype Boy', artist: 'NewJeans' } };
  const audio = { name: 'NewJeans - Hype Boy.mp3', kind: 'audio' };
  const { pairs, audioOnly, unsupported } = fileImport.pairFiles([map, audio]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].audio, audio);
  assert.equal(audioOnly.length, 0);
  assert.equal(unsupported.length, 0);
});

test('pairFiles: two difficulties share one song file', () => {
  const debut = { name: 'hype-boy-debut.biasbeat', kind: 'map', map: { title: 'Hype Boy' } };
  const comeback = { name: 'hype-boy-comeback.biasbeat', kind: 'map', map: { title: 'Hype Boy' } };
  const audio = { name: 'Hype Boy.mp3', kind: 'audio' };
  const { pairs, audioOnly } = fileImport.pairFiles([debut, comeback, audio]);
  assert.equal(pairs[0].audio, audio);
  assert.equal(pairs[1].audio, audio);
  assert.equal(audioOnly.length, 0);
});

test('pairFiles: several songs match maps by name', () => {
  const hype = { name: 'a.biasbeat', kind: 'map', map: { title: 'Hype Boy', artist: 'NewJeans', audio: { fileName: 'NewJeans - Hype Boy.mp3' } } };
  const dive = { name: 'b.biasbeat', kind: 'map', map: { title: 'LOVE DIVE', artist: 'IVE', audio: { fileName: 'IVE - LOVE DIVE.mp3' } } };
  const hypeAudio = { name: 'NewJeans - Hype Boy.mp3', kind: 'audio' };
  const diveAudio = { name: 'IVE - LOVE DIVE.mp3', kind: 'audio' };
  const extra = { name: 'Some Other Song.mp3', kind: 'audio' };
  const { pairs, audioOnly } = fileImport.pairFiles([hype, dive, diveAudio, extra, hypeAudio]);
  assert.equal(pairs[0].audio, hypeAudio);
  assert.equal(pairs[1].audio, diveAudio);
  assert.deepEqual(audioOnly, [extra]);
});

test('pairFiles: lone map, lone song, unsupported', () => {
  const map = { name: 'a.biasbeat', kind: 'map', map: {} };
  const song = { name: 'song.mp3', kind: 'audio' };
  const junk = { name: 'readme.txt', kind: 'unsupported' };
  assert.equal(fileImport.pairFiles([map]).pairs[0].audio, null);
  assert.deepEqual(fileImport.pairFiles([song]).audioOnly, [song]);
  assert.deepEqual(fileImport.pairFiles([junk]).unsupported, [junk]);
  assert.deepEqual(fileImport.pairFiles([]), { pairs: [], audioOnly: [], unsupported: [] });
});

test('size limits and title/artist guessing', () => {
  assert.match(fileImport.sizeError('big.biasbeat', 11 * 1024 * 1024), /too large/);
  assert.match(fileImport.sizeError('big.mp3', 81 * 1024 * 1024), /too large/);
  assert.equal(fileImport.sizeError('ok.biasbeat', 1024), null);
  assert.equal(fileImport.guessTitleFromFileName('NewJeans - Hype Boy.mp3'), 'Hype Boy');
  assert.equal(fileImport.guessArtistFromFileName('NewJeans - Hype Boy.mp3'), 'NewJeans');
  assert.equal(fileImport.guessTitleFromFileName('my_song.mp3'), 'my song');
  assert.equal(fileImport.guessArtistFromFileName('my_song.mp3'), 'Unknown Artist');
});

test('.biasbeat export round-trips and legacy .biasbeat.json still imports', () => {
  const map = {
    title: 'Round Trip', artist: 'Tester', creator: 'Clifton',
    difficultyName: 'Comeback', genre: 'K-Pop', tags: ['k-pop'],
    keys: 4, bpm: 120, offsetMs: 0, durationMs: 60000,
    audio: { type: 'file', fileName: 'song.mp3' },
    sections: [{ time: 0, label: 'Intro' }], lyrics: [],
    notes: [{ time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2500 }]
  };
  const text = parsers.serializeNative(map);
  assert.equal(parsers.parseAnyMapFile('round-trip.biasbeat', text).title, 'Round Trip');
  assert.equal(parsers.parseAnyMapFile('round-trip.biasbeat.json', text).title, 'Round Trip');
  assert.equal(parsers.parseAnyMapFile('round-trip.json', text).notes.length, 2);
});

test('parseFileNameMeta: strips downloader junk, parses Artist - Title', () => {
  assert.deepEqual(fileImport.parseFileNameMeta('IVE_-_XOXZ__SPOTISAVER.mp3'),
    { artist: 'IVE', title: 'XOXZ' });
  assert.deepEqual(fileImport.parseFileNameMeta('NewJeans_-_Hype_Boy__SPOTISAVER.mp3'),
    { artist: 'NewJeans', title: 'Hype Boy' });
  assert.deepEqual(fileImport.parseFileNameMeta('ILLIT - Magnetic (Official Audio).mp3'),
    { artist: 'ILLIT', title: 'Magnetic' });
  assert.deepEqual(fileImport.parseFileNameMeta('KiiiKiii - 404 (New Era).mp3'),
    { artist: 'KiiiKiii', title: '404 (New Era)' });
  assert.deepEqual(fileImport.parseFileNameMeta('Smoke Artist - Solo Song.wav'),
    { artist: 'Smoke Artist', title: 'Solo Song' });
  assert.deepEqual(fileImport.parseFileNameMeta('TWICE – What is Love.mp3'),
    { artist: 'TWICE', title: 'What is Love' });
  assert.equal(fileImport.guessTitleFromFileName('IVE_-_XOXZ__SPOTISAVER.mp3'), 'XOXZ');
  assert.equal(fileImport.guessArtistFromFileName('IVE_-_XOXZ__SPOTISAVER.mp3'), 'IVE');
  assert.equal(fileImport.guessArtistFromFileName('just-a-song.mp3'), 'Unknown Artist');
});
