/* Pure helpers for opening / dropping files into Bias Beat.
 * Shared by main process (argv), renderer (drag-drop, dialogs) and tests.
 * No filesystem or DOM access here. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.fileImport = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAP_EXTS = ['.biasbeat', '.biasbeat.json', '.osu', '.qua', '.json'];
  const AUDIO_EXTS = ['.mp3', '.ogg', '.wav', '.m4a', '.flac'];
  const PACKAGE_EXTS = ['.biasbeatset', '.osz', '.qp'];
  const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;
  const MAX_MAP_BYTES = 10 * 1024 * 1024;
  const MAX_AUDIO_BYTES = 80 * 1024 * 1024;

  function baseName(name) {
    return String(name || '').split(/[\\/]/).pop() || '';
  }

  /* 'map' | 'audio' | 'package' | 'unsupported', by file name only. */
  function fileKind(name) {
    const lower = baseName(name).toLowerCase();
    if (!lower || lower.startsWith('.')) {
      // ".biasbeat" as a whole name is an extension with no stem: still a map.
      if (lower === '.biasbeat') return 'map';
      if (!lower.includes('.', 1)) return 'unsupported';
    }
    for (const ext of PACKAGE_EXTS) if (lower.endsWith(ext)) return 'package';
    for (const ext of MAP_EXTS) if (lower.endsWith(ext)) return 'map';
    for (const ext of AUDIO_EXTS) if (lower.endsWith(ext)) return 'audio';
    return 'unsupported';
  }

  function isSupportedName(name) { return fileKind(name) !== 'unsupported'; }

  /* Extract opened-file paths from a process argv array.
   * Packaged: [exe, file...]. Dev: [electron, appPath, file...].
   * Flags (starting with -) and the exe/app path are skipped; only
   * supported map/audio paths are returned, in order, de-duplicated. */
  function extractFilePathsFromArgv(argv) {
    if (!Array.isArray(argv) || argv.length < 2) return [];
    let rest = argv.slice(1).filter(a => typeof a === 'string' && a && !a.startsWith('-'));
    // Drop the app path in dev launches: a leading entry that is not a
    // supported file ("." , a folder, or a .js entry point).
    if (rest.length && !isSupportedName(rest[0])) rest = rest.slice(1);
    const seen = new Set();
    const out = [];
    for (const p of rest) {
      if (!isSupportedName(p) || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
    return out;
  }

  function sizeError(name, size) {
    const kind = fileKind(name);
    if (kind === 'map' && size > MAX_MAP_BYTES) {
      return baseName(name) + ' is too large for a beatmap (' +
        Math.round(size / 1048576) + ' MB, limit 10 MB).';
    }
    if (kind === 'package' && size > MAX_PACKAGE_BYTES) {
      return baseName(name) + ' is too large for a map package (' +
        Math.round(size / 1048576) + ' MB, limit 100 MB).';
    }
    if (kind === 'audio' && size > MAX_AUDIO_BYTES) {
      return baseName(name) + ' is too large (' +
        Math.round(size / 1048576) + ' MB, limit 80 MB).';
    }
    return null;
  }

  function normalizeTokens(s) {
    return String(s || '').toLowerCase()
      .replace(/\.(biasbeat\.json|biasbeat|osu|qua|json|mp3|ogg|wav|m4a|flac)$/i, '')
      .replace(/\[[^\]]*\]/g, ' ')
      .split(/[^a-z0-9]+/)
      .filter(t => t.length > 1 && !['debut', 'comeback', 'encore', '4k', '7k', 'the', 'feat'].includes(t));
  }

  /* How well an audio file name matches a map (by its declared audio
   * file name, title and artist, plus the map file's own name). */
  function matchScore(mapItem, audioItem) {
    const map = mapItem.map || {};
    const hints = [map.audio && map.audio.fileName, map.title, map.artist, mapItem.name]
      .filter(Boolean).join(' ');
    const mapTokens = new Set(normalizeTokens(hints));
    const audioTokens = normalizeTokens(audioItem.name);
    if (!audioTokens.length || !mapTokens.size) return 0;
    let hits = 0;
    for (const t of audioTokens) if (mapTokens.has(t)) hits++;
    return hits / audioTokens.length;
  }

  /* Pair map items with audio items.
   * Items: {name, kind, map?} — kind from fileKind(), map is the parsed
   * beatmap when available (used for name matching).
   * Returns {pairs: [{map, audio|null}], audioOnly: [...], unsupported: [...]}
   * Rules:
   *  - one audio dropped with any number of maps pairs with every map
   *    (e.g. two difficulties of the same song + the song file);
   *  - with several audios, each map takes its best name match
   *    (score >= 0.34), an audio may serve several maps;
   *  - audios paired with nothing are audioOnly (new-song flow). */
  function pairFiles(items) {
    const maps = [], audios = [], unsupported = [];
    for (const item of items || []) {
      const kind = item.kind || fileKind(item.name);
      if (kind === 'map') maps.push(item);
      else if (kind === 'audio') audios.push(item);
      else unsupported.push(item);
    }
    const usedAudio = new Set();
    const pairs = maps.map(mapItem => {
      let audio = null;
      if (audios.length === 1) {
        audio = audios[0];
      } else if (audios.length > 1) {
        let best = 0;
        for (const candidate of audios) {
          const score = matchScore(mapItem, candidate);
          if (score > best) { best = score; audio = candidate; }
        }
        if (best < 0.34) audio = null;
      }
      if (audio) usedAudio.add(audio);
      return { map: mapItem, audio };
    });
    return { pairs, audioOnly: audios.filter(a => !usedAudio.has(a)), unsupported };
  }

  /* Downloader junk that rides along in song file names
   * ("IVE_-_XOXZ__SPOTISAVER.mp3" -> artist IVE, title XOXZ).
   * Stripped as whole tokens / bracketed tags, never from inside a
   * real word. */
  const FILE_NAME_JUNK = [
    /\bspotisaver\b/gi, /\bspotifydownloader\b/gi, /\by2mate\b/gi,
    /\bofficial\s+(audio|video|mv|music\s+video|lyric\s+video)\b/gi,
    /\blyrics?\b/gi, /\baudio\b/gi, /\bhd\b/gi, /\b4k\b/gi,
    /\b320\s?kbps\b/gi, /\bmp3\b/gi
  ];
  function cleanFileNamePart(s) {
    let out = String(s || '')
      .replace(/\[[^\]]*\]/g, ' ')
      // Drop parentheticals only when they're downloader junk or a
      // feature credit — "(New Era)" is part of the title.
      .replace(/\(([^)]*)\)/g, (m, inner) =>
        /official|lyric|audio|video|feat|spotisaver|mv\b/i.test(inner) ? ' ' : m)
      .replace(/[_]+/g, ' ');
    for (const re of FILE_NAME_JUNK) out = out.replace(re, ' ');
    return out.replace(/\s+/g, ' ').replace(/^[\s\-–—]+|[\s\-–—]+$/g, '').trim();
  }
  /* "Artist - Title" (hyphen / en / em dash, underscores as spaces)
   * -> {artist, title}; no separator -> title only. */
  function parseFileNameMeta(name) {
    const stem = baseName(name).replace(/\.[^.]+$/, '');
    const parts = stem.split(/\s+[-–—]\s+|_[-–—]_/);
    if (parts.length > 1) {
      const artist = cleanFileNamePart(parts[0]);
      const title = cleanFileNamePart(parts.slice(1).join(' - '));
      if (artist && title) return { artist, title };
      if (title) return { artist: 'Unknown Artist', title };
    }
    return {
      artist: 'Unknown Artist',
      title: cleanFileNamePart(stem) || 'My Comeback Stage'
    };
  }
  function guessTitleFromFileName(name) {
    return parseFileNameMeta(name).title;
  }
  function guessArtistFromFileName(name) {
    return parseFileNameMeta(name).artist;
  }

  return {
    MAP_EXTS, AUDIO_EXTS, PACKAGE_EXTS, MAX_MAP_BYTES, MAX_AUDIO_BYTES, MAX_PACKAGE_BYTES,
    baseName, fileKind, isSupportedName, extractFilePathsFromArgv,
    sizeError, pairFiles, matchScore,
    guessTitleFromFileName, guessArtistFromFileName, parseFileNameMeta
  };
});
