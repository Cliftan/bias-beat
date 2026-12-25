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

  function createEditorState(initialNotes, initialTiming) {
    let notes = logic.sortNotes((initialNotes || []).map(n => Object.assign({}, n)));
    // Timing (BPM + first-beat offset) rides along in undo snapshots so
    // offset adjustments undo/redo together with note edits.
    let timing = {
      bpm: initialTiming && Number(initialTiming.bpm) > 0 ? Number(initialTiming.bpm) : 120,
      offsetMs: initialTiming ? Math.round(Number(initialTiming.offsetMs) || 0) : 0
    };
    const undoStack = [];
    const redoStack = [];
    function snapshot() {
      return { notes: notes.map(n => Object.assign({}, n)), timing: Object.assign({}, timing) };
    }
    function restore(snap) {
      // Tolerate legacy plain-array snapshots.
      if (Array.isArray(snap)) { notes = snap; return; }
      notes = snap.notes;
      if (snap.timing) timing = Object.assign({}, snap.timing);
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
      /* Record current state as an undo point without changing it
       * (e.g. at the start of an offset drag, or before applying a
       * typed BPM/offset whose previous values are passed in). */
      pushHistory(prevTiming) {
        const snap = snapshot();
        if (prevTiming) snap.timing = {
          bpm: Number(prevTiming.bpm) > 0 ? Number(prevTiming.bpm) : timing.bpm,
          offsetMs: Math.round(Number(prevTiming.offsetMs) || 0)
        };
        pushUndo(snap);
      },
      /* Live timing change with no history entry (dragging); pair with
       * pushHistory() at drag start so one undo restores the start. */
      setTimingLive(next) {
        if (next && Number(next.bpm) > 0) timing.bpm = Number(next.bpm);
        if (next && Number.isFinite(Number(next.offsetMs))) {
          timing.offsetMs = Math.round(Number(next.offsetMs));
        }
      },
      /* Timing change as a single undoable step. Returns false if
       * nothing actually changed. */
      setTiming(next) {
        const bpm = next && Number(next.bpm) > 0 ? Number(next.bpm) : timing.bpm;
        const offsetMs = next && Number.isFinite(Number(next.offsetMs))
          ? Math.round(Number(next.offsetMs)) : timing.offsetMs;
        if (bpm === timing.bpm && offsetMs === timing.offsetMs) return false;
        pushUndo();
        timing = { bpm, offsetMs };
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

  return { createEditorState, overlaps };
});
