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
    taps: [], formTimingBefore: null
  };

  const $ = id => document.getElementById(id);
  function canvas() { return $('editor-canvas'); }

  function geometry() {
    const cv = canvas();
    const W = cv.clientWidth, H = cv.clientHeight;
    const keys = E.map.keys;
    const laneW = Math.min(keys === 7 ? 64 : 84, (W * 0.62) / keys);
    const fieldW = laneW * keys;
    const fieldX = (W - fieldW) / 2 - 40; // leave room for waveform strip
    const playheadY = H * 0.78;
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
  function snap(t) {
    return Math.max(0, Math.round(logic.snapTime(t, E.map.bpm, E.map.offsetMs, Number($('ed-snap').value))));
  }

  async function open(map) {
    stopPreview();
    E.map = map;
    E.state = window.BF.editorModel.createEditorState(map.notes,
      { bpm: map.bpm, offsetMs: map.offsetMs });
    E.viewTimeMs = 0;
    E.selectedIndex = -1;
    E.taps = [];
    fillForm();
    updateFirstBeatInfo();
    updateTapInfo();
    window.BF.showScreen('editor');
    await loadAudio();
    draw();
    updateStats();
    renderMarkers();
  }

  function fillForm() {
    $('ed-heading').textContent = 'Map Editor — ' + E.map.title;
    $('ed-title').value = E.map.title;
    $('ed-artist').value = E.map.artist;
    $('ed-creator').value = E.map.creator;
    $('ed-diffname').value = E.map.difficultyName;
    $('ed-genre').value = E.map.genre || config.GENRE_DEFAULT;
    $('ed-keys').value = String(E.map.keys);
    $('ed-bpm').value = E.map.bpm;
    $('ed-offset').value = E.map.offsetMs;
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
    E.map.bpm = logic.clamp(Number($('ed-bpm').value) || 120, 30, 300);
    E.map.offsetMs = Math.round(Number($('ed-offset').value) || 0);
    E.map.tags = $('ed-tags').value.split(',').map(s => s.trim()).filter(Boolean);
    E.map.accentTheme = $('ed-accent').value;
    E.map.notes = E.state.notes;
    $('ed-heading').textContent = 'Map Editor — ' + E.map.title;
    if (E.state) E.state.setTimingLive({ bpm: E.map.bpm, offsetMs: E.map.offsetMs });
    updateFirstBeatInfo();
  }

  /* ---------- first beat / offset tools ---------- */
  function updateFirstBeatInfo() {
    const el = $('ed-firstbeat-info');
    if (!el || !E.map) return;
    const beatMs = Math.round(60000 / E.map.bpm);
    const phase = logic.normalizeChartOffset(E.map.offsetMs, E.map.bpm);
    el.textContent = 'First beat at ' + phase + ' ms into the song' +
      ' (one beat = ' + beatMs + ' ms at ' + E.map.bpm + ' BPM' +
      (E.map.offsetMs !== phase ? ', raw offset ' + E.map.offsetMs + ' ms' : '') + ').';
  }
  function syncTimingToMap() {
    E.map.bpm = E.state.bpm;
    E.map.offsetMs = E.state.offsetMs;
    $('ed-bpm').value = E.map.bpm;
    $('ed-offset').value = E.map.offsetMs;
    updateFirstBeatInfo();
  }
  function restartPreviewForGrid() {
    // Metronome clicks are scheduled from offset/BPM at preview start,
    // so restart at the same position to hear the new grid alignment.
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
  function nudgeOffset(deltaMs) {
    readForm();
    applyTiming({ offsetMs: E.map.offsetMs + deltaMs },
      'First beat ' + (deltaMs > 0 ? '+' : '') + deltaMs + ' ms → ' +
      logic.normalizeChartOffset(E.map.offsetMs + deltaMs, E.map.bpm) + ' ms');
  }
  function setFirstBeatHere() {
    readForm();
    const at = Math.round(E.playing ? window.BF.audio.audiblePositionMs() : E.viewTimeMs);
    applyTiming({ offsetMs: at },
      'First beat set at playhead ' + logic.formatTime(at) +
      ' (' + logic.normalizeChartOffset(at, E.map.bpm) + ' ms phase)');
  }
  function autoDetectOffset() {
    readForm();
    if (!E.audioBuffer) {
      window.BF.toast('Attach the song file first — auto-detect listens to the audio.');
      return;
    }
    const buf = E.audioBuffer;
    const mono = new Float32Array(buf.length);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < buf.length; i++) mono[i] += data[i] / buf.numberOfChannels;
    }
    const result = logic.detectBeatPhase(mono, buf.sampleRate, E.map.bpm);
    if (!result) {
      window.BF.toast('Auto-detect could not find a clear beat grid — try Tap along.');
      return;
    }
    applyTiming({ offsetMs: result.offsetMs },
      'Auto-detect: first beat at ' + result.offsetMs + ' ms' +
      (result.confidence >= 2 ? ' (clear grid)' : ' (weak grid — check with metronome)'));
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
    const est = E.map && logic.offsetFromTaps(E.taps, E.map.bpm);
    if (!est) {
      info.textContent = 'Tap along: ' + E.taps.length + ' tap' + (E.taps.length === 1 ? '' : 's') +
        ' — keep tapping on each beat (need at least 4).';
      if (applyBtn) applyBtn.disabled = true;
      return;
    }
    info.textContent = 'Tap along: ' + est.taps + ' taps → first beat ' + est.offsetMs + ' ms' +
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
    const est = logic.offsetFromTaps(E.taps, E.map.bpm);
    if (!est) return;
    const next = { offsetMs: est.offsetMs };
    let msg = 'Tap along: first beat at ' + est.offsetMs + ' ms';
    if (est.consistent && est.bpm && Math.abs(est.bpm - E.map.bpm) > 0.05) {
      next.bpm = est.bpm;
      msg += ', BPM set to ' + est.bpm;
    }
    if (applyTiming(next, msg)) {
      E.taps = [];
      updateTapInfo();
    }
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
    $('ed-stats').textContent = notes.length + ' notes · ' + holds + ' holds · difficulty ' +
      diff.rating.toFixed(2) + ' (' + diff.nps.toFixed(2) + ' notes/sec)';
    $('ed-undo').disabled = !E.state.canUndo;
    $('ed-redo').disabled = !E.state.canRedo;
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
    updateTimeLabel();
    draw();
  }
  function updateTimeLabel() {
    if (!E.map) return;
    const t = E.viewTimeMs / 1000;
    $('ed-time').textContent = Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0') +
      ' / ' + logic.formatTime(E.map.durationMs || 0);
  }
  function seek(ms) {
    const wasPlaying = E.playing;
    if (wasPlaying) stopPreview(false);
    E.viewTimeMs = logic.clamp(ms, 0, Math.max(0, E.map.durationMs || 0));
    updateTimeLabel();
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

    // Lanes.
    for (let lane = 0; lane < g.keys; lane++) {
      const x = g.fieldX + lane * g.laneW;
      ctx.fillStyle = lane % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.02)';
      ctx.fillRect(x, 0, g.laneW, H);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.strokeRect(x + 0.5, -5, g.laneW - 1, H + 10);
    }

    // Beat / snap lines.
    const beatMs = 60000 / E.map.bpm;
    const divisor = Number($('ed-snap').value);
    const stepMs = beatMs / divisor;
    const tTop = yToTime(0), tBottom = yToTime(H);
    const firstStep = Math.floor((tBottom - E.map.offsetMs) / stepMs);
    const lastStep = Math.ceil((tTop - E.map.offsetMs) / stepMs);
    ctx.textAlign = 'right'; ctx.font = '11px Consolas, monospace';
    for (let s = firstStep; s <= lastStep; s++) {
      const t = E.map.offsetMs + s * stepMs;
      if (t < 0) continue;
      const y = timeToY(t);
      const isBar = ((s % (divisor * 4)) + divisor * 4) % (divisor * 4) === 0;
      const isBeat = ((s % divisor) + divisor) % divisor === 0;
      ctx.strokeStyle = isBar ? 'rgba(255,209,102,0.55)' : isBeat ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.moveTo(g.fieldX, y); ctx.lineTo(g.fieldX + g.fieldW, y); ctx.stroke();
      if (isBar) {
        ctx.fillStyle = 'rgba(255,209,102,0.85)';
        ctx.fillText('bar ' + (s / (divisor * 4) + 1), g.fieldX - 10, y + 4);
        // Draggable first-beat handle on every bar line (left gutter):
        // drag up/down to shift the whole grid, notes stay put.
        ctx.save();
        ctx.translate(g.fieldX - 84, y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = E.drag && E.drag.kind === 'offset' ? '#ffe29a' : '#ffd166';
        ctx.fillRect(-6, -6, 12, 12);
        ctx.restore();
      }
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
      ctx.fillText('♪ ' + l.text, g.fieldX + g.fieldW + 92, y + 4);
    }

    // Notes.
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
          x, y: tailY, w, h: 18, color, lane: n.lane, slot: 'holdTail'
        });
      } else if (headY < -30 || headY > H + 30) return;
      skinRender.drawNote(ctx, skin, {
        x, y: headY, w, h: 18, color, lane: n.lane,
        slot: n.endTime != null ? 'holdHead' : 'tap',
        glow: i === E.selectedIndex
      });
    });

    // Drag preview (hold being drawn).
    if (E.drag && E.drag.kind === 'place' && E.drag.currentTime > E.drag.startTime) {
      const x = g.fieldX + E.drag.lane * g.laneW + 4;
      const w = g.laneW - 8;
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x + w * 0.22, timeToY(E.drag.currentTime), w * 0.56,
        timeToY(E.drag.startTime) - timeToY(E.drag.currentTime));
    }

    // Playhead.
    ctx.strokeStyle = theme.accent; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(g.fieldX - 14, g.playheadY); ctx.lineTo(g.fieldX + g.fieldW + 14, g.playheadY); ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.moveTo(g.fieldX - 14, g.playheadY - 7); ctx.lineTo(g.fieldX - 2, g.playheadY); ctx.lineTo(g.fieldX - 14, g.playheadY + 7);
    ctx.fill();
  }
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, Math.abs(h) / 2);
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
    if (e.button === 0 && (onHandle || onWaveform || e.altKey)) {
      readForm();
      E.drag = {
        kind: 'offset', startY: y, startOffset: E.map.offsetMs,
        startViewTime: E.viewTimeMs, moved: false, historyPushed: false
      };
      canvas().style.cursor = 'ns-resize';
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
    if (E.drag.kind === 'offset') {
      // Dragging down moves bar lines later in the song (offset grows).
      const deltaMs = Math.round((y - E.drag.startY) / E.pxPerMs);
      if (deltaMs !== 0 && !E.drag.historyPushed) {
        E.state.pushHistory({ bpm: E.map.bpm, offsetMs: E.drag.startOffset });
        E.drag.historyPushed = true;
      }
      E.drag.moved = deltaMs !== 0;
      E.map.offsetMs = E.drag.startOffset + deltaMs;
      E.state.setTimingLive({ offsetMs: E.map.offsetMs });
      $('ed-offset').value = E.map.offsetMs;
      updateFirstBeatInfo();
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
    if (drag.kind === 'offset') {
      if (drag.moved) {
        updateStats(); scheduleAutosave(); restartPreviewForGrid();
        window.BF.toast('First beat at ' +
          logic.normalizeChartOffset(E.map.offsetMs, E.map.bpm) +
          ' ms — Ctrl+Z to undo.');
      } else {
        // Plain click on waveform/gutter still seeks, as before.
        seek(Math.max(0, yToTime(pointerPos(e).y)));
      }
      draw();
    } else if (drag.kind === 'place') {
      const note = { time: drag.startTime, lane: drag.lane };
      if (drag.currentTime > drag.startTime + 40) note.endTime = drag.currentTime;
      if (E.state.addNote(note)) afterEdit();
      else { window.BF.toast('That spot already has a note in this lane.'); draw(); }
    } else if (drag.kind === 'move' && drag.moved) {
      afterEdit();
    }
    void e;
  }
  function afterEdit() {
    E.map.notes = E.state.notes;
    draw(); updateStats(); scheduleAutosave();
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
    $('ed-zoom').oninput = e => { E.pxPerMs = Number(e.target.value); draw(); };
    $('ed-snap').onchange = draw;
    $('ed-undo').onclick = () => { if (E.state.undo()) { E.selectedIndex = -1; syncTimingToMap(); afterEdit(); restartPreviewForGrid(); } };
    $('ed-redo').onclick = () => { if (E.state.redo()) { E.selectedIndex = -1; syncTimingToMap(); afterEdit(); restartPreviewForGrid(); } };
    document.querySelectorAll('[data-nudge]').forEach(btn => {
      btn.onclick = () => nudgeOffset(Number(btn.dataset.nudge));
    });
    $('ed-set-firstbeat').onclick = setFirstBeatHere;
    $('ed-autodetect').onclick = autoDetectOffset;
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
          E.formTimingBefore = { bpm: E.map.bpm, offsetMs: E.map.offsetMs };
        });
        $(id).addEventListener('change', () => {
          readForm();
          const prev = E.formTimingBefore;
          E.formTimingBefore = null;
          if (prev && (prev.bpm !== E.map.bpm || prev.offsetMs !== E.map.offsetMs)) {
            E.state.pushHistory(prev);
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
      E.map.bpm = track.bpm;
      $('ed-bpm').value = track.bpm;
      await loadAudio();
      draw(); scheduleAutosave();
    };

    $('ed-attach-audio').onclick = () => window.BF.pickAudioFile(async file => {
      try {
        stopPreview(false);
        E.map.audio = await window.BF.storage.storeFile('audio', file);
        await loadAudio();
        if (!E.audioBuffer) throw new Error('That audio file could not be decoded by Chromium.');
        window.BF.toast('Song attached: ' + file.name + ' — now set BPM/offset and chart it.');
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
        bpm: E.map.bpm, offsetMs: E.map.offsetMs, durationMs: E.map.durationMs,
        keys: E.map.keys, density: Number($('ed-density').value),
        seed: logic.hashString(E.map.title + E.map.bpm)
      });
      E.state.replaceAll(notes);
      window.BF.toast('Auto-charted ' + notes.length + ' notes — now make it yours. (Undo restores your old chart.)');
      afterEdit();
    };

    $('ed-testplay').onclick = async () => {
      stopPreview(false);
      await save(true);
      window.BF.startGame(window.BF.parsers.cleanMap(E.map), { returnTo: 'editor', testPlay: true });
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
      else if (e.code === 'KeyB') setFirstBeatHere();
      else if (e.code === 'KeyT') tapBeat();
      else if (e.code === 'Comma') nudgeOffset(e.shiftKey ? -10 : -1);
      else if (e.code === 'Period') nudgeOffset(e.shiftKey ? 10 : 1);
      else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (E.selectedIndex >= 0 && E.state.removeNoteAt(E.selectedIndex)) { E.selectedIndex = -1; afterEdit(); }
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
    onReturnFromTestPlay: () => { draw(); updateStats(); },
    currentMap: () => E.map,
    frameStats: () => previewLoop.stats(),
    _test: {
      state: () => E.state, seek, nudgeOffset, setFirstBeatHere,
      autoDetectOffset, tapBeat, applyTaps,
      setTaps: taps => { E.taps = taps.slice(); updateTapInfo(); },
      setViewTime: ms => { E.viewTimeMs = ms; draw(); }
    }
  };
})();
