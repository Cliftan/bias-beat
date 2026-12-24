/* Packaged mapsets, osu!-style: a zip with chart(s) + song audio
 * (+ optional background) that imports in one go, audio attached.
 *   .biasbeatset  Bias Beat package (manifest.json + .biasbeat charts)
 *   .osz          osu! package (.osu charts + audio/background)
 *   .qp           Quaver package (.qua charts + audio)
 * Strict safety limits; executables/scripts inside packages are
 * ignored, path traversal is rejected outright. Pure logic over
 * Uint8Array via fflate (vendored in renderer, npm dep in Node). */
(function (root, factory) {
  const fflate = (typeof module !== 'undefined' && module.exports)
    ? require('fflate') : root.fflate;
  const fileImport = (typeof module !== 'undefined' && module.exports)
    ? require('./fileImport.js') : root.BF.fileImport;
  const api = factory(fflate, fileImport);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.packages = api;
})(typeof window !== 'undefined' ? window : globalThis, function (fflate, fileImport) {
  'use strict';

  const PACKAGE_EXTS = ['.biasbeatset', '.osz', '.qp'];
  const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;
  const MAX_ENTRIES = 200;
  const MAX_TOTAL_UNCOMPRESSED = 150 * 1024 * 1024;
  const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];

  function isPackageName(name) {
    const lower = fileImport.baseName(name).toLowerCase();
    return PACKAGE_EXTS.some(ext => lower.endsWith(ext));
  }

  function entryKind(entryName) {
    const lower = entryName.toLowerCase();
    if (lower.endsWith('/')) return 'directory';
    const base = fileImport.baseName(lower);
    if (base === 'manifest.json') return 'manifest';
    const kind = fileImport.fileKind(base);
    if (kind === 'map' || kind === 'audio') return kind;
    if (IMAGE_EXTS.some(ext => lower.endsWith(ext))) return 'image';
    return 'ignore'; // executables, scripts, readmes, anything else
  }

  function isTraversal(entryName) {
    const name = String(entryName).replace(/\\/g, '/');
    return name.startsWith('/') || /^[a-zA-Z]:/.test(name) ||
      name.split('/').some(part => part === '..');
  }

  /* Parse a package zip. Returns:
   * {charts: [{name, text}], audio: {name, bytes}|null,
   *  background: {name, bytes}|null, manifest: object|null}
   * Throws Error with a clear message on corrupt/unsafe packages. */
  function parsePackage(fileName, bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (arr.length > MAX_PACKAGE_BYTES) {
      throw new Error(fileName + ' is too large for a map package (limit 100 MB).');
    }
    if (arr.length < 4 || arr[0] !== 0x50 || arr[1] !== 0x4b) {
      throw new Error(fileName + ' is not a valid map package (not a zip file).');
    }
    let entryCount = 0;
    let totalUncompressed = 0;
    let traversal = null;
    let entries;
    try {
      entries = fflate.unzipSync(arr, {
        filter(file) {
          entryCount++;
          if (entryCount > MAX_ENTRIES) return false;
          if (isTraversal(file.name)) { traversal = file.name; return false; }
          totalUncompressed += file.originalSize || 0;
          // Only extract chart/audio/image/manifest entries.
          return entryKind(file.name) !== 'ignore' &&
            entryKind(file.name) !== 'directory';
        }
      });
    } catch (e) {
      throw new Error(fileName + ' could not be opened as a map package: ' + e.message);
    }
    if (traversal) {
      throw new Error(fileName + ' was rejected: it contains an unsafe path (' + traversal + ').');
    }
    if (entryCount > MAX_ENTRIES) {
      throw new Error(fileName + ' was rejected: too many files inside (' + entryCount + ', limit ' + MAX_ENTRIES + ').');
    }
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error(fileName + ' was rejected: contents are too large when unpacked (limit 150 MB).');
    }

    const charts = [];
    const audios = [];
    const images = [];
    let manifest = null;
    for (const [entryName, data] of Object.entries(entries)) {
      const kind = entryKind(entryName);
      const base = fileImport.baseName(entryName);
      if (kind === 'manifest') {
        try { manifest = JSON.parse(fflate.strFromU8(data)); } catch { manifest = null; }
      } else if (kind === 'map') {
        if (data.length > fileImport.MAX_MAP_BYTES) {
          throw new Error('Chart ' + base + ' inside ' + fileName + ' is too large (limit 10 MB).');
        }
        charts.push({ name: base, text: fflate.strFromU8(data) });
      } else if (kind === 'audio') {
        if (data.length > fileImport.MAX_AUDIO_BYTES) {
          throw new Error('Song ' + base + ' inside ' + fileName + ' is too large (limit 80 MB).');
        }
        audios.push({ name: base, bytes: data });
      } else if (kind === 'image') {
        images.push({ name: base, bytes: data });
      }
    }
    if (!charts.length) {
      throw new Error(fileName + ' contains no beatmap charts (.biasbeat/.osu/.qua).');
    }
    // Pick the song: manifest first, then a name the charts reference,
    // then the first audio entry.
    let audio = null;
    if (manifest && manifest.audio) {
      audio = audios.find(a => a.name === fileImport.baseName(manifest.audio)) || null;
    }
    if (!audio && audios.length) {
      const referenced = charts.map(c => c.text).join('\n').toLowerCase();
      audio = audios.find(a => referenced.includes(a.name.toLowerCase())) || audios[0];
    }
    let background = null;
    if (manifest && manifest.background) {
      background = images.find(i => i.name === fileImport.baseName(manifest.background)) || null;
    }
    if (!background && images.length) background = images[0];
    return { charts, audio, background, manifest };
  }

  function safeEntryName(name, fallback) {
    const base = fileImport.baseName(String(name || fallback || 'file'))
      .replace(/[^\w.\- ]+/g, '_').trim();
    return base || fallback || 'file';
  }

  /* Build a .biasbeatset zip.
   * charts: [{fileName, text}], audio: {fileName, bytes}|null,
   * background: {fileName, bytes}|null. Returns Uint8Array. */
  function buildBiasBeatSet({ charts, audio, background, title, artist }) {
    if (!charts || !charts.length) throw new Error('A package needs at least one chart.');
    const files = {};
    const chartNames = [];
    for (const chart of charts) {
      let name = safeEntryName(chart.fileName, 'chart.biasbeat');
      if (!name.toLowerCase().endsWith('.biasbeat')) name += '.biasbeat';
      let unique = name, i = 2;
      while (files[unique]) unique = name.replace(/\.biasbeat$/i, ' (' + (i++) + ').biasbeat');
      files[unique] = fflate.strToU8(chart.text);
      chartNames.push(unique);
    }
    let audioName = null;
    if (audio && audio.bytes) {
      audioName = safeEntryName(audio.fileName, 'song.mp3');
      files[audioName] = audio.bytes instanceof Uint8Array ? audio.bytes : new Uint8Array(audio.bytes);
    }
    let backgroundName = null;
    if (background && background.bytes) {
      backgroundName = safeEntryName(background.fileName, 'background.png');
      files[backgroundName] = background.bytes instanceof Uint8Array
        ? background.bytes : new Uint8Array(background.bytes);
    }
    const manifest = {
      format: 'biasbeat-set', version: 1, exportedBy: 'Bias Beat',
      title: title || '', artist: artist || '',
      charts: chartNames, audio: audioName, background: backgroundName
    };
    files['manifest.json'] = fflate.strToU8(JSON.stringify(manifest, null, 2));
    return fflate.zipSync(files, { level: 6 });
  }

  return {
    PACKAGE_EXTS, MAX_PACKAGE_BYTES, MAX_ENTRIES, MAX_TOTAL_UNCOMPRESSED,
    isPackageName, entryKind, isTraversal, parsePackage, buildBiasBeatSet
  };
});
