/* Editor note operations with undo/redo. Pure logic, unit tested. */
(function (root, factory) {
  const logic = (typeof module !== 'undefined' && module.exports)
    ? require('./logic.js') : root.BF.logic;
  const api = factory(logic);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.editorModel = api;
})(typeof window !== 'undefined' ? window : globalThis, function (logic) {
  'use strict';

  function overlaps(notes, candidate, ignoreIndex) {
    const cEnd = candidate.endTime != null ? candidate.endTime : candidate.time;
    for (let i = 0; i < notes.length; i++) {
      if (i === ignoreIndex) continue;
      const n = notes[i];
      if (n.lane !== candidate.lane) continue;
      const nEnd = n.endTime != null ? n.endTime : n.time;
      // Tap-on-tap at same time, or any overlap involving a hold body.
      if (candidate.time === n.time) return true;
      if (candidate.time < nEnd && n.time < cEnd) return true;
      if (candidate.endTime != null && n.time > candidate.time && n.time < cEnd) return true;
      if (n.endTime != null && candidate.time > n.time && candidate.time < nEnd) return true;
    }
    return false;
  }

  /* ----- pattern operations (pure; editor applies via replaceAll
   * or addNotes so each is one undo step) ----- */
  function cloneNote(n) {
    const out = { time: Math.round(n.time), lane: n.lane };
    if (n.endTime != null && n.endTime > n.time) out.endTime = Math.round(n.endTime);
    return out;
  }
  /* Mirror lanes left<->right (osu!/Quaver "flip horizontally"). */
  function mirrorNotes(notes, keys) {
    return notes.map(n => Object.assign(cloneNote(n), { lane: keys - 1 - n.lane }));
  }
  /* Flip a pattern in time inside [startMs, endMs] (holds flip too). */
  function flipNotesTime(notes, startMs, endMs) {
    return notes.map(n => {
      const out = cloneNote(n);
      const end = n.endTime != null ? n.endTime : n.time;
      out.time = Math.round(startMs + (endMs - end));
      if (n.endTime != null) out.endTime = Math.round(startMs + (endMs - n.time));
      else delete out.endTime;
      return out;
    });
  }
  /* Snap every note head (and hold tail) to the tempo grid. */
  function quantizeNotes(notes, timingPoints, divisor, snapOpts) {
    return notes.map(n => {
      const out = cloneNote(n);
      out.time = Math.max(0, logic.snapTimeToGrid(n.time, timingPoints, divisor, snapOpts));
      if (n.endTime != null) {
        out.endTime = Math.max(out.time + 1,
          logic.snapTimeToGrid(n.endTime, timingPoints, divisor, snapOpts));
      }
      return out;
    });
  }
  /* Copy of the notes in [fromStartMs, fromEndMs) shifted so the
   * range starts at toStartMs — "duplicate this chorus pattern to
   * the later chorus". Returns only the new notes. */
  function duplicatePattern(notes, fromStartMs, fromEndMs, toStartMs) {
    const shift = Math.round(toStartMs - fromStartMs);
    return notes
      .filter(n => n.time >= fromStartMs && n.time < fromEndMs)
      .map(n => {
        const out = cloneNote(n);
        out.time += shift;
        if (out.endTime != null) out.endTime += shift;
        return out;
      })
      .filter(n => n.time >= 0);
  }
  /* Notes whose head sits in [startMs, endMs] (range select). */
  function notesInRange(notes, startMs, endMs) {
    const lo = Math.min(startMs, endMs), hi = Math.max(startMs, endMs);
    return notes.filter(n => n.time >= lo && n.time <= hi);
  }

  function createEditorState(initialNotes, initialTiming) {
    let notes = logic.sortNotes((initialNotes || []).map(n => Object.assign({}, n)));
    // Timing (tempo map: timingPoints, with bpm/offsetMs mirroring
    // the first point) rides along in undo snapshots so BPM-change
    // edits undo/redo together with note edits.
    function normalizeTiming(t) {
      const points = logic.sanitizeTimingPoints(
        t && t.timingPoints, t && t.bpm, t && t.offsetMs);
      return { bpm: points[0].bpm, offsetMs: points[0].timeMs, timingPoints: points,
        svPoints: logic.sanitizeSvPoints(t && t.svPoints) };
    }
    function copyTiming(t) {
      return {
        bpm: t.bpm, offsetMs: t.offsetMs,
        timingPoints: t.timingPoints.map(p => Object.assign({}, p)),
        svPoints: (t.svPoints || []).map(p => Object.assign({}, p))
      };
    }
    let timing = normalizeTiming(initialTiming);
    const undoStack = [];
    const redoStack = [];
    function snapshot() {
      return { notes: notes.map(n => Object.assign({}, n)), timing: copyTiming(timing) };
    }
    function restore(snap) {
      // Tolerate legacy plain-array snapshots.
      if (Array.isArray(snap)) { notes = snap; return; }
      notes = snap.notes;
      if (snap.timing) timing = normalizeTiming(snap.timing);
    }
    function pushUndo(snap) {
      undoStack.push(snap || snapshot());
      if (undoStack.length > 200) undoStack.shift();
      redoStack.length = 0;
    }
    function commit(next) {
      pushUndo();
      notes = logic.sortNotes(next);
    }
    return {
      get notes() { return notes; },
      get bpm() { return timing.bpm; },
      get offsetMs() { return timing.offsetMs; },
      get timingPoints() { return timing.timingPoints.map(p => Object.assign({}, p)); },
      get svPoints() { return timing.svPoints.map(p => Object.assign({}, p)); },
      /* Record current state as an undo point without changing it
       * (e.g. at the start of an offset drag, or before applying a
       * typed BPM/offset whose previous values are passed in). */
      pushHistory(prevTiming) {
        const snap = snapshot();
        if (prevTiming) snap.timing = normalizeTiming(Object.assign(
          {}, timing, prevTiming));
        pushUndo(snap);
      },
      /* Live timing change with no history entry (dragging); pair with
       * pushHistory() at drag start so one undo restores the start. */
      setTimingLive(next) {
        if (!next) return;
        if (Array.isArray(next.timingPoints) || Array.isArray(next.svPoints)) {
          timing = normalizeTiming(Object.assign({}, timing, next));
          return;
        }
        // bpm/offsetMs edit the first point, later points stay.
        const points = timing.timingPoints.map(p => Object.assign({}, p));
        if (Number(next.bpm) > 0) points[0].bpm = Number(next.bpm);
        if (Number.isFinite(Number(next.offsetMs))) {
          points[0].timeMs = Math.round(Number(next.offsetMs));
        }
        timing = normalizeTiming({ timingPoints: points });
      },
      /* Timing change as a single undoable step. Returns false if
       * nothing actually changed. */
      setTiming(next) {
        const before = copyTiming(timing);
        this.setTimingLive(next);
        if (JSON.stringify(timing) === JSON.stringify(before)) return false;
        pushUndo({ notes: notes.map(n => Object.assign({}, n)), timing: before });
        return true;
      },
      get canUndo() { return undoStack.length > 0; },
      get canRedo() { return redoStack.length > 0; },
      addNote(note) {
        const n = { time: Math.round(note.time), lane: note.lane };
        if (note.endTime != null && note.endTime > note.time) n.endTime = Math.round(note.endTime);
        if (overlaps(notes, n, -1)) return false;
        commit(notes.concat([n]));
        return true;
      },
      removeNoteAt(index) {
        if (index < 0 || index >= notes.length) return false;
        commit(notes.filter((_, i) => i !== index));
        return true;
      },
      moveNote(index, newTime, newLane) {
        if (index < 0 || index >= notes.length) return false;
        const old = notes[index];
        const moved = { time: Math.round(newTime), lane: newLane };
        if (old.endTime != null) moved.endTime = Math.round(newTime + (old.endTime - old.time));
        if (overlaps(notes, moved, index)) return false;
        const next = notes.slice();
        next[index] = moved;
        commit(next);
        return true;
      },
      replaceAll(nextNotes) { commit(nextNotes.map(n => Object.assign({}, n))); },
      /* Bulk add (paste / duplicate pattern): notes that would
       * overlap an existing note are skipped, the rest land as one
       * undo step. Returns how many were added. */
      addNotes(newNotes) {
        const accepted = [];
        const pool = notes.slice();
        for (const raw of newNotes || []) {
          const n = cloneNote(raw);
          if (n.time < 0 || overlaps(pool, n, -1)) continue;
          accepted.push(n);
          pool.push(n);
        }
        if (!accepted.length) return 0;
        commit(notes.concat(accepted));
        return accepted.length;
      },
      /* Bulk remove by note identity keys ({time, lane}). */
      removeNotes(keysToRemove) {
        const drop = new Set((keysToRemove || []).map(k => k.time + ':' + k.lane));
        const next = notes.filter(n => !drop.has(n.time + ':' + n.lane));
        if (next.length === notes.length) return 0;
        const removed = notes.length - next.length;
        commit(next);
        return removed;
      },
      clear() { commit([]); },
      undo() {
        if (!undoStack.length) return false;
        redoStack.push(snapshot());
        restore(undoStack.pop());
        return true;
      },
      redo() {
        if (!redoStack.length) return false;
        undoStack.push(snapshot());
        restore(redoStack.pop());
        return true;
      },
      findNote(timeMs, lane, toleranceMs) {
        let best = -1, bestDist = Infinity;
        notes.forEach((n, i) => {
          if (n.lane !== lane) return;
          const inHold = n.endTime != null && timeMs >= n.time && timeMs <= n.endTime;
          const dist = inHold ? 0 : Math.abs(n.time - timeMs);
          if (dist <= toleranceMs && dist < bestDist) { best = i; bestDist = dist; }
        });
        return best;
      }
    };
  }

  return {
    createEditorState, overlaps, cloneNote,
    mirrorNotes, flipNotesTime, quantizeNotes, duplicatePattern, notesInRange
  };
});
