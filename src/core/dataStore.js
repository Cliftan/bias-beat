/* Durable JSON data store (settings/scores/custom maps) for the
 * Electron main process. v1.4.3 persistence hardening:
 * - saves are serialized through a queue (no concurrent writers
 *   racing on the same temp file, older payloads never land after
 *   newer ones);
 * - each save writes a unique temp file, fsyncs it, atomically
 *   renames over data.json, then refreshes data.json.bak (last
 *   known-good copy);
 * - load falls back to the .bak if data.json is missing/corrupt,
 *   quarantines the corrupt file instead of silently discarding it,
 *   and restores the backup as the main file.
 * Plain Node (fs/path only) so it is unit-testable without Electron. */
'use strict';
const fs = require('fs');
const path = require('path');

function createDataStore(file) {
  const dir = path.dirname(file);
  const backupFile = file + '.bak';
  let queue = Promise.resolve();
  let counter = 0;

  async function readJson(target) {
    const text = await fs.promises.readFile(target, 'utf8');
    return JSON.parse(text);
  }

  async function load() {
    try {
      return await readJson(file);
    } catch (mainErr) {
      // Missing file is normal on first run; anything else (corrupt
      // JSON, truncated write) gets quarantined, never overwritten
      // silently by the next save.
      if (mainErr && mainErr.code !== 'ENOENT') {
        const quarantine = file + '.corrupt-' +
          new Date().toISOString().replace(/[:.]/g, '-');
        try { await fs.promises.rename(file, quarantine); } catch { /* keep going */ }
      }
      try {
        const backup = await readJson(backupFile);
        // Restore the last known-good copy as the main file.
        try { await fs.promises.copyFile(backupFile, file); } catch { /* best effort */ }
        return backup;
      } catch {
        return null;
      }
    }
  }

  async function writeOnce(text) {
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = file + '.tmp-' + process.pid + '-' + (++counter);
    const handle = await fs.promises.open(tmp, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmp, file);
    // Best-effort directory fsync so the rename itself is durable.
    try {
      const dirHandle = await fs.promises.open(dir, 'r');
      try { await dirHandle.sync(); } finally { await dirHandle.close(); }
    } catch { /* not supported everywhere (Windows) */ }
    // Refresh last-known-good backup. A crash mid-copy can corrupt
    // the .bak, but data.json (already renamed) stays authoritative.
    try { await fs.promises.copyFile(file, backupFile); } catch { /* best effort */ }
    return true;
  }

  /* Queue a save. The payload is stringified immediately so later
   * mutation of the caller's object cannot leak into this write. */
  function save(data) {
    const text = JSON.stringify(data);
    const run = queue.then(() => writeOnce(text));
    // Keep the chain alive after a failure; caller still sees it.
    queue = run.catch(() => {});
    return run;
  }

  function flush() { return queue; }

  return { load, save, flush, file, backupFile };
}

module.exports = { createDataStore };
