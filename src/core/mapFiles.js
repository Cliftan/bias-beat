/* Maps folder store: one readable .biasbeat file per custom map in
 * userData/maps/ (e.g. %APPDATA%\Bias Beat\maps on Windows), so maps
 * can be seen, copied and deleted in File Explorer. The folder is
 * the source of truth for custom maps; data.json keeps settings,
 * scores and favourites only.
 *
 * - scan(): files present = maps. Corrupt files are skipped and
 *   reported, never deleted. Duplicate ids: first file wins, the
 *   rest are reported (and left alone).
 * - migrate(maps): first-run move out of data.json customMaps.
 *   Existing files for an id win (interrupted migration resumes).
 * - sync(maps): called on every save with the renderer's map list.
 *   New/edited maps are written, in-game-deleted maps' files are
 *   removed. Files the app has never seen (dropped in externally
 *   while running) are preserved for the next rescan, and a file
 *   deleted/edited externally is not resurrected/overwritten by a
 *   stale save that did not change that map.
 * Plain Node (fs/path + parsers) so it is unit-testable. */
'use strict';
const fs = require('fs');
const path = require('path');
const parsers = require('./parsers.js');

const EXT = '.biasbeat';
const MAX_STEM = 120;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/* "Artist - Title [Difficulty]" made safe for Windows/macOS/Linux
 * file names: illegal characters dropped, no trailing dots/spaces,
 * reserved device names avoided, length capped. */
function mapFileStem(map) {
  const clean = (v, fallback) => {
    const s = String(v == null ? '' : v)
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    return s || fallback;
  };
  let stem = clean(map && map.artist, 'Unknown Artist') + ' - ' +
    clean(map && map.title, 'Untitled Stage') + ' [' +
    clean(map && map.difficultyName, 'Comeback') + ']';
  if (stem.length > MAX_STEM) stem = stem.slice(0, MAX_STEM).replace(/[. ]+$/, '');
  if (WINDOWS_RESERVED.test(stem)) stem += ' (map)';
  return stem || 'Untitled Stage';
}

