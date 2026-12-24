/* Shared starter-song definitions for the OPTIONAL starter pack:
 * the 6 K-pop songs whose
 * CHARTS ship with Bias Beat (bundled default stages + standalone pack).
 * No song audio is ever included; players attach their own file.
 * BPM/durations checked against Tunebat/SongBPM/Wikipedia listings. */
'use strict';

const SECTION_PLAN = [
  [0.00, 'Intro'], [0.07, 'Verse'], [0.22, 'Pre-Chorus'], [0.34, 'Chorus'],
  [0.46, 'Post-Chorus'], [0.54, 'Verse'], [0.66, 'Pre-Chorus'],
  [0.76, 'Chorus'], [0.87, 'Bridge'], [0.92, 'Final Chorus']
];

const SONGS = [
  { title: 'Hype Boy', artist: 'NewJeans', hue: 200, bpm: 100, seconds: 179, profile: 'ballad',
    style: 'chill girl-group pop', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.34 }, { name: 'Comeback', keys: 4, density: 0.54 } ] },
  { title: 'LOVE DIVE', artist: 'IVE', hue: 330, bpm: 118, seconds: 177, profile: 'standard',
    style: 'dark electropop', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.38 }, { name: 'Comeback', keys: 4, density: 0.58 } ] },
  { title: 'Dynamite', artist: 'BTS', hue: 45, bpm: 114, seconds: 199, profile: 'funk',
    style: 'disco-pop', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.38 }, { name: 'Comeback', keys: 4, density: 0.58 } ] },
  { title: 'What is Love?', artist: 'TWICE', hue: 300, bpm: 170, seconds: 208, profile: 'bubblegum',
    style: 'bright bubblegum pop (170 BPM, double-time)', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.22 }, { name: 'Comeback', keys: 4, density: 0.38 } ] },
  { title: 'ANTIFRAGILE', artist: 'LE SSERAFIM', hue: 0, bpm: 105, seconds: 184, profile: 'drop',
    style: 'reggaeton-pop drop', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.42 }, { name: 'Comeback', keys: 4, density: 0.62 } ] },
  { title: "God's Menu", artist: 'Stray Kids', hue: 120, bpm: 157, seconds: 168, profile: 'drop',
    style: 'hard boy-group trap drop (157 BPM, double-time)', accent: 'seoul-neon',
    diffs: [ { name: 'Debut', keys: 4, density: 0.26 }, { name: 'Encore', keys: 7, density: 0.46 } ] }
];


function slug(s) {
  return s.toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function songId(song) { return 'starter-song-' + slug(song.artist) + '-' + slug(song.title); }
function chartId(song, diff) {
  return 'starter-' + slug(song.artist) + '-' + slug(song.title) + '-' +
    slug(diff.name) + '-' + diff.keys + 'k';
}

/* Build all 12 starter chart maps (deterministic, stable IDs). */
function buildStarterMaps(logic) {
  const maps = [];
  for (const song of SONGS) {
    const durationMs = song.seconds * 1000;
    const beatMs = 60000 / song.bpm;
    const sections = SECTION_PLAN.map(([frac, label]) => ({
      time: Math.round((frac * durationMs) / (beatMs * 4)) * Math.round(beatMs * 4),
      label
    })).filter((s, i, a) => i === 0 || s.time > a[i - 1].time);
    for (const diff of song.diffs) {
      const notes = logic.autoChart({
        bpm: song.bpm, offsetMs: 0, durationMs, keys: diff.keys,
        density: diff.density, profile: song.profile,
        seed: logic.hashString(song.artist + song.title + diff.name)
      });
      maps.push({
        id: chartId(song, diff), songId: songId(song),
        title: song.title, artist: song.artist, creator: 'Muse (starter chart)',
        difficultyName: diff.name, genre: 'K-Pop',
        tags: ['k-pop', 'starter', song.style],
        keys: diff.keys, bpm: song.bpm, offsetMs: 0, durationMs,
        audio: { type: 'file', fileName: song.artist + ' - ' + song.title + '.mp3' },
        accentTheme: song.accent, hue: song.hue,
        sections, lyrics: [], notes, source: 'starter'
      });
    }
  }
  return maps;
}

module.exports = { SONGS, SECTION_PLAN, slug, songId, chartId, buildStarterMaps };
