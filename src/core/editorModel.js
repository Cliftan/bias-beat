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

  function createEditorState(initialNotes) {
    let notes = logic.sortNotes((initialNotes || []).map(n => Object.assign({}, n)));
    const undoStack = [];
    const redoStack = [];
    function snapshot() { return notes.map(n => Object.assign({}, n)); }
    function commit(next) {
      undoStack.push(snapshot());
      if (undoStack.length > 200) undoStack.shift();
      redoStack.length = 0;
      notes = logic.sortNotes(next);
    }
    return {
      get notes() { return notes; },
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
        notes = undoStack.pop();
        return true;
      },
      redo() {
        if (!redoStack.length) return false;
        undoStack.push(snapshot());
        notes = redoStack.pop();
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
