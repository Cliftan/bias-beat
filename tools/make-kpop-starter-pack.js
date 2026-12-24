#!/usr/bin/env node
/* Generate the Bias Beat K-pop starter map pack.
 * Charts are original note patterns generated on each song's verified
 * BPM grid (section-aware density via core autoChart). No audio, lyrics,
 * or artwork are included: the player attaches their own song file on
 * import. BPM/duration sources are cited in the pack README. */
'use strict';
const fs = require('fs');
const path = require('path');
const logic = require('../src/core/logic.js');
const parsers = require('../src/core/parsers.js');
const { SONGS, slug, buildStarterMaps } = require('./starter-songs.js');

const OUT = path.join(__dirname, '..', '..', 'your_files', 'bias-beat', 'kpop-starter-pack');
const MAPS = path.join(OUT, 'maps');
fs.mkdirSync(MAPS, { recursive: true });

const rows = [];
const starterMaps = buildStarterMaps(logic);
let mapIndex = 0;
for (const song of SONGS) {
  for (const diff of song.diffs) {
    const map = Object.assign({}, starterMaps[mapIndex++], { source: 'imported' });
    delete map.id; delete map.songId; delete map.hue;
    const notes = map.notes;
    const errors = logic.validateChart(map);
    if (errors.length) throw new Error(song.title + ' ' + diff.name + ': ' + errors.join('; '));
    const text = parsers.serializeNative(map);
    const back = parsers.parseNative(text);
    if (back.notes.length !== notes.length) throw new Error('Round-trip note count mismatch: ' + song.title);
    const file = slug(song.artist) + '-' + slug(song.title) + '-' + slug(diff.name) + '-' + diff.keys + 'k.biasbeat';
    fs.writeFileSync(path.join(MAPS, file), text);
    const d = logic.difficulty(map);
    rows.push({ song, diff, file, notes: notes.length, holds: notes.filter(n => n.endTime).length, rating: d.rating, nps: d.nps });
    console.log(file, notes.length + ' notes', 'rating ' + d.rating);
  }
}

const lines = [];
lines.push('Bias Beat — K-pop Starter Map Pack');
lines.push('==================================');
lines.push('');
lines.push('12 charts for 6 songs, 2 difficulties each. Map files only: no audio');
lines.push('is included. You attach your own song file for each map.');
lines.push('Note: this pack is optional and NOT preinstalled in Bias Beat.');
lines.push('Tip: drag a chart and its song file onto the game window together');
lines.push('and they pair up automatically.');
lines.push('');
lines.push('HOW TO USE');
lines.push('1. In Bias Beat, click "Import map / song (.biasbeat / .osu / .qua / audio)".');
lines.push('2. Pick a .biasbeat file from the maps folder.');
lines.push('3. When asked, attach your audio file for that song (mp3/ogg/wav/m4a).');
lines.push('4. Play it, or open it in the editor to tweak notes/offset.');
lines.push('   Repeat per difficulty (the same audio file works for both).');
lines.push('');
lines.push('TRACKS (BPM / length checked against Tunebat/SongBPM/Wikipedia listings)');
for (const r of rows) {
  lines.push('- ' + r.song.artist + ' - ' + r.song.title + ' [' + r.diff.name + ' ' + r.diff.keys + 'K]  ' +
    r.song.bpm + ' BPM, ' + Math.floor(r.song.seconds / 60) + ':' + String(r.song.seconds % 60).padStart(2, '0') +
    ', ' + r.notes + ' notes (' + r.holds + ' holds), difficulty ~' + r.rating + '  ->  maps/' + r.file);
}
lines.push('');
lines.push('HONEST NOTES ON THESE CHARTS');
lines.push('- These are starter charts: original note patterns generated on each');
lines.push('  song\'s BPM grid with section-aware density (verses sparser, choruses');
lines.push('  and drops denser), plus approximate section markers. They are not');
lines.push('  hand-mapped note-for-note to the vocals.');
lines.push('- Offset is set to 0 (first beat at song start). If notes feel');
lines.push('  consistently early/late against your audio file, open the map in');
lines.push('  the editor and nudge Offset, or use Settings > audio offset.');
lines.push('  Different audio rips can start at slightly different times.');
lines.push('- For a hand-tuned chart, send Muse the song file and it can');
lines.push('  calibrate offset from the actual waveform and remap sections.');
lines.push('');
fs.writeFileSync(path.join(OUT, 'README.txt'), lines.join('\n'));
console.log('Wrote ' + rows.length + ' maps to ' + MAPS);
