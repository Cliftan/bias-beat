/* Map file parsers/serializers: native .biasbeat (legacy
 * .biasbeat.json still imports), osu!mania .osu,
 * Quaver .qua. All parsers throw Error with a clear message on bad input.
 * Fixtures in tests are synthetic — no copyrighted map files. */
(function (root, factory) {
  const config = (typeof module !== 'undefined' && module.exports)
    ? require('./config.js') : root.BF.config;
  const logic = (typeof module !== 'undefined' && module.exports)
    ? require('./logic.js') : root.BF.logic;
  const api = factory(config, logic);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.parsers = api;
})(typeof window !== 'undefined' ? window : globalThis, function (config, logic) {
  'use strict';

  function cleanMap(m) {
    // Tempo map (v1.6): timingPoints is the source of truth when
    // present; bpm/offsetMs always mirror its first point so old
    // readers (and the library) still see the opening tempo.
    const timingPoints = logic.sanitizeTimingPoints(
      m.timingPoints, m.bpm, m.offsetMs);
    const svPoints = logic.sanitizeSvPoints(m.svPoints);
    const out = {
      id: m.id || logic.uid('map'),
      title: String(m.title || 'Untitled Stage'),
      artist: String(m.artist || 'Unknown Artist'),
      creator: String(m.creator || 'Clifton'),
      difficultyName: String(m.difficultyName || 'Comeback'),
      genre: String(m.genre || config.GENRE_DEFAULT),
      tags: Array.isArray(m.tags) ? m.tags.map(String) : [],
      keys: m.keys === 7 ? 7 : 4,
      bpm: timingPoints[0].bpm,
      // Grid phase only: normalize by whole beats into [0, beatMs).
      offsetMs: timingPoints[0].timeMs,
      timingPoints,
      durationMs: Number(m.durationMs) || 0,
      audio: m.audio && typeof m.audio === 'object' ? m.audio : { type: 'builtin', trackId: 'tutorial-1' },
      background: m.background || null, // {storedName} | {dataUrl} | null
      accentTheme: m.accentTheme || 'seoul-neon',
      sections: Array.isArray(m.sections)
        ? m.sections.filter(s => s && Number.isFinite(s.time)).map(s => ({ time: Math.round(s.time), label: String(s.label || 'Section') }))
        : [],
      lyrics: Array.isArray(m.lyrics)
        ? m.lyrics.filter(s => s && Number.isFinite(s.time)).map(s => ({ time: Math.round(s.time), text: String(s.text || '') }))
        : [],
      notes: logic.sortNotes((m.notes || []).map(n => {
        const note = { time: Math.round(n.time), lane: Math.round(n.lane) };
        if (n.endTime != null && n.endTime > n.time) note.endTime = Math.round(n.endTime);
        return note;
      })),
      source: m.source || 'custom',
      songId: m.songId || undefined,
      hue: Number.isFinite(m.hue) ? m.hue : undefined
    };
    // Scroll-speed sections; omitted entirely on charts without
    // them so old files stay byte-identical in shape.
    if (svPoints.length) out.svPoints = svPoints;
    return out;
  }

  function serializeNative(map) {
    const m = cleanMap(map);
    delete m.songId; delete m.hue;
    // Never embed local audio bytes/paths in an exported map file.
    if (m.audio && m.audio.type === 'file') m.audio = { type: 'file', fileName: m.audio.fileName || 'audio.mp3' };
    if (m.background && m.background.dataUrl) m.background = { fileName: m.background.fileName || 'background.png' };
    return JSON.stringify({
      format: config.FILE_FORMAT,
      version: config.FILE_FORMAT_VERSION,
      exportedBy: config.APP_NAME,
      map: m
    }, null, 2);
  }

  /* Stored map file (userData/maps/*.biasbeat): same native format,
   * but local audio/background *references* (storedName into the
   * audio/ and backgrounds/ folders) are preserved so the map still
   * plays after a restart, and id/source survive so scores and
   * favourites keep pointing at the same map. Exported files use
   * serializeNative above, which strips those local references. */
  function serializeStoredNative(map) {
    const m = cleanMap(map);
    return JSON.stringify({
      format: config.FILE_FORMAT,
      version: config.FILE_FORMAT_VERSION,
      exportedBy: config.APP_NAME,
      map: m
    }, null, 2) + '\n';
  }

  function parseStoredNative(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Not a valid ' + config.APP_NAME + ' map file (bad JSON).'); }
    const m = data && data.map ? data.map : data;
    if (!m || !Array.isArray(m.notes)) throw new Error('Map file has no notes array — is this a ' + config.FILE_EXT + ' file?');
    // No validateChart rejection here: a stored file is the user's
    // own map (possibly a draft, or a legacy chart with overlapping
    // notes the editor would not create today). Rejecting it would
    // make the map vanish from the binder while its file sits in
    // the maps folder reported as corrupt. cleanMap sanitizes the
    // shape; chart validity is an editor/import concern.
    return cleanMap(m); // keeps id + source (unlike import)
  }

  function parseNative(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Not a valid ' + config.APP_NAME + ' map file (bad JSON).'); }
    const m = data && data.map ? data.map : data;
    if (!m || !Array.isArray(m.notes)) throw new Error('Map file has no notes array — is this a ' + config.FILE_EXT + ' file?');
    const map = cleanMap(m);
    map.id = logic.uid('map'); // imported copy gets a fresh id
    map.source = 'imported';
    const errors = logic.validateChart(map);
    if (errors.length) throw new Error('Imported chart is invalid: ' + errors[0]);
    return map;
  }

  /* osu!mania .osu: Metadata, CircleSize = key count, every
   * uninherited timing point becomes a tempo section (first gives
   * BPM/offset), HitObjects x -> lane, type bit 128 (mania hold)
   * with endTime as the first hitSound param field. */
  function parseOsu(text) {
    if (!/osu file format/i.test(text) && !text.includes('[HitObjects]')) {
      throw new Error('Not an .osu file (missing osu header / HitObjects).');
    }
    const meta = {};
    let keys = 4, section = '', audioFile = '';
    const timingPoints = [];
    const svPoints = [];
    const notes = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) continue;
      if (line.startsWith('[')) { section = line; continue; }
      if (section === '[General]' && line.startsWith('AudioFilename:')) audioFile = line.split(':').slice(1).join(':').trim();
      if (section === '[Metadata]' && line.includes(':')) {
        const i = line.indexOf(':');
        meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      if (section === '[Difficulty]' && line.startsWith('CircleSize:')) {
        keys = Math.round(parseFloat(line.split(':')[1])) || 4;
      }
      if (section === '[TimingPoints]') {
        const p = line.split(',');
        const beatLength = parseFloat(p[1]);
        const uninherited = p.length < 7 || p[6] === '1';
        const timeMs = Math.round(parseFloat(p[0]));
        if (uninherited && beatLength > 0 && Number.isFinite(timeMs)) {
          timingPoints.push({
            timeMs,
            bpm: Math.round((60000 / beatLength) * 100) / 100
          });
        } else if (!uninherited && beatLength < 0 && Number.isFinite(timeMs)) {
          // Green line: beatLength = -100 / sliderVelocity.
          svPoints.push({ timeMs, multiplier: -100 / beatLength });
        }
      }
      if (section === '[HitObjects]') {
        const p = line.split(',');
        if (p.length < 5) continue;
        const x = parseFloat(p[0]), time = Math.round(parseFloat(p[2])), type = parseInt(p[3], 10);
        if (!Number.isFinite(x) || !Number.isFinite(time)) continue;
        const lane = logic.clamp(Math.floor(x * keys / 512), 0, keys - 1);
        const note = { time, lane };
        if (type & 128) { // mania hold: params are endTime:hitSample
          const end = Math.round(parseFloat(String(p[5] || '').split(':')[0]));
          if (Number.isFinite(end) && end > time) note.endTime = end;
        }
        notes.push(note);
      }
    }
    if (keys !== 4 && keys !== 7) throw new Error('Only 4K and 7K osu!mania charts are supported (this one is ' + keys + 'K).');
    if (!notes.length) throw new Error('No hit objects found in this .osu file.');
    const map = cleanMap({
      title: meta.TitleUnicode || meta.Title || 'Imported Stage',
      artist: meta.ArtistUnicode || meta.Artist || 'Unknown Artist',
      creator: meta.Creator || 'Unknown Mapper',
      difficultyName: meta.Version || 'Comeback',
      genre: config.GENRE_DEFAULT,
      keys, timingPoints, svPoints,
      durationMs: Math.max(...notes.map(n => n.endTime || n.time)) + 2000,
      audio: { type: 'file', fileName: audioFile || 'audio.mp3' },
      notes, source: 'imported'
    });
    const errors = logic.validateChart(map);
    if (errors.length) throw new Error('Imported .osu chart is invalid: ' + errors[0]);
    return map;
  }

  /* Quaver .qua: small YAML subset — top-level scalars, TimingPoints
   * (StartTime/Bpm), HitObjects (StartTime/Lane 1-based/EndTime). */
  function parseQua(text) {
    if (!/HitObjects\s*:/.test(text)) throw new Error('Not a .qua file (missing HitObjects).');
    const meta = {};
    let section = '', current = null, timing = null, sv = null;
    const notes = [];
    const timingEntries = [];
    const svEntries = [];
    let maxLane = 0, modeKeys = 0;
    const scalar = (line) => {
      const i = line.indexOf(':');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')];
    };
    for (const rawLine of text.split(/\r?\n/)) {
      if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
      const indent = rawLine.length - rawLine.trimStart().length;
      const line = rawLine.trim();
      if (indent === 0 && line.endsWith(':') && !line.startsWith('-')) { section = line.slice(0, -1); current = null; timing = null; sv = null; continue; }
      if (indent === 0 && line.includes(':') && !line.startsWith('-') &&
          section !== 'TimingPoints' && section !== 'HitObjects') {
        const [k, v] = scalar(line);
        meta[k] = v; section = '';
        if (k === 'Mode') modeKeys = /7/.test(v) ? 7 : 4;
        continue;
      }
      if (section === 'TimingPoints') {
        if (line.startsWith('-')) {
          timing = {};
          timingEntries.push(timing);
          const rest = line.slice(1).trim();
          if (rest.includes(':')) { const [k, v] = scalar(rest); timing[k] = v; }
        }
        else if (timing && line.includes(':')) { const [k, v] = scalar(line); timing[k] = v; }
      }
      if (section === 'SliderVelocities') {
        if (line.startsWith('-')) {
          sv = {};
          svEntries.push(sv);
          const rest = line.slice(1).trim();
          if (rest.includes(':')) { const [k, v] = scalar(rest); sv[k] = v; }
        }
        else if (sv && line.includes(':')) { const [k, v] = scalar(line); sv[k] = v; }
      }
      if (section === 'HitObjects') {
        if (line.startsWith('-')) {
          current = {};
          notes.push(current);
          const rest = line.slice(1).trim();
          if (rest.includes(':')) { const [k, v] = scalar(rest); current[k] = v; }
        } else if (current && line.includes(':')) {
          const [k, v] = scalar(line); current[k] = v;
        }
      }
    }
    const parsed = [];
    for (const o of notes) {
      const time = Math.round(parseFloat(o.StartTime));
      const lane1 = Math.round(parseFloat(o.Lane));
      if (!Number.isFinite(time) || !Number.isFinite(lane1)) continue;
      maxLane = Math.max(maxLane, lane1);
      const note = { time, lane: lane1 - 1 };
      const end = Math.round(parseFloat(o.EndTime));
      if (Number.isFinite(end) && end > time) note.endTime = end;
      parsed.push(note);
    }
    if (!parsed.length) throw new Error('No hit objects found in this .qua file.');
    const keys = modeKeys || (maxLane > 4 ? 7 : 4);
    if (keys !== 4 && keys !== 7) throw new Error('Only 4K and 7K Quaver charts are supported.');
    const map = cleanMap({
      title: meta.Title || 'Imported Stage',
      artist: meta.Artist || 'Unknown Artist',
      creator: meta.Creator || 'Unknown Mapper',
      difficultyName: meta.DifficultyName || 'Comeback',
      genre: config.GENRE_DEFAULT,
      keys,
      timingPoints: timingEntries
        .map(t => ({
          timeMs: Math.round(parseFloat(t.StartTime)) || 0,
          bpm: parseFloat(t.Bpm) || 0
        }))
        .filter(t => t.bpm > 0),
      svPoints: svEntries
        .map(t => ({
          timeMs: Math.round(parseFloat(t.StartTime)) || 0,
          multiplier: parseFloat(t.Multiplier) || 0
        }))
        .filter(t => t.multiplier > 0),
      durationMs: Math.max(...parsed.map(n => n.endTime || n.time)) + 2000,
      audio: { type: 'file', fileName: meta.AudioFile || 'audio.mp3' },
      notes: parsed, source: 'imported'
    });
    const errors = logic.validateChart(map);
    if (errors.length) throw new Error('Imported .qua chart is invalid: ' + errors[0]);
    return map;
  }

  /* Export to osu!mania .osu, writing every timing point back as an
   * uninherited point so BPM changes survive the round-trip. */
  function serializeOsu(map) {
    const m = cleanMap(map);
    const points = logic.timingPointsFor(m);
    const lines = [
      'osu file format v14', '',
      '[General]',
      'AudioFilename: ' + ((m.audio && m.audio.fileName) || 'audio.mp3'),
      'Mode: 3', '',
      '[Metadata]',
      'Title:' + m.title,
      'Artist:' + m.artist,
      'Creator:' + m.creator,
      'Version:' + m.difficultyName,
      'Tags:' + (m.tags || []).join(' '), '',
      '[Difficulty]',
      'CircleSize:' + m.keys, '',
      '[TimingPoints]'
    ];
    const timingLines = points.map(p => ({
      timeMs: p.timeMs,
      text: p.timeMs + ',' + (60000 / p.bpm).toFixed(6) + ',4,2,0,100,1,0'
    }));
    for (const p of logic.svPointsFor(m)) {
      timingLines.push({
        timeMs: p.timeMs,
        text: p.timeMs + ',' + (-100 / p.multiplier).toFixed(6) + ',4,2,0,100,0,0'
      });
    }
    timingLines.sort((a, b) => a.timeMs - b.timeMs);
    for (const l of timingLines) lines.push(l.text);
    lines.push('', '[HitObjects]');
    for (const n of m.notes) {
      const x = Math.round((n.lane + 0.5) * 512 / m.keys);
      if (n.endTime != null) {
        lines.push(x + ',192,' + n.time + ',128,0,' + n.endTime + ':0:0:0:0:');
      } else {
        lines.push(x + ',192,' + n.time + ',1,0,0:0:0:0:');
      }
    }
    return lines.join('\n') + '\n';
  }

  /* Export to Quaver .qua with all timing points. */
  function serializeQua(map) {
    const m = cleanMap(map);
    const points = logic.timingPointsFor(m);
    const q = s => "'" + String(s).replace(/'/g, "''") + "'";
    const lines = [
      'AudioFile: ' + ((m.audio && m.audio.fileName) || 'audio.mp3'),
      'Title: ' + q(m.title),
      'Artist: ' + q(m.artist),
      'Creator: ' + q(m.creator),
      'DifficultyName: ' + q(m.difficultyName),
      'Mode: Keys' + m.keys,
      'TimingPoints:'
    ];
    for (const p of points) {
      lines.push('- StartTime: ' + p.timeMs);
      lines.push('  Bpm: ' + p.bpm);
    }
    const svPts = logic.svPointsFor(m);
    if (svPts.length) {
      lines.push('SliderVelocities:');
      for (const p of svPts) {
        lines.push('- StartTime: ' + p.timeMs);
        lines.push('  Multiplier: ' + p.multiplier);
      }
    }
    lines.push('HitObjects:');
    for (const n of m.notes) {
      lines.push('- StartTime: ' + n.time);
      lines.push('  Lane: ' + (n.lane + 1));
      if (n.endTime != null) lines.push('  EndTime: ' + n.endTime);
    }
    return lines.join('\n') + '\n';
  }

  function parseAnyMapFile(fileName, text) {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.osu')) return parseOsu(text);
    if (lower.endsWith('.qua')) return parseQua(text);
    if (lower.endsWith('.biasbeat') || lower.endsWith('.json')) return parseNative(text);
    // Sniff content when the extension is unknown.
    if (/osu file format/i.test(text)) return parseOsu(text);
    if (/^HitObjects\s*:/m.test(text)) return parseQua(text);
    return parseNative(text);
  }

  return {
    cleanMap, serializeNative, parseNative, serializeStoredNative,
    parseStoredNative, parseOsu, parseQua,
    serializeOsu, serializeQua, parseAnyMapFile
  };
});