function createMapFileStore(dir) {
  // id -> { fileName, text } as last seen/written by this process.
  // Lets sync() tell "deleted in game" apart from "added/deleted/
  // edited in Explorer behind our back".
  let known = new Map();
  let queue = Promise.resolve();

  function enqueue(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  async function listMapFiles() {
    await fs.promises.mkdir(dir, { recursive: true });
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    return entries
      .filter(e => e.isFile() && e.name.toLowerCase().endsWith(EXT))
      .map(e => e.name)
      .sort((a, b) => a.localeCompare(b));
  }

  /* Read the folder. Returns { maps, errors, files } where files is
   * id -> {fileName, text}. Does not mutate anything on disk. */
  async function scanRaw() {
    const maps = [];
    const errors = [];
    const files = new Map();
    for (const fileName of await listMapFiles()) {
      let text;
      try {
        text = await fs.promises.readFile(path.join(dir, fileName), 'utf8');
      } catch (e) {
        errors.push({ fileName, message: 'Could not read: ' + e.message });
        continue;
      }
      try {
        const map = parsers.parseStoredNative(text);
        if (files.has(map.id)) {
          errors.push({ fileName, message: 'Duplicate of ' +
            files.get(map.id).fileName + ' (same map id) — skipped.' });
          continue;
        }
        files.set(map.id, { fileName, text });
        maps.push(map);
      } catch (e) {
        errors.push({ fileName, message: e.message });
      }
    }
    return { maps, errors, files };
  }

  async function scan() {
    return enqueue(async () => {
      const { maps, errors, files } = await scanRaw();
      known = files;
      return { maps, errors };
    });
  }

  async function writeMapFile(fileName, text) {
    await fs.promises.mkdir(dir, { recursive: true });
    const target = path.join(dir, fileName);
    const tmp = target + '.tmp-' + process.pid;
    const handle = await fs.promises.open(tmp, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmp, target);
  }

  /* Pick a free file name for `map`, avoiding names taken by other
   * ids (collision -> " (2)", " (3)", ...). `taken` is a Set of
   * lower-cased names already claimed in this pass. */
  function claimFileName(map, taken) {
    const stem = mapFileStem(map);
    let name = stem + EXT;
    let i = 2;
    while (taken.has(name.toLowerCase())) {
      name = stem + ' (' + (i++) + ')' + EXT;
    }
    taken.add(name.toLowerCase());
    return name;
  }

  /* Move legacy data.json maps into the folder. Existing file for
   * an id wins (a half-finished migration, or a map the user has
   * since edited in Explorer, is never overwritten). Returns the
   * scanned result after migration. */
  async function migrate(legacyMaps) {
    return enqueue(async () => {
      const before = await scanRaw();
      const taken = new Set(
        [...before.files.values()].map(f => f.fileName.toLowerCase()));
      // Also respect names of corrupt/duplicate files on disk.
      for (const name of await listMapFiles()) taken.add(name.toLowerCase());
      const migratedIds = new Set();
      for (const raw of Array.isArray(legacyMaps) ? legacyMaps : []) {
        if (!raw || typeof raw !== 'object') continue;
        let map;
        try { map = parsers.cleanMap(raw); } catch { continue; }
        // Duplicate ids in legacy data: first wins, don't write a
        // second file that scan would report as a duplicate error.
        if (before.files.has(map.id) || migratedIds.has(map.id)) continue;
        migratedIds.add(map.id);
        const fileName = claimFileName(map, taken);
        await writeMapFile(fileName, parsers.serializeStoredNative(map));
      }
      const after = await scanRaw();
      known = after.files;
      return { maps: after.maps, errors: after.errors };
    });
  }

  /* Reconcile the folder with the renderer's current map list.
   * Returns { maps, errors, externallyChanged } — maps is what the
   * folder holds afterwards for the ids the renderer knew about
   * (external additions are left for rescan, not injected here). */
  async function sync(incomingMaps) {
    return enqueue(async () => {
      const incoming = [];
      const seenIds = new Set();
      const malformedIds = new Set();
      for (const raw of Array.isArray(incomingMaps) ? incomingMaps : []) {
        if (!raw || typeof raw !== 'object') continue;
        let map;
        try { map = parsers.cleanMap(raw); } catch {
          // One malformed map must not throw the whole save (that
          // would also block settings/scores persisting). Preserve
          // its existing file untouched below.
          if (raw.id) malformedIds.add(String(raw.id));
          continue;
        }
        if (seenIds.has(map.id)) continue;
        seenIds.add(map.id);
        incoming.push(map);
      }
      const current = await scanRaw();
      const errors = current.errors.slice();
      const corruptNames = new Set(errors.map(e => e.fileName));
      let externallyChanged = false;

      // Names claimed by files we must not touch: corrupt files and
      // valid files added externally that the renderer doesn't know.
      const taken = new Set();
      for (const name of await listMapFiles()) {
        const owner = [...current.files.entries()]
          .find(([, f]) => f.fileName === name);
        if (!owner || !seenIds.has(owner[0])) taken.add(name.toLowerCase());
      }

      const nextKnown = new Map();
      const writes = [];
      // Malformed incoming maps: keep their on-disk file as-is.
      for (const id of malformedIds) {
        const onDisk = current.files.get(id);
        if (onDisk) {
          taken.add(onDisk.fileName.toLowerCase());
          nextKnown.set(id, onDisk);
        }
      }
      // Unknown external files stay out of `known` until a scan, so
      // a later sync still won't delete them before the renderer
      // has seen them.
      for (const map of incoming) {
        const text = parsers.serializeStoredNative(map);
        const onDisk = current.files.get(map.id);
        const wasKnown = known.get(map.id);
        if (!onDisk && wasKnown && wasKnown.text === text &&
            !corruptNames.has(wasKnown.fileName)) {
          // File deleted in Explorer and the renderer didn't change
          // the map: respect the deletion, don't resurrect it. (If
          // the file still exists but is corrupt, fall through and
          // heal it from the renderer's good copy instead.)
          externallyChanged = true;
          continue;
        }
        if (onDisk && wasKnown && onDisk.text !== wasKnown.text &&
            text === wasKnown.text) {
          // Edited in Explorer, renderer copy unchanged: keep the
          // external edit; rescan will surface it.
          externallyChanged = true;
          taken.add(onDisk.fileName.toLowerCase());
          nextKnown.set(map.id, onDisk);
          continue;
        }
        if (wasKnown && corruptNames.has(wasKnown.fileName)) {
          taken.delete(wasKnown.fileName.toLowerCase());
        }
        // Unchanged map already on disk: keep its current file
        // name, so renaming a file in Explorer sticks until the
        // map itself is edited in game (then canonical naming
        // applies again).
        const fileName = onDisk && onDisk.text === text &&
          !taken.has(onDisk.fileName.toLowerCase())
          ? (taken.add(onDisk.fileName.toLowerCase()), onDisk.fileName)
          : claimFileName(map, taken);
        if (!onDisk || onDisk.fileName !== fileName || onDisk.text !== text) {
          writes.push({ fileName, text });
        }
        nextKnown.set(map.id, { fileName, text });
      }

      // Remove files vacated by renames and in-game deletions
      // BEFORE writing, and never a name a surviving map is about
      // to claim (two maps sharing a stem: deleting the first must
      // not unlink the second's new home).
      const finalNames = new Set(
        [...nextKnown.values()].map(f => f.fileName.toLowerCase()));
      const vacated = new Set();
      for (const [id, onDisk] of current.files) {
        const next = nextKnown.get(id);
        if (!next && known.has(id)) vacated.add(onDisk.fileName);
        else if (next && next.fileName !== onDisk.fileName) {
          vacated.add(onDisk.fileName);
        }
      }
      for (const fileName of vacated) {
        if (finalNames.has(fileName.toLowerCase())) continue;
        try { await fs.promises.unlink(path.join(dir, fileName)); }
        catch { /* already gone */ }
      }
      for (const write of writes) {
        await writeMapFile(write.fileName, write.text);
      }

      known = nextKnown;
      return { errors, externallyChanged };
    });
  }

  return { scan, migrate, sync, dir, mapFileStem };
}

module.exports = { createMapFileStore, mapFileStem };
