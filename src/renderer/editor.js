/* osu!-style beatmap editor: timeline grid with beat snap, tap/hold
 * placement, move/erase, undo/redo, preview with playhead + metronome,
 * section markers, fanchant/lyric lines, waveform, autosave draft,
 * test-play, auto-chart. */
(function () {
  'use strict';
  const logic = window.BF.logic;
  const config = window.BF.config;
  const skinCore = window.BF.skin;
  const skinRender = window.BF.skinRender;

  const E = {
    map: null, state: null, tool: 'place',
    viewTimeMs: 0, pxPerMs: 0.22, playing: false,
    audioBuffer: null, peaks: null, raf: 0,
    drag: null, selectedIndex: -1, autosaveTimer: null,
    taps: [], formTimingBefore: null,
    selection: new Set(), // "time:lane" keys of selected notes
    clipboard: [], // notes relative to clipboard anchor (min time = 0)
    loop: { enabled: false, startMs: 0, endMs: 0 },
    bookmarks: []
  };
  const noteKey = n => n.time + ':' + n.lane;

  const $ = id => document.getElementById(id);
  function canvas() { return $('editor-canvas'); }

  function geometry() {
    const cv = canvas();
    const W = cv.clientWidth, H = cv.clientHeight;
    const keys = E.map.keys;
    /* Portrait/Shorts editor: thumb-wide lanes like gameplay, field
     * shifted left so the waveform strip stays on-frame and clear
     * of the platform action rail. */
    /* Canvas itself is near-square in portrait; key off the layout. */
    const shortsOn = logic.shortsFeatureEnabled(config.ADMIN_BUILD,
      window.BF.state.settings.adminTestChannel);
    const portrait = shortsOn &&
      (document.body.classList.contains('portrait-layout') ||
      logic.isPortraitViewport(window.innerWidth, window.innerHeight));
    const laneW = portrait
      ? Math.min(keys === 7 ? 118 : 176, (W * 0.78) / keys)
      : Math.min(keys === 7 ? 82 : 110, (W * 0.62) / keys);
    const fieldW = laneW * keys;
    const fieldX = portrait
      ? Math.max(64, (W - fieldW - 110) / 2)
      : (W - fieldW) / 2 - 40; // leave room for waveform strip
    const playheadY = portrait ? H * 0.82 : H * 0.78;
    return { W, H, keys, laneW, fieldW, fieldX, playheadY };
  }
  function timeToY(t) {
    const g = geometry();
    return g.playheadY - (t - E.viewTimeMs) * E.pxPerMs;
  }
  function yToTime(y) {
    const g = geometry();
    return E.viewTimeMs + (g.playheadY - y) / E.pxPerMs;
  }
  function xToLane(x) {
    const g = geometry();
    const lane = Math.floor((x - g.fieldX) / g.laneW);
    return lane >= 0 && lane < g.keys ? lane : -1;
  }
  function points() { return E.state ? E.state.timingPoints : logic.timingPointsFor(E.map); }
  function svPoints() { return E.state ? E.state.svPoints : logic.svPointsFor(E.map); }
  /* SV + swing/triplet snap UI is admin 2.0 only: admin build AND
   * admin test channel on. Public builds never show it; chart data
   * still parses/plays everywhere. */
  function adminEditorFeatures() {
    return config.ADMIN_BUILD === true &&
      !!(window.BF.state && window.BF.state.settings &&
        window.BF.state.settings.adminTestChannel);
  }
  function snapOpts() {
    if (!adminEditorFeatures()) return { mode: 'straight', swing: 0.66 };
    const st = window.BF.state.settings;
    return logic.normalizeSnapOpts({
      mode: st.editorSnapMode, swing: st.editorSwing });
  }
  function applySnapUi() {
    const on = adminEditorFeatures();
    const wrap = $('ed-snap-mode-wrap');
    if (wrap) wrap.hidden = !on;
    const panel = $('ed-sv-panel');
    if (panel) panel.hidden = !on;
    if (!on) return;
    const st = window.BF.state.settings;
    $('ed-snap-mode').value = st.editorSnapMode || 'straight';
    $('ed-swing').value = String(Math.round((st.editorSwing || 0.66) * 100));
    $('ed-swing-val').textContent = $('ed-swing').value + '%';
    $('ed-swing-wrap').hidden = st.editorSnapMode !== 'swing';
  }
  function sectionIndexAt(t) { return logic.timingPointIndexAt(points(), t); }
  function playheadMs() {
    return Math.round(E.playing ? window.BF.audio.audiblePositionMs() : E.viewTimeMs);
  }
  function snap(t) {
    return Math.max(0, logic.snapTimeToGrid(
      t, points(), Number($('ed-snap').value), snapOpts()));
  }

  async function open(map) {
    // v1.7.3: editor DOM bindings load lazily (launch freeze fix).
    if (window.BF.ensureEditorInit) window.BF.ensureEditorInit();
    stopPreview();
    E.map = map;
    E.state = window.BF.editorModel.createEditorState(map.notes,
      { bpm: map.bpm, offsetMs: map.offsetMs, timingPoints: map.timingPoints,
        svPoints: map.svPoints });
    E.viewTimeMs = 0;
    E.selectedIndex = -1;
    E.selection = new Set();
    E.loop = { enabled: false, startMs: 0, endMs: 0 };
    E.bookmarks = [];
    E.taps = [];
    fillForm();
    applySnapUi();
    syncTimingToMap();
    updateTapInfo();
    updateSelectionInfo();
    window.BF.showScreen('editor');
    await loadAudio();
    draw();
    updateStats();
    renderMarkers();
  }

  function fillForm() {
    $('ed-heading').textContent = 'Map studio · ' + E.map.title;
    $('ed-title').value = E.map.title;
    $('ed-artist').value = E.map.artist;
    $('ed-creator').value = E.map.creator;
    $('ed-diffname').value = E.map.difficultyName;
    $('ed-genre').value = E.map.genre || config.GENRE_DEFAULT;
    $('ed-keys').value = String(E.map.keys);
    $('ed-tags').value = (E.map.tags || []).join(', ');
    $('ed-accent').value = E.map.accentTheme || 'seoul-neon';
    const trackSel = $('ed-builtin-track');
    trackSel.value = E.map.audio && E.map.audio.type === 'builtin' ? E.map.audio.trackId : '';
    updateAudioInfo();
  }

  function updateAudioInfo() {
    const a = E.map.audio || {};
    $('ed-audio-info').textContent = a.type === 'file'
      ? '🎵 ' + (a.fileName || 'attached song') + (E.map.durationMs ? ' · ' + logic.formatTime(E.map.durationMs) : '')
      : 'Tutorial track (original lesson music). Attach your own song file to map a real K-pop track.';
  }

  function readForm() {
    E.map.title = $('ed-title').value.trim() || 'Untitled Stage';
    E.map.artist = $('ed-artist').value.trim() || 'Unknown Artist';
    E.map.creator = $('ed-creator').value.trim() || 'Clifton';
    E.map.difficultyName = $('ed-diffname').value.trim() || 'Comeback';
    E.map.genre = $('ed-genre').value.trim() || config.GENRE_DEFAULT;
    E.map.tags = $('ed-tags').value.split(',').map(s => s.trim()).filter(Boolean);
    E.map.accentTheme = $('ed-accent').value;
    E.map.notes = E.state.notes;
    $('ed-heading').textContent = 'Map studio · ' + E.map.title;
    // BPM/offset fields edit the tempo section at the playhead.
    if (E.state) {
      const pts = points();
      const idx = sectionIndexAt(E.viewTimeMs);
      const bpmInput = Number($('ed-bpm').value);
      const offsetInput = Number($('ed-offset').value);
      if (bpmInput > 0) pts[idx].bpm = logic.clamp(bpmInput, 30, 300);
      if (Number.isFinite(offsetInput) && $('ed-offset').value !== '') {
        let t = Math.round(offsetInput);
        if (idx > 0) t = Math.max(pts[idx - 1].timeMs + 1, t);
        if (idx + 1 < pts.length) t = Math.min(pts[idx + 1].timeMs - 1, t);
        pts[idx].timeMs = t;
      }
      E.state.setTimingLive({ timingPoints: pts });
      syncTimingToMap(false);
    }
  }

  /* ---------- timing points / first beat (per tempo section) ---------- */
  function syncTimingToMap(writeForm) {
    if (!E.state || !E.map) return;
    const pts = points();
    E.map.timingPoints = pts;
    E.map.bpm = pts[0].bpm;
    E.map.offsetMs = pts[0].timeMs;
    const sv = svPoints();
    if (sv.length) E.map.svPoints = sv; else delete E.map.svPoints;
    if (writeForm !== false) {
      const idx = sectionIndexAt(E.viewTimeMs);
      $('ed-bpm').value = pts[idx].bpm;
      $('ed-offset').value = pts[idx].timeMs;
      const nb = $('ed-timing-bpm');
      if (nb && document.activeElement !== nb) nb.value = pts[idx].bpm;
    }
    updateFirstBeatInfo();
    renderTimingList();
    renderSvList();
  }
  function renderSvList() {
    const ul = $('ed-sv-list');
    if (!ul || !E.state) return;
    if (ul.contains(document.activeElement)) return;
    const pts = svPoints();
    ul.innerHTML = '';
    if (!pts.length) {
      ul.innerHTML = '<li class="hint">No SV points — notes fall at 1.00× the whole song.</li>';
    }
    const track = logic.buildSvTrack(pts);
    const activeMult = logic.svMultiplierAt(track, E.viewTimeMs);
    pts.forEach((p, idx) => {
      const li = document.createElement('li');
      if (p.multiplier === activeMult &&
          p.timeMs <= E.viewTimeMs &&
          (idx + 1 >= pts.length || pts[idx + 1].timeMs > E.viewTimeMs)) {
        li.className = 'active-section';
      }
      const time = document.createElement('span');
      time.className = 'tp-time';
      time.textContent = '🟢 ' + logic.formatTime(p.timeMs);
      time.title = 'Seek to this SV point';
      time.onclick = () => seek(p.timeMs);
      const timeInput = document.createElement('input');
      timeInput.type = 'number'; timeInput.step = '1'; timeInput.value = p.timeMs;
      timeInput.title = 'SV point time (ms)';
      timeInput.onchange = () => editSvPoint(idx, { timeMs: Number(timeInput.value) });
      const multInput = document.createElement('input');
      multInput.type = 'number'; multInput.min = '0.25'; multInput.max = '4';
      multInput.step = '0.05'; multInput.value = p.multiplier;
      multInput.title = 'Scroll-speed multiplier from here (0.25–4)';
      multInput.onchange = () => editSvPoint(idx, { multiplier: Number(multInput.value) });
      const unit = document.createElement('span');
      unit.className = 'tp-unit'; unit.textContent = 'ms/×';
      const del = document.createElement('button');
      del.className = 'del'; del.textContent = '✕';
      del.title = 'Delete SV point';
      del.onclick = () => removeSvPoint(idx);
      li.append(time, timeInput, multInput, unit, del);
      ul.appendChild(li);
    });
    const info = $('ed-sv-info');
    if (info) {
      info.textContent = pts.length
        ? pts.length + ' SV point' + (pts.length === 1 ? '' : 's') + ': ' +
          pts.map(p => p.multiplier + '× @ ' + logic.formatTime(p.timeMs)).join(' → ') +
          '. Visual only — timing/judgement unchanged. Ctrl+Z undoes.'
        : 'Green lines: notes fall faster/slower from an SV point — visual only, timing and judgement never change. 1.00× is normal.';
    }
  }
  function addSvPoint(multOverride) {
    if (!adminEditorFeatures()) return;
    readForm();
    const at = snap(playheadMs());
    const mult = logic.clamp(
      Number(multOverride != null ? multOverride : $('ed-sv-mult').value) || 1.5,
      logic.SV_MIN, logic.SV_MAX);
    const pts = svPoints().filter(p => Math.abs(p.timeMs - at) > 2);
    pts.push({ timeMs: at, multiplier: mult });
    pts.sort((a, b) => a.timeMs - b.timeMs);
    applyTiming({ svPoints: pts },
      'SV ' + mult + '× from ' + logic.formatTime(at));
  }
  function editSvPoint(idx, patch) {
    readForm();
    const pts = svPoints();
    if (idx < 0 || idx >= pts.length) return;
    if (patch.timeMs != null && Number.isFinite(Number(patch.timeMs))) {
      pts[idx].timeMs = Math.max(0, Math.round(Number(patch.timeMs)));
    }
    if (patch.multiplier != null && Number(patch.multiplier) > 0) {
      pts[idx].multiplier = logic.clamp(Number(patch.multiplier), logic.SV_MIN, logic.SV_MAX);
    }
    pts.sort((a, b) => a.timeMs - b.timeMs);
    applyTiming({ svPoints: pts }, 'SV point updated');
    syncTimingToMap();
  }
  function removeSvPoint(idx) {
    const pts = svPoints();
    if (idx < 0 || idx >= pts.length) return;
    const removed = pts.splice(idx, 1)[0];
    applyTiming({ svPoints: pts },
      'Removed SV ' + removed.multiplier + '× at ' + logic.formatTime(removed.timeMs));
  }
  function updateFirstBeatInfo() {
    const el = $('ed-firstbeat-info');
    if (!el || !E.map || !E.state) return;
    const pts = points();
    const idx = sectionIndexAt(E.viewTimeMs);
    const p = pts[idx];
    const beatMs = Math.round(60000 / p.bpm);
    el.textContent = (pts.length > 1
      ? 'Section ' + (idx + 1) + '/' + pts.length + ' · ' : '') +
      (idx === 0
        ? 'First beat at ' + p.timeMs + ' ms into the song'
        : 'Tempo change at ' + logic.formatTime(p.timeMs) + ' (' + p.timeMs + ' ms)') +
      ' · ' + p.bpm + ' BPM (one beat = ' + beatMs + ' ms). ' +
      'Nudge / drag / tap / auto-detect adjust this section only.';
    const info = $('ed-timing-info');
    if (info) {
      info.textContent = pts.length > 1
        ? pts.length + ' tempo sections: ' +
          pts.map(q => q.bpm + ' BPM @ ' + logic.formatTime(q.timeMs)).join(' → ') +
          '. Grid, snap and metronome follow each section.'
        : 'One tempo for the whole song. If the song speeds up or slows down, ' +
          'add a timing point where the new tempo starts — grid, snap and ' +
          'metronome follow it from there.';
    }
  }
  function renderTimingList() {
    const ul = $('ed-timing-list');
    if (!ul || !E.state) return;
    // Don't rebuild while the mapper is typing in a row.
    if (ul.contains(document.activeElement)) { updateTimingActive(); return; }
    const pts = points();
    ul.innerHTML = '';
    pts.forEach((p, idx) => {
      const li = document.createElement('li');
      li.dataset.section = idx;
      const time = document.createElement('span');
      time.className = 'tp-time';
      time.textContent = (idx === 0 ? '▶ ' : '⏱ ') + logic.formatTime(p.timeMs);
      time.title = 'Seek to this timing point';
      time.onclick = () => seek(p.timeMs);
      const timeInput = document.createElement('input');
      timeInput.type = 'number'; timeInput.step = '1'; timeInput.value = p.timeMs;
      timeInput.title = idx === 0 ? 'First-beat offset (ms)' : 'Timing point time (ms)';
      timeInput.onchange = () => editTimingPoint(idx, { timeMs: Number(timeInput.value) });
      const bpmInput = document.createElement('input');
      bpmInput.type = 'number'; bpmInput.min = '30'; bpmInput.max = '300';
      bpmInput.step = '0.01'; bpmInput.value = p.bpm;
      bpmInput.title = 'BPM from here';
      bpmInput.onchange = () => editTimingPoint(idx, { bpm: Number(bpmInput.value) });
      const unit = document.createElement('span');
      unit.className = 'tp-unit'; unit.textContent = 'ms/BPM';
      li.append(time, timeInput, bpmInput, unit);
      if (idx > 0) {
        const del = document.createElement('button');
        del.className = 'del'; del.textContent = '✕';
        del.title = 'Delete timing point';
        del.onclick = () => removeTimingPoint(idx);
        li.appendChild(del);
      }
      ul.appendChild(li);
    });
    updateTimingActive();
  }
  function updateTimingActive() {
    const ul = $('ed-timing-list');
    if (!ul || !E.state) return;
    const idx = sectionIndexAt(E.viewTimeMs);
    ul.querySelectorAll('li').forEach(li => {
      li.classList.toggle('active-section', Number(li.dataset.section) === idx);
    });
  }
  function restartPreviewForGrid() {
    // Metronome clicks are scheduled from the tempo map at preview
    // start, so restart at the same position to hear the new grid.
    if (E.playing) { stopPreview(true); startPreview(); }
  }
  /* One undoable timing change. Notes never move — only the grid. */
  function applyTiming(next, message) {
    if (!E.state.setTiming(next)) {
      if (message) window.BF.toast(message + ' (already there)');
      return false;
    }
    syncTimingToMap();
    draw(); updateStats(); scheduleAutosave();
    restartPreviewForGrid();
    if (message) window.BF.toast(message + ' — Ctrl+Z to undo.');
    return true;
  }
  function applySectionTiming(idx, patch, message) {
    const pts = points();
    if (idx < 0 || idx >= pts.length) return false;
    if (patch.bpm != null && Number(patch.bpm) > 0) {
      pts[idx].bpm = logic.clamp(Number(patch.bpm), 30, 300);
    }
    if (patch.timeMs != null && Number.isFinite(Number(patch.timeMs))) {
      let t = Math.round(Number(patch.timeMs));
      if (idx > 0) t = Math.max(pts[idx - 1].timeMs + 1, t);
      if (idx + 1 < pts.length) t = Math.min(pts[idx + 1].timeMs - 1, t);
      pts[idx].timeMs = t;
    }
    return applyTiming({ timingPoints: pts }, message);
  }
  function editTimingPoint(idx, patch) {
    readForm();
    const p = points()[idx];
    applySectionTiming(idx, patch,
      'Timing point ' + (idx + 1) + ': ' +
      (patch.bpm != null ? patch.bpm + ' BPM' : patch.timeMs + ' ms') +
      ' (was ' + p.bpm + ' BPM @ ' + p.timeMs + ' ms)');
    syncTimingToMap();
  }
  function addTimingPoint(bpmOverride) {
    readForm();
    const at = snap(playheadMs());
    const pts = points();
    const bpm = logic.clamp(
      Number(bpmOverride != null ? bpmOverride : $('ed-timing-bpm').value) ||
      logic.bpmAtTime(pts, at), 30, 300);
    const existing = pts.findIndex(p => Math.abs(p.timeMs - at) <= 2);
    if (existing >= 0) {
      applySectionTiming(existing, { bpm },
        'Timing point at ' + logic.formatTime(at) + ' set to ' + bpm + ' BPM');
      return;
    }
    if (at <= pts[0].timeMs) {
      window.BF.toast('Move the playhead past the first beat to add a BPM change.');
      return;
    }
    pts.push({ timeMs: at, bpm });
    pts.sort((a, b) => a.timeMs - b.timeMs);
    applyTiming({ timingPoints: pts },
      'BPM change added: ' + bpm + ' BPM from ' + logic.formatTime(at));
  }
  function removeTimingPoint(idx) {
    const pts = points();
    if (idx <= 0 || idx >= pts.length) return;
    const removed = pts.splice(idx, 1)[0];
    applyTiming({ timingPoints: pts },
      'Removed ' + removed.bpm + ' BPM point at ' + logic.formatTime(removed.timeMs));
  }
  function monoSamples() {
    if (!E.audioBuffer) return null;
    const buf = E.audioBuffer;
    const mono = new Float32Array(buf.length);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < buf.length; i++) mono[i] += data[i] / buf.numberOfChannels;
    }
    return mono;
  }
  function detectTempoChanges() {
    readForm();
    const mono = monoSamples();
    if (!mono) {
      window.BF.toast('Attach the song file first — detection listens to the audio.');
      return;
    }
    const segments = logic.analyzeTempoSegments(mono, E.audioBuffer.sampleRate,
      { referenceBpm: E.map.bpm });
    const suggestion = logic.suggestTempoChange(segments);
    if (!suggestion) {
      const summary = segments
        ? segments.map(s => s.bpm).join(' / ') : '—';
      window.BF.toast('No sustained BPM change detected (segment tempos: ' + summary +
        '). Add a timing point manually with M if you hear one.');
      return;
    }
    const pts = points().filter(p => Math.abs(p.timeMs - suggestion.timeMs) > 2000);
    pts.push({ timeMs: suggestion.timeMs, bpm: suggestion.bpm });
    pts.sort((a, b) => a.timeMs - b.timeMs);
    applyTiming({ timingPoints: pts },
      'Detected BPM change: ' + suggestion.fromBpm + ' → ' + suggestion.bpm +
      ' BPM at ' + logic.formatTime(suggestion.timeMs) + ' — drag/nudge to fine-tune');
    seek(suggestion.timeMs);
  }
  /* Shift a section anchor so its beat phase matches phaseMs
   * (absolute song position of a beat), by the smallest wrap. */
  function anchorForPhase(idx, phaseMs, bpm) {
    const pts = points();
    const beatMs = 60000 / (bpm || pts[idx].bpm);
    let delta = ((phaseMs - pts[idx].timeMs) % beatMs + beatMs) % beatMs;
    if (delta > beatMs / 2) delta -= beatMs;
    return Math.round(pts[idx].timeMs + delta);
  }
  function nudgeOffset(deltaMs) {
    readForm();
    const idx = sectionIndexAt(E.viewTimeMs);
    const p = points()[idx];
    applySectionTiming(idx, { timeMs: p.timeMs + deltaMs },
      (idx === 0 ? 'First beat ' : 'Section ' + (idx + 1) + ' grid ') +
      (deltaMs > 0 ? '+' : '') + deltaMs + ' ms');
  }
  function setFirstBeatHere() {
    readForm();
    const at = playheadMs();
    const idx = sectionIndexAt(at);
    applySectionTiming(idx, { timeMs: at },
      (idx === 0 ? 'First beat set at playhead ' : 'Section ' + (idx + 1) + ' beat set at ') +
      logic.formatTime(at));
  }
  /* ✨ Auto-detect: on a one-tempo map this finds BPM + first beat
   * together (no typing the BPM first); on later tempo sections it
   * re-aligns that section's phase at its own BPM. The half-beat
   * guard in logic.js flips an offbeat lock when the kick clearly
   * disagrees, and flags ambiguity so we warn + offer ⇋ Flip
   * instead of silently landing on the offbeats (XOXZ demo bug). */
  async function autoDetectOffset() {
    readForm();
    const mono = monoSamples();
    if (!mono) {
      window.BF.toast('Attach the song file first — auto-detect listens to the audio.');
      return null;
    }
    const pts = points();
    const idx = sectionIndexAt(E.viewTimeMs);
    const segStart = idx === 0 ? 0 : pts[idx].timeMs;
    const segEnd = Math.min(
      idx + 1 < pts.length ? pts[idx + 1].timeMs : E.map.durationMs || segStart + 180000,
      segStart + 180000);
    const sr = E.audioBuffer.sampleRate;
    const slice = mono.subarray(
      Math.floor(segStart / 1000 * sr), Math.floor(segEnd / 1000 * sr));
    window.BF.toast('✨ Analyzing the song…');
    await new Promise(r => setTimeout(r, 30)); // let the toast paint
    const warn = r => r && r.ambiguous
      ? ' ⚠ Beat vs offbeat is ambiguous in this song — check with Metronome + Preview, ⇋ Flip half beat if it feels off.'
      : '';
    if (idx === 0 && pts.length === 1) {
      const currentBpm = pts[0].bpm;
      const tempo = logic.detectTempoAndPhase(slice, sr, { referenceBpm: currentBpm });
      if (!tempo) {
        window.BF.toast('Auto-detect could not find a clear tempo — try Tap along.');
        return null;
      }
      if (Math.abs(tempo.bpm - currentBpm) <= 2) {
        // Mapper's BPM is already right (maybe fractional): keep it,
        // just align the phase at that BPM.
        const result = logic.detectBeatPhase(slice, sr, currentBpm);
        if (!result) {
          window.BF.toast('Auto-detect could not find a clear beat grid — try Tap along.');
          return null;
        }
        const anchor = anchorForPhase(0, result.offsetMs, currentBpm);
        applySectionTiming(0, { timeMs: anchor },
          'Auto-detect: ' + currentBpm + ' BPM confirmed, first beat at ' + anchor +
          ' ms (confidence ' + result.confidence + ')' + warn(result));
        return result;
      }
      const anchor = anchorForPhase(0, tempo.offsetMs, tempo.bpm);
      const halfTime = tempo.alternatives.includes(tempo.bpm * 2)
        ? ' (half-time read — double the BPM if you prefer)' : '';
      applySectionTiming(0, { bpm: tempo.bpm, timeMs: anchor },
        'Auto-detect: ' + tempo.bpm + ' BPM, first beat at ' + anchor + ' ms' +
        ' (confidence ' + tempo.confidence +
        (tempo.margin ? ', margin ' + tempo.margin + 'x over next tempo' : '') + ')' +
        halfTime + warn(tempo));
      return tempo;
    }
    const result = logic.detectBeatPhase(slice, sr, pts[idx].bpm);
    if (!result) {
      window.BF.toast('Auto-detect could not find a clear beat grid — try Tap along.');
      return null;
    }
    const anchor = anchorForPhase(idx, segStart + result.offsetMs);
    applySectionTiming(idx, { timeMs: anchor },
      'Auto-detect: section ' + (idx + 1) + ' beat at ' + anchor + ' ms' +
      ' (confidence ' + result.confidence + ')' + warn(result));
    return result;
  }
  /* Shift the current section's grid by half a beat — the manual
   * fix when auto-detect (or a human) locked onto the offbeats. */
  function flipHalfBeat() {
    readForm();
    const idx = sectionIndexAt(E.viewTimeMs);
    const p = points()[idx];
    const half = Math.round(30000 / p.bpm);
    applySectionTiming(idx, { timeMs: p.timeMs + half },
      'Flipped section ' + (idx + 1) + ' grid by half a beat (+' + half + ' ms)');
  }
  function updateTapInfo() {
    const info = $('ed-tap-info');
    if (!info) return;
    const applyBtn = $('ed-tap-apply'), clearBtn = $('ed-tap-clear');
    if (!E.taps.length) {
      info.textContent = 'Or drag the gold bar line / waveform up-down to shift the grid. ' +
        'Notes stay put — only the beat grid moves. Turn on Metronome + Preview to hear ' +
        'alignment while you adjust. Ctrl+Z undoes.';
      if (applyBtn) applyBtn.disabled = true;
      if (clearBtn) clearBtn.disabled = true;
      return;
    }
    if (clearBtn) clearBtn.disabled = false;
    const idx = sectionIndexAt(E.viewTimeMs);
    const est = E.map && logic.offsetFromTaps(E.taps, points()[idx].bpm);
    if (!est) {
      info.textContent = 'Tap along: ' + E.taps.length + ' tap' + (E.taps.length === 1 ? '' : 's') +
        ' — keep tapping on each beat (need at least 4).';
      if (applyBtn) applyBtn.disabled = true;
      return;
    }
    info.textContent = 'Tap along: ' + est.taps + ' taps → beat phase ' + est.offsetMs + ' ms' +
      (est.consistent && est.bpm ? ', BPM ≈ ' + est.bpm : '') +
      ' (±' + est.spreadMs + ' ms). Apply when ready, or keep tapping.';
    if (applyBtn) applyBtn.disabled = false;
  }
  function tapBeat() {
    if (!E.map) return;
    if (!E.playing) {
      startPreview();
      window.BF.toast('Tap along: tap 👆 (or press T) on each beat, at least 4 times.');
      return;
    }
    E.taps.push(Math.round(window.BF.audio.audiblePositionMs()));
    if (E.taps.length > 32) E.taps.shift();
    updateTapInfo();
  }
  function applyTaps() {
    readForm();
    const idx = sectionIndexAt(E.viewTimeMs);
    const est = logic.offsetFromTaps(E.taps, points()[idx].bpm);
    if (!est) return;
    const patch = { timeMs: anchorForPhase(idx, est.offsetMs, est.bpm || points()[idx].bpm) };
    let msg = 'Tap along: section ' + (idx + 1) + ' beat at ' + patch.timeMs + ' ms';
    if (est.consistent && est.bpm && Math.abs(est.bpm - points()[idx].bpm) > 0.05) {
      patch.bpm = est.bpm;
      msg += ', BPM set to ' + est.bpm;
    }
    if (applySectionTiming(idx, patch, msg)) {
      E.taps = [];
      updateTapInfo();
    }
  }

  /* ---------- selection + pattern tools (v1.6) ---------- */
  const editorModel = () => window.BF.editorModel;
  function selectedNotes() {
    return E.state.notes.filter(n => E.selection.has(noteKey(n)));
  }
  function setSelection(notes) {
    E.selection = new Set(notes.map(noteKey));
    updateSelectionInfo();
    updateStats();
    draw();
  }
  function updateSelectionInfo() {
    const el = $('ed-selection-info');
    if (!el || !E.state) return;
    const sel = selectedNotes();
    if (!sel.length) {
      el.textContent = 'Drag on the lanes with Move tool (or Shift+drag) to select a range. ' +
        'Ctrl+C/V copy-paste at playhead, Ctrl+D duplicate pattern to playhead.';
      return;
    }
    const start = Math.min(...sel.map(n => n.time));
    const end = Math.max(...sel.map(n => n.endTime != null ? n.endTime : n.time));
    const secs = Math.max(0.1, (end - start) / 1000);
    el.textContent = sel.length + ' notes selected · ' + logic.formatTime(start) +
      '–' + logic.formatTime(end) + ' · ' + (sel.length / secs).toFixed(1) +
      ' notes/sec in selection. Copy, duplicate to playhead, mirror (H), flip (V), quantize (Q).';
  }
  function copySelection() {
    const sel = selectedNotes();
    if (!sel.length) { window.BF.toast('Select notes first (Shift+drag).'); return false; }
    const anchor = Math.min(...sel.map(n => n.time));
    E.clipboard = sel.map(n => {
      const c = editorModel().cloneNote(n);
      c.time -= anchor;
      if (c.endTime != null) c.endTime -= anchor;
      return c;
    });
    window.BF.toast('Copied ' + sel.length + ' notes — seek to the target chorus and Ctrl+V.');
    return true;
  }
  function pasteAtPlayhead() {
    if (!E.clipboard.length) { window.BF.toast('Clipboard empty — select notes and Ctrl+C first.'); return; }
    const at = snap(playheadMs());
    const pasted = E.clipboard.map(n => {
      const c = editorModel().cloneNote(n);
      c.time += at;
      if (c.endTime != null) c.endTime += at;
      return c;
    });
    const added = E.state.addNotes(pasted);
    if (added) {
      setSelection(pasted.filter(n =>
        E.state.notes.some(m => noteKey(m) === noteKey(n))));
      afterEdit();
    }
    window.BF.toast(added === pasted.length
      ? 'Pasted ' + added + ' notes at ' + logic.formatTime(at) + '.'
      : 'Pasted ' + added + '/' + pasted.length + ' notes (rest overlapped existing notes).');
  }
  function duplicateSelectionToPlayhead() {
    const sel = selectedNotes();
    if (!sel.length) { window.BF.toast('Select a pattern first (Shift+drag over the chorus).'); return; }
    const start = Math.min(...sel.map(n => n.time));
    const end = Math.max(...sel.map(n => n.time)) + 1;
    const at = snap(playheadMs());
    const copies = editorModel().duplicatePattern(E.state.notes, start, end, at)
      .filter(n => E.selection.has((n.time - (at - start)) + ':' + n.lane));
    const added = E.state.addNotes(copies);
    if (added) {
      setSelection(copies.filter(n =>
        E.state.notes.some(m => noteKey(m) === noteKey(n))));
      afterEdit();
    }
    window.BF.toast('Duplicated ' + added + ' notes to ' + logic.formatTime(at) +
      (added < copies.length ? ' (' + (copies.length - added) + ' overlapped, skipped)' : '') + '.');
  }
  /* Replace the selection with transformed notes, one undo step.
   * Transformed notes that would overlap anything are dropped and
   * reported, never silently stacked. */
  function transformSelection(transform, label) {
    const sel = selectedNotes();
    if (!sel.length) { window.BF.toast('Select notes first (Shift+drag).'); return; }
    const others = E.state.notes.filter(n => !E.selection.has(noteKey(n)));
    const pool = others.slice();
    const kept = [];
    for (const n of transform(sel)) {
      if (n.time < 0 || n.lane < 0 || n.lane >= E.map.keys) continue;
      if (editorModel().overlaps(pool, n, -1)) continue;
      kept.push(n);
      pool.push(n);
    }
    E.state.replaceAll(others.concat(kept));
    setSelection(kept);
    afterEdit();
    window.BF.toast(label + ': ' + kept.length + '/' + sel.length + ' notes' +
      (kept.length < sel.length ? ' (collisions dropped)' : '') + ' — Ctrl+Z to undo.');
  }
  function mirrorSelection() {
    transformSelection(sel => editorModel().mirrorNotes(sel, E.map.keys), 'Mirrored');
  }
  function flipSelectionTime() {
    const sel = selectedNotes();
    if (!sel.length) { window.BF.toast('Select notes first (Shift+drag).'); return; }
    const start = Math.min(...sel.map(n => n.time));
    const end = Math.max(...sel.map(n => n.endTime != null ? n.endTime : n.time));
    transformSelection(s => editorModel().flipNotesTime(s, start, end), 'Flipped in time');
  }
  function quantizeSelection() {
    const divisor = Number($('ed-snap').value);
    const opts = snapOpts();
    transformSelection(
      sel => editorModel().quantizeNotes(sel, points(), divisor, opts),
      'Quantized to 1/' + divisor +
        (opts.mode === 'swing' ? ' swing ' + Math.round(opts.swing * 100) + '%'
          : opts.mode === 'triplet' ? ' triplet' : ''));
  }
  function deleteSelection() {
    if (!E.selection.size) {
      if (E.selectedIndex >= 0 && E.state.removeNoteAt(E.selectedIndex)) {
        E.selectedIndex = -1; afterEdit();
      }
      return;
    }
    const removed = E.state.removeNotes([...E.selection].map(k => {
      const [time, lane] = k.split(':').map(Number);
      return { time, lane };
    }));
    E.selection = new Set();
    updateSelectionInfo();
    afterEdit();
    window.BF.toast('Deleted ' + removed + ' selected notes — Ctrl+Z to undo.');
  }
  function toggleLoop() {
    if (E.loop.enabled) {
      E.loop.enabled = false;
      $('ed-loop-toggle').classList.remove('active');
      window.BF.toast('Section loop off.');
      draw();
      return;
    }
    const sel = selectedNotes();
    let start, end;
    if (sel.length) {
      start = Math.min(...sel.map(n => n.time));
      end = Math.max(...sel.map(n => n.endTime != null ? n.endTime : n.time));
      end = snap(end + 1);
      if (end <= start) end = start + 4000;
    } else {
      // Current tempo section, capped at 16 beats so the loop is a
      // practice-sized chunk even in a one-tempo song.
      const pts = points();
      const idx = sectionIndexAt(E.viewTimeMs);
      start = snap(E.viewTimeMs);
      const sectionEnd = idx + 1 < pts.length ? pts[idx + 1].timeMs : (E.map.durationMs || start + 16000);
      end = Math.min(sectionEnd, start + 16 * 60000 / pts[idx].bpm);
    }
    E.loop = { enabled: true, startMs: Math.round(start), endMs: Math.round(end) };
    $('ed-loop-toggle').classList.add('active');
    window.BF.toast('Looping ' + logic.formatTime(start) + '–' + logic.formatTime(end) +
      ' — Preview repeats this section. L to stop.');
    seek(start);
    if (!E.playing) startPreview();
    draw();
  }
  function addBookmark() {
    const at = playheadMs();
    if (!E.bookmarks.some(b => Math.abs(b - at) < 100)) {
      E.bookmarks.push(at);
      E.bookmarks.sort((a, b) => a - b);
    }
    window.BF.toast('🔖 Bookmark at ' + logic.formatTime(at) + ' (' +
      E.bookmarks.length + ' total, [ ] to jump).');
    draw();
  }
  function jumpBookmark(dir) {
    if (!E.bookmarks.length) { window.BF.toast('No bookmarks yet — Ctrl+B adds one.'); return; }
    const at = playheadMs();
    const target = dir > 0
      ? E.bookmarks.find(b => b > at + 100) || E.bookmarks[0]
      : [...E.bookmarks].reverse().find(b => b < at - 100) ||
        E.bookmarks[E.bookmarks.length - 1];
    seek(target);
  }
  const SHORTCUTS = [
    ['Space', 'Preview play / pause'],
    ['1 / 2 / 3', 'Place / Move / Erase tool'],
    ['G', 'Cycle snap divisor (1/1 → 1/8)'],
    ['Ctrl+S', 'Save stage'],
    ['Click, drag', 'Place tap, drag for hold (hitsound preview)'],
    ['Shift+drag', 'Select note range'],
    ['Ctrl+C / Ctrl+V', 'Copy selection / paste at playhead'],
    ['Ctrl+D', 'Duplicate selected pattern to playhead'],
    ['H / V / Q', 'Mirror / flip time / quantize selection'],
    ['Delete', 'Delete selection (or selected note)'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo (notes + timing together)'],
    ['↑ / ↓ (Shift)', 'Seek ±0.25s (±2s)'],
    ['Ctrl+B, [ ]', 'Bookmark, jump between bookmarks'],
    ['L', 'Loop selection / current section in preview'],
    ['M', 'Add BPM-change timing point at playhead'],
    ['Grid / SV', 'Admin: Straight/Triplet/Swing snap + SV points in panel'], 
    ['B / T', 'Set section beat here / tap along'],
    [', . (Shift)', 'Nudge section grid ∓1ms (∓10ms)'],
    ['Alt+drag / drag ◆', 'Shift section grid, notes stay put'],
    ['Wheel (Shift)', 'Seek (faster)'],
    ['Scrub bar / Go to', 'Seek anywhere: drag, or type 1:23.4 + Enter'],
    ['Click waveform', 'Seek there (Alt+drag shifts the grid)'],
    ['1/2/4 bar buttons', 'Zoom presets: fit bars in view'],
    ['Alt+scroll / Alt+arrows', 'Volume (osu!-style): master / pick + adjust channel'],
    ['?', 'This shortcut list']
  ];
  function showShortcuts() {
    const rows = SHORTCUTS.map(([k, v]) =>
      '<tr><td>' + k + '</td><td>' + v + '</td></tr>').join('');
    window.BF.modal('Editor shortcuts — map a chorus in minutes',
      '<p>Fast chorus workflow: <b>✨ Auto-detect</b> the grid → <b>Shift+drag</b> ' +
      'select the chorus → <b>Ctrl+C</b> → seek to the next chorus → <b>Ctrl+V</b> → ' +
      '<b>H</b> mirror for variety → <b>L</b> loop-preview to check feel.</p>' +
      '<table class="shortcut-table">' + rows + '</table>',
      [{ label: 'Close', value: 'close', primary: true }]);
  }

  async function loadAudio() {
    E.audioBuffer = null; E.peaks = null;
    window.BF.audio.ensureCtx();
    if (E.map.audio && E.map.audio.type === 'file' && (E.map.audio.storedName || E.map.audio.dataUrl)) {
      try {
        const bytes = await window.BF.storage.readFileBytes('audio', E.map.audio);
        E.audioBuffer = await window.BF.audio.decode(bytes);
        E.map.durationMs = Math.round(E.audioBuffer.duration * 1000);
        E.peaks = computePeaks(E.audioBuffer, 1400);
      } catch (e) {
        window.BF.toast('Song audio could not be decoded: ' + e.message);
      }
    } else if (E.map.audio && E.map.audio.type === 'file') {
      // Placeholder (chart imported before attaching a song): keep the
      // chart's own duration, no waveform until a song is attached.
      window.BF.toast('Attach your song file to hear this stage in the editor.');
    } else {
      const track = window.BF.trackFor(E.map);
      E.map.durationMs = window.BF.tracks.durationMs(track);
      E.peaks = syntheticPeaks(track, 1400);
    }
    updateAudioInfo();
    updateTimeLabel();
  }

  function computePeaks(buffer, count) {
    const data = buffer.getChannelData(0);
    const peaks = new Float32Array(count);
    const per = Math.floor(data.length / count);
    for (let i = 0; i < count; i++) {
      let max = 0;
      for (let j = 0; j < per; j += 16) max = Math.max(max, Math.abs(data[i * per + j]));
      peaks[i] = max;
    }
    return peaks;
  }
  function syntheticPeaks(track, count) {
    const peaks = new Float32Array(count);
    const dur = window.BF.tracks.durationMs(track);
    for (const ev of window.BF.tracks.musicEvents(track, 0, dur)) {
      const i = Math.floor(ev.timeMs / dur * count);
      if (i >= 0 && i < count) peaks[i] = Math.max(peaks[i], ev.type === 'kick' ? 0.95 : 0.55);
    }
    return peaks;
  }

  /* ---------- persistence ---------- */
  function scheduleAutosave() {
    $('ed-autosave').textContent = 'Editing…';
    clearTimeout(E.autosaveTimer);
    E.autosaveTimer = setTimeout(() => save(true), 900);
  }
  async function save(isAutosave) {
    readForm();
    E.map.timingPoints = points();
    const sv = svPoints();
    if (sv.length) E.map.svPoints = sv; else delete E.map.svPoints;
    const map = window.BF.parsers.cleanMap(E.map);
    map.source = 'custom';
    E.map = Object.assign(E.map, map);
    const customs = window.BF.state.customMaps;
    const idx = customs.findIndex(m => m.id === map.id);
    if (idx >= 0) customs[idx] = map; else customs.push(map);
    await window.BF.saveData();
    $('ed-autosave').textContent = (isAutosave ? 'Autosaved ' : 'Saved ') +
      new Date().toLocaleTimeString();
    if (!isAutosave) window.BF.toast('Stage saved: ' + map.title);
    updateStats();
  }

  function updateStats() {
    if (!E.map) return;
    const notes = E.state.notes;
    const holds = notes.filter(n => n.endTime != null).length;
    const diff = logic.difficulty(Object.assign({}, E.map, { notes }));
    const pts = points();
    $('ed-stats').textContent = notes.length + ' notes · ' + holds + ' holds · ★' +
      diff.rating.toFixed(2) + ' · ' + diff.nps.toFixed(2) + ' notes/sec · ' +
      logic.bpmRangeLabel(E.map) +
      (pts.length > 1 ? ' (' + pts.length + ' tempo sections)' : '') +
      (E.selection.size ? ' · ' + E.selection.size + ' selected' : '');
    $('ed-undo').disabled = !E.state.canUndo;
    $('ed-redo').disabled = !E.state.canRedo;
    // v1.7 Timing & flow summary card (mirrors the fields below).
    const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    const pt = pts[sectionIndexAt(E.viewTimeMs)] || pts[0] || {};
    setText('ed-sum-bpm', pt.bpm != null ? String(pt.bpm) : '—');
    setText('ed-sum-offset', (pt.timeMs != null ? Math.round(pt.timeMs) : 0) + ' ms');
    setText('ed-sum-notes', String(notes.length));
    setText('ed-sum-rating', '★ ' + diff.rating.toFixed(2));
    setText('ed-sum-selected', E.selection.size + ' notes');
    renderSectionChips();
  }

  /* Section chips above the chart (Intro/Verse/Chorus…): click to
   * seek; the chip at the playhead lights up. */
  function renderSectionChips() {
    const box = $('ed-section-chips');
    if (!box || !E.map) return;
    const sections = E.map.sections || [];
    const key = sections.map(x => x.time + ':' + x.label).join('|');
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = '';
      for (const sec of sections) {
        const b = document.createElement('button');
        b.className = 'section-chip';
        b.textContent = sec.label;
        b.title = 'Seek to ' + sec.label + ' · ' + logic.formatTime(sec.time);
        b.onclick = () => seek(sec.time);
        box.appendChild(b);
      }
      if (!sections.length) {
        box.innerHTML = '<span class="hint">Add Intro / Verse / Chorus sections in the panel — they appear here as seek chips.</span>';
      }
    }
    [...box.querySelectorAll('.section-chip')].forEach((chip, i) => {
      const sec = sections[i];
      const next = sections[i + 1];
      chip.classList.toggle('active',
        !!sec && E.viewTimeMs >= sec.time && (!next || E.viewTimeMs < next.time));
    });
  }

  /* Preview frame pacing (v1.4.5): same FPS cap as gameplay. */
  const previewLoop = window.BF.frameLoop.createLoop({
    onFrame: previewFrame,
    getCap: () => logic.effectiveFpsCap(
      window.BF.state && window.BF.state.settings.fpsCap,
      window.BF.state && window.BF.state.appliedFpsCap)
  });

  /* ---------- preview transport ---------- */
  function startPreview() {
    readForm();
    window.BF.audio.setVolumes(window.BF.state.settings.musicVolume, window.BF.state.settings.sfxVolume, window.BF.state.settings.masterVolume);
    const opts = {
      rate: Number($('ed-rate').value), bpm: E.map.bpm, offsetMs: E.map.offsetMs,
      timingPoints: points(),
      startFromMs: E.viewTimeMs, metronome: $('ed-metronome').checked,
      durationMs: E.map.durationMs,
      onEnded: () => { E.playing = false; $('ed-play').textContent = '▶ Preview'; }
    };
    if (E.audioBuffer) window.BF.audio.playBuffer(E.audioBuffer, opts);
    else window.BF.audio.playProcedural(window.BF.trackFor(E.map), opts);
    E.playing = true;
    $('ed-play').textContent = '⏸ Pause';
    previewLoop.stop();
    previewLoop.start();
  }
  function stopPreview(keepPosition) {
    if (E.playing && keepPosition) E.viewTimeMs = Math.max(0, window.BF.audio.audiblePositionMs());
    window.BF.audio.stop();
    E.playing = false;
    previewLoop.stop();
    const btn = $('ed-play');
    if (btn) btn.textContent = '▶ Preview';
    updateTimeLabel();
  }
  function previewFrame() {
    if (!E.playing) return;
    E.viewTimeMs = Math.max(0, window.BF.audio.audiblePositionMs());
    if (E.loop.enabled && E.viewTimeMs >= E.loop.endMs) {
      stopPreview(false);
      E.viewTimeMs = E.loop.startMs;
      startPreview();
      return;
    }
    updateTimeLabel();
    updateTimingActive();
    draw();
  }
  function updateTimeLabel() {
    if (!E.map) return;
    const t = E.viewTimeMs / 1000;
    $('ed-time').textContent = Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0') +
      ' / ' + logic.formatTime(E.map.durationMs || 0);
    const scrub = $('ed-scrub');
    if (scrub && document.activeElement !== scrub && E.map.durationMs) {
      scrub.value = String(Math.round(
        logic.clamp(E.viewTimeMs / E.map.durationMs, 0, 1) * 1000));
    }
  }
  /* Seek-to-time box: "83", "83.5" or "1:23.4". */
  function seekFromInput() {
    const input = $('ed-seek-time');
    const ms = logic.parseSeekTime(input.value);
    if (ms == null) {
      window.BF.toast('Type a time like 83, 83.5 or 1:23.4, then Enter.');
      return false;
    }
    seek(ms);
    return true;
  }
  /* Zoom: log-scale slider (fine control at both ends, no more
   * overshooting to minimum) + fit-bars presets. */
  const ZOOM_MIN = 0.03, ZOOM_MAX = 0.8;
  function zoomFromSlider(v) {
    return ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, logic.clamp(v, 0, 100) / 100);
  }
  function sliderFromZoom(px) {
    return Math.round(100 * Math.log(logic.clamp(px, ZOOM_MIN, ZOOM_MAX) / ZOOM_MIN) /
      Math.log(ZOOM_MAX / ZOOM_MIN));
  }
  function setZoom(pxPerMs) {
    E.pxPerMs = logic.clamp(pxPerMs, ZOOM_MIN, ZOOM_MAX);
    const slider = $('ed-zoom');
    if (slider) slider.value = String(sliderFromZoom(E.pxPerMs));
    draw();
  }
  function fitBars(bars) {
    const cv = canvas();
    const beatMs = 60000 / logic.bpmAtTime(points(), E.viewTimeMs);
    // Playhead sits at 78% height; fit the bars in the visible span
    // above it with a little headroom.
    const spanMs = bars * 4 * beatMs;
    setZoom((cv.clientHeight * 0.86) / spanMs);
    window.BF.toast('Zoom: ' + bars + (bars === 1 ? ' bar' : ' bars') + ' in view.');
  }
  function seek(ms) {
    const wasPlaying = E.playing;
    if (wasPlaying) stopPreview(false);
    E.viewTimeMs = logic.clamp(ms, 0, Math.max(0, E.map.durationMs || 0));
    updateTimeLabel();
    syncTimingToMap(); // BPM/offset fields follow the section here
    updateStats(); // Timing & flow + section chips follow the playhead
    draw();
    if (wasPlaying) startPreview();
  }

  /* ---------- drawing ---------- */
  function draw() {
    if (!E.map) return;
    const cv = canvas();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070512'; ctx.fillRect(0, 0, W, H);
    const g = geometry();
    const theme = config.ACCENT_THEMES.find(t => t.id === E.map.accentTheme) || config.ACCENT_THEMES[0];
    // Notes draw with the player's active skin (colors/shape/images)
    // so mapping looks like playing; accent theme still tints chrome.
    const skin = (window.BF.state.settings && window.BF.state.settings.activeSkin) ||
      skinCore.presetSkin(E.map.accentTheme);

    // Lanes: same dark rounded field + skin tint/separators as
    // gameplay (fieldLayer in game.js), so the chart area is the
    // playfield, not an approximation of it.
    if (skin.playfield.opacity > 0) {
      ctx.fillStyle = skinCore.hexToRgba(skin.playfield.color, skin.playfield.opacity);
      roundRect(ctx, g.fieldX - 6, -18, g.fieldW + 12, H + 36, 20);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      roundRect(ctx, g.fieldX - 6, -18, g.fieldW + 12, H + 36, 20);
      ctx.stroke();
    }
    for (let lane = 0; lane < g.keys; lane++) {
      const x = g.fieldX + lane * g.laneW;
      if (skin.laneTint.alternate && lane % 2) {
        ctx.fillStyle = skinCore.hexToRgba(skin.laneTint.color, skin.laneTint.opacity);
      } else if (!skin.laneTint.alternate && skin.laneTint.opacity > 0) {
        ctx.fillStyle = skinCore.hexToRgba(skin.laneTint.color, skin.laneTint.opacity * 0.5);
      } else {
        ctx.fillStyle = lane % 2 ? 'rgba(255,255,255,0.045)' : 'rgba(255,255,255,0.015)';
      }
      ctx.fillRect(x, 0, g.laneW, H);
      if (skin.laneSeparators.show) {
        ctx.strokeStyle = skinCore.hexToRgba(skin.laneSeparators.color, skin.laneSeparators.opacity);
        ctx.strokeRect(x + 0.5, -5, g.laneW - 1, H + 10);
      }
    }

    // Beat / snap lines (piecewise: spacing follows tempo sections).
    const divisor = Number($('ed-snap').value);
    const tTop = yToTime(0), tBottom = yToTime(H);
    ctx.textAlign = 'right'; ctx.font = '11px Consolas, monospace';
    for (const line of logic.gridLinesInRange(points(), tBottom, tTop, divisor, null, snapOpts())) {
      if (line.time < 0) continue;
      const y = timeToY(line.time);
      ctx.strokeStyle = line.isBar ? 'rgba(255,209,102,0.55)'
        : line.isBeat ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.moveTo(g.fieldX, y); ctx.lineTo(g.fieldX + g.fieldW, y); ctx.stroke();
      if (line.isBar) {
        ctx.fillStyle = 'rgba(255,209,102,0.85)';
        ctx.fillText('bar ' + line.bar, g.fieldX - 10, y + 4);
        // Draggable grid handle on every bar line (left gutter):
        // drag up/down to shift this section's grid, notes stay put.
        ctx.save();
        ctx.translate(g.fieldX - 84, y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = E.drag && E.drag.kind === 'offset' ? '#ffe29a' : '#ffd166';
        ctx.fillRect(-6, -6, 12, 12);
        ctx.restore();
      }
    }

    // Timing-point markers: full-width line + BPM label.
    ctx.textAlign = 'left'; ctx.font = '700 12px "Segoe UI", sans-serif';
    points().forEach((p, idx) => {
      if (idx === 0) return;
      const y = timeToY(p.timeMs);
      if (y < -20 || y > H + 20) return;
      ctx.strokeStyle = '#38b6ff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(g.fieldX - 30, y); ctx.lineTo(g.fieldX + g.fieldW + 30, y); ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = '#38b6ff';
      ctx.fillText('⏱ ' + p.bpm + ' BPM', g.fieldX - 30, y - 6);
    });
    // SV markers: green line + multiplier label (admin feature;
    // drawn whenever the chart has SV so it is never invisible).
    if (adminEditorFeatures()) {
      ctx.textAlign = 'left'; ctx.font = '700 12px "Segoe UI", sans-serif';
      for (const p of svPoints()) {
        const y = timeToY(p.timeMs);
        if (y < -20 || y > H + 20) continue;
        ctx.strokeStyle = '#2ee6a8'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(g.fieldX - 30, y); ctx.lineTo(g.fieldX + g.fieldW + 30, y); ctx.stroke();
        ctx.lineWidth = 1;
        ctx.fillStyle = '#2ee6a8';
        ctx.fillText('🟢 SV ' + p.multiplier + '×', g.fieldX + g.fieldW + 92, y - 6);
      }
    }
    // Loop range + bookmarks on the left gutter.
    if (E.loop.enabled) {
      const y1 = timeToY(E.loop.endMs), y2 = timeToY(E.loop.startMs);
      ctx.fillStyle = 'rgba(46,230,168,0.10)';
      ctx.fillRect(g.fieldX, y1, g.fieldW, y2 - y1);
      ctx.fillStyle = '#2ee6a8';
      ctx.fillText('🔁 loop', g.fieldX + g.fieldW + 92, y2 + 4);
    }
    ctx.fillStyle = '#ff9f43';
    for (const b of E.bookmarks) {
      const y = timeToY(b);
      if (y < -10 || y > H + 10) continue;
      ctx.beginPath();
      ctx.moveTo(g.fieldX - 34, y - 6); ctx.lineTo(g.fieldX - 22, y); ctx.lineTo(g.fieldX - 34, y + 6);
      ctx.fill();
    }
    // Range-select drag band.
    if (E.drag && E.drag.kind === 'select') {
      const y1 = timeToY(Math.max(E.drag.startTime, E.drag.currentTime));
      const y2 = timeToY(Math.min(E.drag.startTime, E.drag.currentTime));
      const laneLo = Math.min(E.drag.startLane, E.drag.currentLane);
      const laneHi = Math.max(E.drag.startLane, E.drag.currentLane);
      ctx.fillStyle = 'rgba(124,92,255,0.18)';
      ctx.strokeStyle = 'rgba(124,92,255,0.8)';
      const x = g.fieldX + laneLo * g.laneW;
      const w = (laneHi - laneLo + 1) * g.laneW;
      ctx.fillRect(x, y1, w, y2 - y1);
      ctx.strokeRect(x + 0.5, y1 + 0.5, w - 1, y2 - y1 - 1);
    }

    // Waveform strip (right of lanes).
    if (E.peaks && E.map.durationMs) {
      const waveX = g.fieldX + g.fieldW + 18, waveW = 64;
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(waveX, 0, waveW, H);
      ctx.fillStyle = theme.accent + 'aa';
      const rows = Math.floor(H / 3);
      for (let r = 0; r < rows; r++) {
        const t = yToTime(r * 3);
        if (t < 0 || t > E.map.durationMs) continue;
        const peak = E.peaks[Math.floor(t / E.map.durationMs * E.peaks.length)] || 0;
        ctx.fillRect(waveX + (waveW - peak * waveW) / 2, r * 3, Math.max(1, peak * waveW), 2);
      }
    }

    // Section + lyric markers.
    ctx.textAlign = 'left'; ctx.font = '700 12px "Segoe UI", sans-serif';
    for (const s of (E.map.sections || [])) {
      const y = timeToY(s.time);
      if (y < -20 || y > H + 20) continue;
      ctx.strokeStyle = '#ffd166'; ctx.beginPath();
      ctx.moveTo(g.fieldX - 6, y); ctx.lineTo(g.fieldX + g.fieldW + 6, y); ctx.stroke();
      ctx.fillStyle = '#ffd166';
      ctx.fillText('✦ ' + s.label, g.fieldX + g.fieldW + 92, y + 4);
    }
    ctx.font = '600 12px "Segoe UI", sans-serif';
    for (const l of (E.map.lyrics || [])) {
      const y = timeToY(l.time);
      if (y < -20 || y > H + 20) continue;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText('♪ ' + l.text, g.fieldX + g.fieldW + 92, y + 20);
    }

    // Notes: identical geometry to gameplay (wide bar, same height).
    const noteH = 20 * ((window.BF.state.settings && window.BF.state.settings.noteSize) || 1);
    E.state.notes.forEach((n, i) => {
      const x = g.fieldX + n.lane * g.laneW + 4;
      const w = g.laneW - 8;
      const headY = timeToY(n.time);
      const color = skinCore.laneColor(skin, g.keys, n.lane);
      if (n.endTime != null) {
        const tailY = timeToY(n.endTime);
        if (tailY > H + 30 || headY < -30) return;
        skinRender.drawHoldBody(ctx, skin, {
          x, w, topY: tailY, bottomY: headY, color, lane: n.lane, holding: false
        });
        skinRender.drawNote(ctx, skin, {
          x, y: tailY, w, h: noteH, color, lane: n.lane, slot: 'holdTail'
        });
      } else if (headY < -30 || headY > H + 30) return;
      skinRender.drawNote(ctx, skin, {
        x, y: headY, w, h: noteH, color, lane: n.lane,
        slot: n.endTime != null ? 'holdHead' : 'tap',
        glow: i === E.selectedIndex || E.selection.has(noteKey(n))
      });
    });

    // Drag preview (hold being drawn).
    if (E.drag && E.drag.kind === 'place' && E.drag.currentTime > E.drag.startTime) {
      const x = g.fieldX + E.drag.lane * g.laneW + 4;
      const w = g.laneW - 8;
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x + w * 0.14, timeToY(E.drag.currentTime), w * 0.72,
        timeToY(E.drag.startTime) - timeToY(E.drag.currentTime));
    }

    // Playhead = judgement line, with the gameplay receptors and
    // key labels sitting on it (same skinRender pipeline).
    ctx.strokeStyle = skinCore.hexToRgba(theme.accent, 0.35); ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(g.fieldX - 26, g.playheadY); ctx.lineTo(g.fieldX + g.fieldW + 26, g.playheadY); ctx.stroke();
    ctx.strokeStyle = theme.accent; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(g.fieldX - 26, g.playheadY); ctx.lineTo(g.fieldX + g.fieldW + 26, g.playheadY); ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.moveTo(g.fieldX - 30, g.playheadY - 7); ctx.lineTo(g.fieldX - 18, g.playheadY); ctx.lineTo(g.fieldX - 30, g.playheadY + 7);
    ctx.fill();
    const binds = g.keys === 7
      ? window.BF.state.settings.keybinds7 : window.BF.state.settings.keybinds4;
    ctx.textAlign = 'center';
    for (let lane = 0; lane < g.keys; lane++) {
      const x = g.fieldX + lane * g.laneW + 4, w = g.laneW - 8;
      skinRender.drawReceptor(ctx, skin, {
        x, y: g.playheadY, w, h: noteH,
        color: skinCore.receptorColor(skin, g.keys, lane), lane, down: false, pulse: 0
      });
      ctx.fillStyle = skinCore.receptorColor(skin, g.keys, lane);
      ctx.font = '800 13px "Segoe UI", sans-serif';
      ctx.fillText(window.BF.game.keyLabel(binds[lane]), x + w / 2, g.playheadY + 5);
    }
  }
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------- markers list ---------- */
  function renderMarkers() {
    const ul = $('ed-markers');
    ul.innerHTML = '';
    const items = []
      .concat((E.map.sections || []).map((s, i) => ({ kind: 'section', i, time: s.time, text: '✦ ' + s.label })))
      .concat((E.map.lyrics || []).map((l, i) => ({ kind: 'lyric', i, time: l.time, text: '♪ ' + l.text })))
      .sort((a, b) => a.time - b.time);
    if (!items.length) {
      ul.innerHTML = '<li class="hint">No markers yet — add a Chorus section or a fanchant line at the playhead.</li>';
      return;
    }
    for (const item of items) {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = logic.formatTime(item.time) + '  ' + item.text;
      span.title = 'Seek here';
      span.onclick = () => seek(item.time);
      const del = document.createElement('button');
      del.className = 'del'; del.textContent = '✕'; del.title = 'Delete marker';
      del.onclick = () => {
        if (item.kind === 'section') E.map.sections.splice(item.i, 1);
        else E.map.lyrics.splice(item.i, 1);
        renderMarkers(); draw(); scheduleAutosave();
      };
      li.append(span, del);
      ul.appendChild(li);
    }
  }

  /* ---------- pointer interaction ---------- */
  function pointerPos(e) {
    const rect = canvas().getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  function onPointerDown(e) {
    if (!E.map) return;
    canvas().setPointerCapture(e.pointerId);
    const { x, y } = pointerPos(e);
    const lane = xToLane(x);
    const time = snap(yToTime(y));
    // First-beat drag: gold handle gutter, waveform strip, or Alt+drag
    // anywhere. Dragging moves the beat grid; notes keep absolute times.
    const g = geometry();
    const waveX = g.fieldX + g.fieldW + 18;
    const onHandle = x >= g.fieldX - 104 && x < g.fieldX - 64;
    const onWaveform = x >= waveX && x <= waveX + 64;
    if (e.button === 0 && onWaveform && !e.altKey) {
      // Waveform strip: click/drag scrubs the view to that time.
      // Alt+drag on it (or dragging the gold ◆) shifts the grid.
      E.drag = { kind: 'scrub', targetMs: Math.max(0, yToTime(y)) };
      if (!E.playing) seek(E.drag.targetMs);
      return;
    }
    if (e.button === 0 && (onHandle || e.altKey)) {
      readForm();
      const section = sectionIndexAt(Math.max(0, yToTime(y)));
      E.drag = {
        kind: 'offset', startY: y, section,
        startAnchor: points()[section].timeMs,
        prevTiming: { timingPoints: points() },
        startViewTime: E.viewTimeMs, moved: false, historyPushed: false
      };
      canvas().style.cursor = 'ns-resize';
      return;
    }
    // Range select: Shift+drag anywhere on lanes, or Move-tool drag
    // starting on empty space.
    if (e.button === 0 && lane !== -1 &&
        (e.shiftKey || (E.tool === 'select' &&
          E.state.findNote(yToTime(y), lane, Math.max(60, 14 / E.pxPerMs)) < 0))) {
      E.drag = {
        kind: 'select', startTime: yToTime(y), currentTime: yToTime(y),
        startLane: lane, currentLane: lane
      };
      return;
    }
    if (lane === -1) { seek(Math.max(0, yToTime(y))); return; }
    const tolerance = Math.max(60, 14 / E.pxPerMs);
    const hitIndex = E.state.findNote(yToTime(y), lane, tolerance);
    if (e.button === 2 || E.tool === 'erase') {
      if (hitIndex >= 0 && E.state.removeNoteAt(hitIndex)) {
        E.selectedIndex = -1; afterEdit();
      }
      return;
    }
    if (E.tool === 'select' || hitIndex >= 0) {
      E.selectedIndex = hitIndex;
      if (hitIndex >= 0) {
        const n = E.state.notes[hitIndex];
        E.drag = { kind: 'move', index: hitIndex, grabOffsetMs: yToTime(y) - n.time, moved: false };
      }
      draw();
      return;
    }
    E.drag = { kind: 'place', lane, startTime: time, currentTime: time };
  }
  function onPointerMove(e) {
    if (!E.drag || !E.map) return;
    const { x, y } = pointerPos(e);
    if (E.drag.kind === 'scrub') {
      E.drag.targetMs = Math.max(0, yToTime(y));
      if (E.playing) { E.viewTimeMs = E.drag.targetMs; updateTimeLabel(); draw(); }
      else seek(E.drag.targetMs);
    } else if (E.drag.kind === 'offset') {
      // Dragging down moves this section's bar lines later in the
      // song (its anchor grows); other sections are untouched.
      const deltaMs = Math.round((y - E.drag.startY) / E.pxPerMs);
      if (deltaMs !== 0 && !E.drag.historyPushed) {
        E.state.pushHistory(E.drag.prevTiming);
        E.drag.historyPushed = true;
      }
      E.drag.moved = deltaMs !== 0;
      const pts = points();
      let anchor = E.drag.startAnchor + deltaMs;
      const idx = E.drag.section;
      if (idx > 0) anchor = Math.max(pts[idx - 1].timeMs + 1, anchor);
      if (idx + 1 < pts.length) anchor = Math.min(pts[idx + 1].timeMs - 1, anchor);
      pts[idx].timeMs = anchor;
      E.state.setTimingLive({ timingPoints: pts });
      syncTimingToMap(false);
      if (sectionIndexAt(E.viewTimeMs) === idx) $('ed-offset').value = anchor;
      draw();
    } else if (E.drag.kind === 'select') {
      E.drag.currentTime = yToTime(y);
      const lane = xToLane(x);
      if (lane !== -1) E.drag.currentLane = lane;
      draw();
    } else if (E.drag.kind === 'place') {
      E.drag.currentTime = snap(yToTime(y));
      draw();
    } else if (E.drag.kind === 'move') {
      const lane = xToLane(x);
      if (lane === -1) return;
      const newTime = snap(yToTime(y) - E.drag.grabOffsetMs);
      const before = E.state.notes[E.drag.index];
      if (before && (before.time !== newTime || before.lane !== lane)) {
        if (E.state.moveNote(E.drag.index, newTime, lane)) {
          E.drag.moved = true;
          // Re-find the moved note (array re-sorted).
          E.drag.index = E.state.findNote(newTime, lane, 1);
          E.selectedIndex = E.drag.index;
          draw(); updateStats();
        }
      }
    }
  }
  function onPointerUp(e) {
    if (!E.drag || !E.map) return;
    const drag = E.drag;
    E.drag = null;
    canvas().style.cursor = '';
    if (drag.kind === 'scrub') {
      seek(drag.targetMs); // one preview restart at the drop point
    } else if (drag.kind === 'select') {
      const laneLo = Math.min(drag.startLane, drag.currentLane);
      const laneHi = Math.max(drag.startLane, drag.currentLane);
      const sel = editorModel().notesInRange(
        E.state.notes, drag.startTime, drag.currentTime)
        .filter(n => n.lane >= laneLo && n.lane <= laneHi);
      setSelection(sel);
      if (sel.length) {
        window.BF.toast(sel.length + ' notes selected — Ctrl+C copy, Ctrl+D duplicate to playhead, H mirror.');
      }
    } else if (drag.kind === 'offset') {
      if (drag.moved) {
        syncTimingToMap();
        updateStats(); scheduleAutosave(); restartPreviewForGrid();
        window.BF.toast('Section ' + (drag.section + 1) + ' grid at ' +
          points()[drag.section].timeMs + ' ms — Ctrl+Z to undo.');
      } else {
        // Plain click on waveform/gutter still seeks, as before.
        seek(Math.max(0, yToTime(pointerPos(e).y)));
      }
      draw();
    } else if (drag.kind === 'place') {
      const note = { time: drag.startTime, lane: drag.lane };
      if (drag.currentTime > drag.startTime + 40) note.endTime = drag.currentTime;
      if (E.state.addNote(note)) {
        // Hitsound preview: placing a note sounds like hitting it.
        window.BF.audio.ensureCtx();
        window.BF.audio.setHitsoundStyle(window.BF.state.settings.hitsoundStyle);
        window.BF.audio.setCustomHitsound(window.BF.state.settings.customHitsound);
        window.BF.audio.hitSound({ judgement: 'Perfect' });
        afterEdit();
      }
      else { window.BF.toast('That spot already has a note in this lane.'); draw(); }
    } else if (drag.kind === 'move' && drag.moved) {
      afterEdit();
    }
    void e;
  }
  function afterEdit() {
    E.map.notes = E.state.notes;
    // Selection keys may point at notes that moved/were removed.
    const alive = new Set(E.state.notes.map(noteKey));
    E.selection = new Set([...E.selection].filter(k => alive.has(k)));
    updateSelectionInfo();
    draw(); updateStats(); scheduleAutosave();
  }

  /* Test play from a song position; quitting/results return to the
   * editor at exactly this spot. */
  async function testPlayFrom(startAtMs) {
    const at = logic.clamp(Math.round(startAtMs) || 0, 0,
      Math.max(0, (E.map.durationMs || 0) - 500));
    E.returnViewMs = at;
    stopPreview(false);
    E.viewTimeMs = at;
    await save(true);
    window.BF.startGame(window.BF.parsers.cleanMap(E.map),
      { returnTo: 'editor', testPlay: true, startAtMs: at });
  }

  /* ---------- wiring ---------- */
  function init() {
    const cv = canvas();
    cv.addEventListener('pointerdown', onPointerDown);
    cv.addEventListener('pointermove', onPointerMove);
    cv.addEventListener('pointerup', onPointerUp);
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      if (!E.map) return;
      seek(E.viewTimeMs + (e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 2000 : 250));
    }, { passive: false });

    document.querySelectorAll('.tool').forEach(btn => {
      btn.onclick = () => {
        E.tool = btn.dataset.tool;
        document.querySelectorAll('.tool').forEach(b => b.classList.toggle('active', b === btn));
      };
    });
    $('ed-zoom').value = String(sliderFromZoom(E.pxPerMs));
    $('ed-zoom').oninput = e => { E.pxPerMs = zoomFromSlider(Number(e.target.value)); draw(); };
    document.querySelectorAll('[data-fit-bars]').forEach(btn => {
      btn.onclick = () => fitBars(Number(btn.dataset.fitBars));
    });
    $('ed-scrub').addEventListener('input', e => {
      if (E.map && E.map.durationMs) {
        seek(Number(e.target.value) / 1000 * E.map.durationMs);
      }
    });
    $('ed-seek-go').onclick = seekFromInput;
    $('ed-seek-time').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); seekFromInput(); e.target.blur(); }
    });
    $('ed-flip-halfbeat').onclick = flipHalfBeat;
    $('ed-snap').onchange = draw;
    $('ed-snap-mode').onchange = e => {
      const st = window.BF.state.settings;
      st.editorSnapMode = e.target.value;
      const div = $('ed-snap');
      if (st.editorSnapMode === 'triplet' && !['3', '6'].includes(div.value)) div.value = '3';
      if (st.editorSnapMode === 'swing' && !['2', '4', '8'].includes(div.value)) div.value = '4';
      applySnapUi();
      if (window.BF.saveDataSoon) window.BF.saveDataSoon();
      window.BF.toast('Snap grid: ' + st.editorSnapMode +
        (st.editorSnapMode === 'swing' ? ' ' + Math.round(st.editorSwing * 100) + '%' : ''));
      draw();
    };
    $('ed-swing').oninput = e => {
      const st = window.BF.state.settings;
      st.editorSwing = logic.clamp(Number(e.target.value) / 100, 0.5, 0.75);
      $('ed-swing-val').textContent = e.target.value + '%';
      draw();
    };
    $('ed-swing').onchange = () => { if (window.BF.saveDataSoon) window.BF.saveDataSoon(); };
    $('ed-add-sv').onclick = () => addSvPoint();
    applySnapUi();
    $('ed-undo').onclick = () => { if (E.state.undo()) { E.selectedIndex = -1; syncTimingToMap(); afterEdit(); restartPreviewForGrid(); } };
    $('ed-redo').onclick = () => { if (E.state.redo()) { E.selectedIndex = -1; syncTimingToMap(); afterEdit(); restartPreviewForGrid(); } };
    document.querySelectorAll('[data-nudge]').forEach(btn => {
      btn.onclick = () => nudgeOffset(Number(btn.dataset.nudge));
    });
    $('ed-set-firstbeat').onclick = setFirstBeatHere;
    $('ed-autodetect').onclick = autoDetectOffset;
    $('ed-add-timing').onclick = () => addTimingPoint();
    $('ed-detect-tempo').onclick = detectTempoChanges;
    $('ed-copy').onclick = copySelection;
    $('ed-paste').onclick = pasteAtPlayhead;
    $('ed-duplicate-pattern').onclick = duplicateSelectionToPlayhead;
    $('ed-mirror').onclick = mirrorSelection;
    $('ed-flip-time').onclick = flipSelectionTime;
    $('ed-quantize').onclick = quantizeSelection;
    $('ed-delete-selection').onclick = deleteSelection;
    $('ed-loop-toggle').onclick = toggleLoop;
    $('ed-bookmark').onclick = addBookmark;
    $('ed-shortcuts').onclick = showShortcuts;
    $('ed-tap').onclick = tapBeat;
    $('ed-tap-apply').onclick = applyTaps;
    $('ed-tap-clear').onclick = () => { E.taps = []; updateTapInfo(); };
    $('ed-play').onclick = () => { if (E.playing) stopPreview(true); else startPreview(); draw(); };
    $('ed-stop').onclick = () => { stopPreview(false); seek(0); };
    $('ed-metronome').onchange = () => { if (E.playing) { stopPreview(true); startPreview(); } };
    $('ed-rate').onchange = () => { if (E.playing) { stopPreview(true); startPreview(); } };

    const formIds = ['ed-title', 'ed-artist', 'ed-creator', 'ed-diffname', 'ed-genre',
      'ed-bpm', 'ed-offset', 'ed-tags', 'ed-accent'];
    for (const id of formIds) {
      if (id === 'ed-bpm' || id === 'ed-offset') {
        $(id).addEventListener('focus', () => {
          E.formTimingBefore = { timingPoints: points() };
        });
        $(id).addEventListener('change', () => {
          readForm();
          const prev = E.formTimingBefore;
          E.formTimingBefore = null;
          if (prev && JSON.stringify(prev.timingPoints) !== JSON.stringify(points())) {
            E.state.pushHistory(prev);
            syncTimingToMap();
            updateStats(); restartPreviewForGrid();
          }
        });
      }
      $(id).addEventListener('input', () => { readForm(); draw(); scheduleAutosave(); });
      // Select-all on focus so numbers are easy to retype.
      $(id).addEventListener('focus', e => e.target.select && e.target.select());
    }
    $('ed-keys').onchange = e => {
      const keys = Number(e.target.value);
      const removed = E.state.notes.filter(n => n.lane >= keys).length;
      E.map.keys = keys;
      if (removed) {
        E.state.replaceAll(E.state.notes.filter(n => n.lane < keys));
        window.BF.toast(removed + ' notes outside ' + keys + 'K were removed (undo to restore).');
      }
      afterEdit();
    };

    const trackSel = $('ed-builtin-track');
    trackSel.innerHTML = '<option value="">Use tutorial track…</option>' +
      window.BF.tutorials.TUTORIAL_TRACKS.map(t =>
        '<option value="' + t.id + '">' + t.title + ' — ' + t.artist + ' (' + t.bpm + ' BPM)</option>').join('');
    trackSel.onchange = async () => {
      if (!trackSel.value) return;
      stopPreview(false);
      const track = window.BF.tutorials.trackById(trackSel.value);
      E.map.audio = { type: 'builtin', trackId: track.id };
      E.state.setTimingLive({ timingPoints: [{ timeMs: 0, bpm: track.bpm }] });
      syncTimingToMap();
      await loadAudio();
      draw(); scheduleAutosave();
    };

    $('ed-attach-audio').onclick = () => window.BF.pickAudioFile(async file => {
      try {
        stopPreview(false);
        E.map.audio = await window.BF.storage.storeFile('audio', file);
        // Fill in still-default metadata from the cleaned file name
        // ("IVE_-_XOXZ__SPOTISAVER.mp3" -> IVE / XOXZ).
        const meta = window.BF.fileImport.parseFileNameMeta(file.name);
        if (!E.map.title || /^(Untitled|My Comeback Stage)$/.test(E.map.title)) {
          E.map.title = meta.title;
        }
        if (!E.map.artist || E.map.artist === 'Unknown Artist') {
          E.map.artist = meta.artist;
        }
        fillForm();
        await loadAudio();
        if (!E.audioBuffer) throw new Error('That audio file could not be decoded by Chromium.');
        window.BF.toast('Song attached: ' + file.name + ' — hit ✨ Auto-detect BPM + beat, then chart it.');
        draw(); scheduleAutosave();
      } catch (err) { window.BF.toast('Attach failed: ' + err.message); }
    });
    $('ed-attach-bg').onclick = () => window.BF.pickBackgroundFile(async file => {
      try {
        E.map.background = await window.BF.storage.storeFile('background', file);
        window.BF.toast('Background image set for this stage.');
        scheduleAutosave();
      } catch (err) { window.BF.toast('Background failed: ' + err.message); }
    });
    $('ed-clear-bg').onclick = () => { E.map.background = null; scheduleAutosave(); };

    const sectionSel = $('ed-section-type');
    sectionSel.innerHTML = config.SECTION_TYPES.map(s => '<option>' + s + '</option>').join('');
    $('ed-add-section').onclick = () => {
      E.map.sections = E.map.sections || [];
      E.map.sections.push({ time: Math.round(E.viewTimeMs), label: sectionSel.value });
      E.map.sections.sort((a, b) => a.time - b.time);
      renderMarkers(); draw(); scheduleAutosave();
    };
    $('ed-add-lyric').onclick = () => {
      const text = $('ed-lyric-text').value.trim();
      if (!text) { window.BF.toast('Type a fanchant / lyric line first.'); return; }
      E.map.lyrics = E.map.lyrics || [];
      E.map.lyrics.push({ time: Math.round(E.viewTimeMs), text });
      E.map.lyrics.sort((a, b) => a.time - b.time);
      $('ed-lyric-text').value = '';
      renderMarkers(); draw(); scheduleAutosave();
    };

    $('ed-autochart').onclick = () => {
      readForm();
      if (!E.map.durationMs) { window.BF.toast('Attach a song first so auto-chart knows the length.'); return; }
      const notes = logic.autoChart({
        bpm: E.map.bpm, offsetMs: E.map.offsetMs, timingPoints: points(),
        durationMs: E.map.durationMs,
        keys: E.map.keys, density: Number($('ed-density').value),
        seed: logic.hashString(E.map.title + E.map.bpm)
      });
      E.state.replaceAll(notes);
      window.BF.toast('Auto-charted ' + notes.length + ' notes — now make it yours. (Undo restores your old chart.)');
      afterEdit();
    };

    $('ed-testplay').onclick = () => testPlayFrom(playheadMs());
    $('ed-testplay-start').onclick = () => testPlayFrom(0);
    $('ed-testplay-selection').onclick = () => {
      const sel = selectedNotes();
      if (!sel.length) {
        window.BF.toast('Select notes first (Shift+drag) — or Test play runs from the playhead.');
        return;
      }
      testPlayFrom(Math.min(...sel.map(n => n.time)));
    };
    $('ed-save').onclick = () => save(false);
    $('ed-duplicate').onclick = async () => {
      await save(true);
      const copy = window.BF.parsers.cleanMap(E.map);
      copy.id = logic.uid('map');
      copy.difficultyName = copy.difficultyName + ' (copy)';
      window.BF.state.customMaps.push(copy);
      await window.BF.saveData();
      window.BF.toast('Duplicated as a new difficulty: ' + copy.difficultyName);
    };
    $('ed-export').onclick = async () => {
      await save(true);
      const content = window.BF.parsers.serializeNative(E.map);
      const fileName = (E.map.title + ' [' + E.map.difficultyName + ']').replace(/[^\w\- ]+/g, '') + config.FILE_EXT;
      if (window.biasBeatAPI) {
        const saved = await window.biasBeatAPI.exportFile(fileName, content);
        if (saved) window.BF.toast('Exported to ' + saved);
      } else {
        const blob = new Blob([content], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = fileName; a.click();
        URL.revokeObjectURL(a.href);
      }
    };
    const exportTextFile = async (ext, content) => {
      const fileName = (E.map.title + ' [' + E.map.difficultyName + ']')
        .replace(/[^\w\- ]+/g, '') + ext;
      if (window.biasBeatAPI) {
        const saved = await window.biasBeatAPI.exportFile(fileName, content);
        if (saved) window.BF.toast('Exported to ' + saved);
      } else {
        const blob = new Blob([content], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = fileName; a.click();
        URL.revokeObjectURL(a.href);
      }
    };
    $('ed-export-osu').onclick = async () => {
      await save(true);
      exportTextFile('.osu', window.BF.parsers.serializeOsu(E.map));
    };
    $('ed-export-qua').onclick = async () => {
      await save(true);
      exportTextFile('.qua', window.BF.parsers.serializeQua(E.map));
    };
    $('ed-export-package').onclick = async () => {
      await save(true);
      try { await window.BF.exportPackage(window.BF.parsers.cleanMap(E.map)); }
      catch (e) { window.BF.toast('Package export failed: ' + e.message); }
    };
    $('ed-delete').onclick = async () => {
      const ok = await window.BF.confirmModal('Delete this map?',
        '"' + E.map.title + ' [' + E.map.difficultyName + ']" will be removed from your stages.');
      if (!ok) return;
      window.BF.state.customMaps = window.BF.state.customMaps.filter(m => m.id !== E.map.id);
      await window.BF.saveData();
      window.BF.showScreen('stage');
      window.BF.renderSongList();
      window.BF.toast('Map deleted.');
    };

    window.addEventListener('keydown', e => {
      if (!document.getElementById('screen-editor').classList.contains('active')) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); if (E.playing) stopPreview(true); else startPreview(); }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) {
        e.preventDefault();
        if (E.state.undo()) { syncTimingToMap(); afterEdit(); restartPreviewForGrid(); }
      }
      else if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || (e.shiftKey && e.code === 'KeyZ'))) {
        e.preventDefault();
        if (E.state.redo()) { syncTimingToMap(); afterEdit(); restartPreviewForGrid(); }
      }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC') { e.preventDefault(); copySelection(); }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') { e.preventDefault(); pasteAtPlayhead(); }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') { e.preventDefault(); duplicateSelectionToPlayhead(); }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyB') { e.preventDefault(); addBookmark(); }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); save(false); }
      else if (e.code === 'KeyB') setFirstBeatHere();
      else if (e.code === 'KeyT') tapBeat();
      else if (e.code === 'KeyM') addTimingPoint();
      else if (e.code === 'KeyH') mirrorSelection();
      else if (e.code === 'KeyV') flipSelectionTime();
      else if (e.code === 'KeyQ') quantizeSelection();
      else if (e.code === 'KeyL') toggleLoop();
      else if (e.code === 'BracketLeft') jumpBookmark(-1);
      else if (e.code === 'BracketRight') jumpBookmark(1);
      else if (e.code === 'Slash' && e.shiftKey) showShortcuts();
      else if (e.code === 'Escape' && E.selection.size) setSelection([]);
      else if (e.code === 'Comma') nudgeOffset(e.shiftKey ? -10 : -1);
      else if (e.code === 'Period') nudgeOffset(e.shiftKey ? 10 : 1);
      else if (e.code === 'Delete' || e.code === 'Backspace') deleteSelection();
      else if (e.code === 'KeyG') {
        const sel = $('ed-snap');
        sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
        window.BF.toast('Snap 1/' + sel.value);
        draw();
      }
      else if (e.code === 'Digit1') document.querySelector('[data-tool="place"]').click();
      else if (e.code === 'Digit2') document.querySelector('[data-tool="select"]').click();
      else if (e.code === 'Digit3') document.querySelector('[data-tool="erase"]').click();
      else if (e.code === 'ArrowUp') { e.preventDefault(); seek(E.viewTimeMs + (e.shiftKey ? 2000 : 250)); }
      else if (e.code === 'ArrowDown') { e.preventDefault(); seek(E.viewTimeMs - (e.shiftKey ? 2000 : 250)); }
    });
    window.addEventListener('resize', draw);
  }

  window.BF = window.BF || {};
  window.BF.editor = {
    init, open, draw,
    stopPreview: () => stopPreview(false),
    onReturnFromTestPlay: () => {
      if (E.returnViewMs != null) {
        E.viewTimeMs = E.returnViewMs;
        E.returnViewMs = null;
        updateTimeLabel();
        syncTimingToMap();
      }
      draw(); updateStats();
    },
    currentMap: () => E.map,
    frameStats: () => previewLoop.stats(),
    _test: {
      state: () => E.state, seek, nudgeOffset, setFirstBeatHere,
      autoDetectOffset, flipHalfBeat, tapBeat, applyTaps,
      fitBars, seekFromInput, testPlayFrom, zoom: () => E.pxPerMs, playheadMs,
      addTimingPoint, removeTimingPoint, detectTempoChanges,
      addSvPoint, removeSvPoint, editSvPoint, svPoints, snapOpts,
      adminEditorFeatures, applySnapUi,
      points, snap,
      selection: () => [...E.selection],
      setSelectionNotes: notes => setSelection(notes),
      copySelection, pasteAtPlayhead, duplicateSelectionToPlayhead,
      mirrorSelection, quantizeSelection, toggleLoop,
      loop: () => Object.assign({}, E.loop),
      setTaps: taps => { E.taps = taps.slice(); updateTapInfo(); },
      setViewTime: ms => { E.viewTimeMs = ms; syncTimingToMap(); draw(); }
    }
  };
})();
