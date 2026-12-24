/* App shell: state, stage (song) select, settings, import flows,
 * results, modal/toast. Gameplay lives in game.js, editor in editor.js. */
(function () {
  'use strict';
  const logic = window.BF.logic;
  const config = window.BF.config;
  const $ = id => document.getElementById(id);

  const state = {
    settings: logic.mergeSettings(null),
    scores: {},       // mapId -> best result
    customMaps: [],
    tutorialDone: {}, // tutorialId -> true
    seenTutorialPrompt: false,
    maps: [],         // builtin + custom, rebuilt on render
    selectedId: null,
    previewTimer: null
  };
  window.BF.state = state;

  /* ---------- persistence ---------- */
  let saveTimer = null;
  async function saveData() {
    const payload = { settings: state.settings, scores: state.scores, customMaps: state.customMaps, tutorialDone: state.tutorialDone, seenTutorialPrompt: state.seenTutorialPrompt };
    try { await window.BF.storage.saveData(payload); }
    catch (e) { toast('Could not save: ' + e.message); }
  }
  function saveDataSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveData, 400); }
  window.BF.saveData = saveData;

  function recordScore(result) {
    const prev = state.scores[result.mapId];
    if (!prev || result.score > prev.score) state.scores[result.mapId] = result;
    saveDataSoon();
  }
  window.BF.recordScore = recordScore;

  /* ---------- screens / toast / modal ---------- */
  function showScreen(name) {
    stopPreview();
    if (name !== 'editor') window.BF.editor.stopPreview();
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    $('screen-' + name).classList.add('active');
    $('nav-stage').classList.toggle('active', name === 'stage' || name === 'results');
    $('nav-editor').classList.toggle('active', name === 'editor');
    $('nav-settings').classList.toggle('active', name === 'settings');
    $('topbar').style.display = name === 'game' ? 'none' : '';
    document.querySelectorAll('.screen').forEach(s => { s.style.height = name === 'game' ? '100vh' : ''; });
    if (name !== 'game' && window.BF.processQueuedImports) {
      setTimeout(() => window.BF.processQueuedImports(), 50);
    }
  }
  window.BF.showScreen = showScreen;

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
  }
  window.BF.toast = toast;

  function modal(title, bodyHtml, actions) {
    return new Promise(resolve => {
      $('modal-title').textContent = title;
      $('modal-body').innerHTML = bodyHtml;
      const box = $('modal-actions');
      box.innerHTML = '';
      for (const action of actions) {
        const btn = document.createElement('button');
        btn.className = 'btn' + (action.primary ? ' primary' : '');
        btn.textContent = action.label;
        btn.onclick = () => { $('modal').hidden = true; resolve(action.value); };
        box.appendChild(btn);
      }
      $('modal').hidden = false;
    });
  }
  window.BF.confirmModal = (title, body) => modal(title, '<p>' + escapeHtml(body) + '</p>',
    [{ label: 'Cancel', value: false }, { label: 'Yes, do it', value: true, primary: true }]);

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------- file pickers ---------- */
  let audioPickCb = null, bgPickCb = null;
  window.BF.pickAudioFile = cb => { audioPickCb = cb; $('file-audio').click(); };
  window.BF.pickBackgroundFile = cb => { bgPickCb = cb; $('file-bg').click(); };
  $('file-audio').addEventListener('change', e => {
    const f = e.target.files[0]; e.target.value = '';
    if (f && audioPickCb) audioPickCb(f);
  });
  $('file-bg').addEventListener('change', e => {
    const f = e.target.files[0]; e.target.value = '';
    if (f && bgPickCb) bgPickCb(f);
  });

  /* ---------- maps ---------- */
  function allMaps() {
    return window.BF.tutorials.tutorialMaps()
      .concat(window.BF.tracks.builtinMaps())
      .concat(state.customMaps.map(m => window.BF.parsers.cleanMap(m)));
  }
  function isTutorial(map) { return !!(map && map.source === 'tutorial'); }
  function trackFor(map) {
    const id = map && map.audio && map.audio.trackId;
    return window.BF.tutorials.trackById(id) || window.BF.tracks.trackById(id);
  }
  window.BF.trackFor = trackFor;
  function difficultyLabel(map) {
    const rating = logic.difficulty(map).rating;
    const idx = rating < 1.6 ? 0 : rating < 2.8 ? 1 : rating < 4.2 ? 2 : rating < 7.5 ? 3 : 4;
    return { rating, label: config.DIFFICULTY_LABELS[idx] };
  }
  function coverStyle(map) {
    const hue = map.hue != null ? map.hue : (logic.hashString(map.title) % 360);
    return 'background:linear-gradient(135deg,hsl(' + hue + ',85%,55%),hsl(' + ((hue + 70) % 360) + ',85%,45%))';
  }
  function coverLetter(map) { return escapeHtml((map.title || '?').trim().charAt(0).toUpperCase()); }

  function renderSongList() {
    state.maps = allMaps();
    const query = $('search').value.trim().toLowerCase();
    const keyFilter = $('filter-keys').value;
    const sourceFilter = $('filter-source').value;
    const sortBy = $('sort-by').value;
    let maps = state.maps.filter(m => {
      if (keyFilter !== 'all' && m.keys !== Number(keyFilter)) return false;
      if (sourceFilter === 'builtin' && m.source !== 'builtin') return false;
      if (sourceFilter === 'tutorial' && m.source !== 'tutorial') return false;
      if (sourceFilter === 'custom' && m.source !== 'custom') return false;
      if (query) {
        const hay = (m.title + ' ' + m.artist + ' ' + m.creator + ' ' + (m.tags || []).join(' ')).toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    maps.sort((a, b) => {
      const pin = (isTutorial(a) ? 0 : 1) - (isTutorial(b) ? 0 : 1);
      if (pin) return pin;
      if (isTutorial(a) && isTutorial(b)) return a.tutorialOrder - b.tutorialOrder;
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'bpm') return a.bpm - b.bpm;
      if (sortBy === 'best') return ((state.scores[b.id] || {}).score || 0) - ((state.scores[a.id] || {}).score || 0);
      return logic.difficulty(a).rating - logic.difficulty(b).rating;
    });
    const list = $('song-list');
    list.innerHTML = '';
    $('song-empty').hidden = maps.length > 0;
    if (!maps.find(m => m.id === state.selectedId)) state.selectedId = maps.length ? maps[0].id : null;
    for (const map of maps) {
      const diff = difficultyLabel(map);
      const best = state.scores[map.id];
      const card = document.createElement('div');
      card.className = 'song-card' + (map.id === state.selectedId ? ' selected' : '');
      card.innerHTML =
        '<div class="song-cover" style="' + coverStyle(map) + '">' + coverLetter(map) + '</div>' +
        '<div><div class="song-title">' + escapeHtml(map.title) + '</div>' +
        '<div class="song-meta">' + escapeHtml(map.artist) + ' · mapped by ' + escapeHtml(map.creator) + '</div>' +
        '<div class="song-badges">' +
        '<span class="badge diff">' + escapeHtml(map.difficultyName) + ' · ' + diff.rating.toFixed(2) + '</span>' +
        '<span class="badge">' + diff.label + '</span>' +
        '<span class="badge">' + map.keys + 'K</span>' +
        '<span class="badge">' + Math.round(map.bpm) + ' BPM</span>' +
        '<span class="badge">' + logic.formatTime(map.durationMs) + '</span>' +
        (map.source === 'tutorial'
          ? '<span class="badge mine">🎓 Tutorial</span>' +
            (state.tutorialDone[map.id] ? '<span class="badge">✓ Completed</span>' : '')
          : map.source === 'builtin' ? '<span class="badge">Built-in stage</span>'
            : '<span class="badge mine">My map</span>') +
        '</div></div>' +
        '<div class="song-best">' + (best
          ? '<div class="grade">' + best.grade + '</div>' + best.accuracy.toFixed(2) + '%'
          : 'No score yet') + '</div>';
      card.onclick = () => { state.selectedId = map.id; renderSongList(); preview(map); };
      card.ondblclick = () => startGame(map, {});
      list.appendChild(card);
    }
    renderDetail();
    updateKeysHint();
  }
  window.BF.renderSongList = renderSongList;

  function selectedMap() { return state.maps.find(m => m.id === state.selectedId) || null; }

  function renderDetail() {
    const map = selectedMap();
    const el = $('detail-card');
    if (!map) { el.innerHTML = '<p class="hint">No stage selected.</p>'; return; }
    const diff = difficultyLabel(map);
    const best = state.scores[map.id];
    el.innerHTML =
      '<div class="detail-cover" style="' + coverStyle(map) + '">' + coverLetter(map) + '</div>' +
      '<h2>' + escapeHtml(map.title) + '</h2>' +
      '<div class="song-meta">' + escapeHtml(map.artist) + ' · ' + escapeHtml(map.genre || 'K-Pop') + '</div>' +
      '<div class="detail-stats">' +
      '<span>Difficulty <b>' + escapeHtml(map.difficultyName) + ' ' + diff.rating.toFixed(2) + '</b></span>' +
      '<span>Level <b>' + diff.label + '</b></span>' +
      '<span>Keys <b>' + map.keys + 'K</b></span>' +
      '<span>BPM <b>' + Math.round(map.bpm) + '</b></span>' +
      '<span>Length <b>' + logic.formatTime(map.durationMs) + '</b></span>' +
      '<span>Notes <b>' + map.notes.length + '</b></span>' +
      '<span>Mapper <b>' + escapeHtml(map.creator) + '</b></span>' +
      '<span>Best <b>' + (best ? best.grade + ' · ' + best.accuracy.toFixed(2) + '% · ' + best.score.toLocaleString() : '—') + '</b></span>' +
      '</div>' +
      '<button class="btn primary big play-btn" id="detail-play">▶ Take the stage</button>' +
      '<div class="btn-row wrap">' +
      '<button class="btn small" id="detail-preview">♪ Preview</button>' +
      (map.source === 'custom'
        ? '<button class="btn small" id="detail-edit">✏️ Edit map</button>' +
          '<button class="btn small" id="detail-export-package">📦 Export package…</button>' +
          '<button class="btn small" id="detail-duplicate">Duplicate</button>' +
          '<button class="btn small danger" id="detail-delete">Delete</button>'
        : '<button class="btn small" id="detail-remix">✏️ Remix in editor</button>') +
      '</div>' +
      (map.source === 'tutorial'
        ? '<p class="hint">Guided lesson with on-screen prompts — no-fail is on, ' +
          'so just learn the ropes. ' +
          (state.tutorialDone[map.id] ? '✓ Completed — replay any time.' : 'Finish it to earn the checkmark.') + '</p>'
        : '<p class="hint">Double-click a stage to play instantly.</p>');
    $('detail-play').onclick = () => startGame(map, {});
    $('detail-preview').onclick = () => preview(map);
    const editBtn = $('detail-edit');
    if (editBtn) editBtn.onclick = () => window.BF.editor.open(window.BF.parsers.cleanMap(map));
    const remixBtn = $('detail-remix');
    if (remixBtn) remixBtn.onclick = () => {
      const copy = window.BF.parsers.cleanMap(map);
      copy.id = logic.uid('map');
      copy.source = 'custom';
      delete copy.tutorial; delete copy.tutorialOrder; delete copy.prompts;
      copy.difficultyName = copy.difficultyName + ' (my remix)';
      window.BF.editor.open(copy);
      toast('Remixing into your own copy — the default stage stays unchanged.');
    };
    const exportPkgBtn = $('detail-export-package');
    if (exportPkgBtn) exportPkgBtn.onclick = async () => {
      try { await exportPackage(map); }
      catch (e) { toast('Package export failed: ' + e.message); }
    };
    const dupBtn = $('detail-duplicate');
    if (dupBtn) dupBtn.onclick = async () => {
      const copy = window.BF.parsers.cleanMap(map);
      copy.id = logic.uid('map');
      copy.difficultyName = copy.difficultyName + ' (copy)';
      state.customMaps.push(copy);
      await saveData();
      state.selectedId = copy.id;
      renderSongList();
    };
    const delBtn = $('detail-delete');
    if (delBtn) delBtn.onclick = async () => {
      const ok = await window.BF.confirmModal('Delete this map?',
        '"' + map.title + ' [' + map.difficultyName + ']" will be removed.');
      if (!ok) return;
      state.customMaps = state.customMaps.filter(m => m.id !== map.id);
      await saveData();
      renderSongList();
    };
  }

  function updateKeysHint() {
    const map = selectedMap();
    const binds = map && map.keys === 7 ? state.settings.keybinds7 : state.settings.keybinds4;
    $('keys-hint').textContent = binds.map(window.BF.game.keyLabel).join(' ');
  }

  /* ---------- preview ---------- */
  async function preview(map) {
    stopPreview();
    try {
      window.BF.audio.ensureCtx();
      window.BF.audio.setVolumes(state.settings.musicVolume, state.settings.sfxVolume);
      const startFrom = Math.min(30000, (map.durationMs || 60000) * 0.35);
      if (map.audio && map.audio.type === 'file') {
        const bytes = await window.BF.storage.readFileBytes('audio', map.audio);
        const buffer = await window.BF.audio.decode(bytes);
        window.BF.audio.playBuffer(buffer, { startFromMs: startFrom, bpm: map.bpm, offsetMs: map.offsetMs });
      } else {
        window.BF.audio.playProcedural(trackFor(map),
          { startFromMs: startFrom, bpm: map.bpm, offsetMs: map.offsetMs });
      }
      state.previewTimer = setTimeout(stopPreview, 12000);
    } catch (e) { /* preview is best-effort */ }
  }
  function stopPreview() {
    clearTimeout(state.previewTimer);
    if (!window.BF.game.isRunning()) window.BF.audio.stop();
  }

  /* ---------- export as packaged mapset (.biasbeatset) ---------- */
  async function exportPackage(map) {
    let audio = null;
    if (map.audio && map.audio.type === 'file' && (map.audio.storedName || map.audio.dataUrl)) {
      const bytes = await window.BF.storage.readFileBytes('audio', map.audio);
      audio = { fileName: map.audio.fileName || 'song.mp3', bytes };
    }
    let background = null;
    if (map.background && (map.background.storedName || map.background.dataUrl)) {
      try {
        background = { fileName: map.background.fileName || 'background.png',
          bytes: await window.BF.storage.readFileBytes('background', map.background) };
      } catch (e) { background = null; }
    }
    const chartFile = (map.title + ' [' + map.difficultyName + ']')
      .replace(/[^\w\- ]+/g, '') + config.FILE_EXT;
    const zipBytes = window.BF.packages.buildBiasBeatSet({
      charts: [{ fileName: chartFile, text: window.BF.parsers.serializeNative(map) }],
      audio, background, title: map.title, artist: map.artist
    });
    const fileName = (map.artist + ' - ' + map.title).replace(/[^\w\- ]+/g, '') + '.biasbeatset';
    if (window.biasBeatAPI && window.biasBeatAPI.exportBinaryFile) {
      const saved = await window.biasBeatAPI.exportBinaryFile(fileName, zipBytes);
      if (saved) toast('Package exported to ' + saved +
        (audio ? ' (chart + song inside). Only share packages with music you have rights to share.' : ' (chart only — no song was attached).'));
      return saved;
    }
    const blob = new Blob([zipBytes], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fileName; a.click();
    URL.revokeObjectURL(a.href);
    return fileName;
  }
  window.BF.exportPackage = exportPackage;

  /* ---------- game / results ---------- */
  async function startGame(map, opts) {
    stopPreview();
    if (!map.notes.length) {
      toast('This stage has no notes yet — open it in the editor and chart it (or auto-chart).');
      return;
    }
    window.BF.game.start(map, opts || {});
  }
  window.BF.startGame = startGame;

  function showResults(result, fromEditor) {
    showScreen('results');
    const finishedMap = allMaps().find(m => m.id === result.mapId);
    if (finishedMap && isTutorial(finishedMap) && !fromEditor) {
      state.tutorialDone = window.BF.tutorials.markComplete(state.tutorialDone, finishedMap.id);
      saveDataSoon();
    }
    const nextId = finishedMap && isTutorial(finishedMap)
      ? window.BF.tutorials.nextTutorialId(finishedMap.id) : null;
    const nextBtn = $('res-next-tutorial');
    nextBtn.hidden = !nextId || !!fromEditor;
    nextBtn.onclick = () => {
      const next = allMaps().find(m => m.id === nextId);
      if (next) { state.selectedId = next.id; startGame(next, {}); }
    };
    $('res-grade').textContent = result.grade;
    $('res-title').textContent = result.title;
    $('res-subtitle').textContent = result.artist + ' · ' + result.difficultyName +
      ' · ' + result.keys + 'K · ' + result.rate.toFixed(2) + 'x';
    const stats = [
      ['Score', result.score.toLocaleString()],
      ['Accuracy', result.accuracy.toFixed(2) + '%'],
      ['Max combo', result.maxCombo + 'x'],
      ['Marvelous', result.counts.Marvelous || 0],
      ['Perfect', result.counts.Perfect || 0],
      ['Great', result.counts.Great || 0],
      ['Good', result.counts.Good || 0],
      ['Bad', result.counts.Bad || 0],
      ['Miss', result.counts.Miss || 0]
    ];
    $('res-stats').innerHTML = stats.map(([k, v]) =>
      '<div class="res-stat"><div class="v">' + v + '</div><div class="k">' + k + '</div></div>').join('');
    $('res-editor').hidden = !fromEditor;
    drawErrorGraph(result.errors);
    $('res-retry').onclick = () => {
      const map = allMaps().find(m => m.id === result.mapId) || selectedMap();
      if (map) startGame(map, { returnTo: fromEditor ? 'editor' : 'stage', testPlay: fromEditor });
    };
    $('res-stage').onclick = () => { showScreen('stage'); renderSongList(); };
    $('res-editor').onclick = () => { showScreen('editor'); window.BF.editor.onReturnFromTestPlay(); };
  }
  window.BF.showResults = showResults;

  function drawErrorGraph(errors) {
    const cv = $('res-graph');
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    // Judgement bands.
    const bands = [[25, 'rgba(125,249,255,0.20)'], [50, 'rgba(255,209,102,0.16)'],
      [100, 'rgba(46,230,168,0.12)'], [200, 'rgba(255,56,96,0.10)']];
    for (const [ms, color] of bands.slice().reverse()) {
      const w = ms / 200 * (W / 2);
      ctx.fillStyle = color;
      ctx.fillRect(W / 2 - w, 0, w * 2, H);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '11px Consolas, monospace'; ctx.textAlign = 'center';
    ctx.fillText('-200', 24, H - 6); ctx.fillText('0', W / 2, H - 6); ctx.fillText('+200', W - 24, H - 6);
    errors.forEach((err, i) => {
      const x = W / 2 + logic.clamp(err, -200, 200) / 200 * (W / 2);
      const y = 12 + (i / Math.max(1, errors.length - 1)) * (H - 30);
      ctx.fillStyle = Math.abs(err) <= 50 ? '#2ee6a8' : Math.abs(err) <= 100 ? '#ffd166' : '#ff3860';
      ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    });
    if (errors.length) {
      const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
      ctx.fillStyle = '#fff'; ctx.font = '600 12px "Segoe UI", sans-serif';
      ctx.fillText('mean ' + (mean >= 0 ? '+' : '') + mean.toFixed(1) + 'ms', W / 2, 16);
    }
  }

  /* ---------- create / import flows ---------- */
  function newCustomMap(audioRef, fileName) {
    const titleGuess = fileName
      ? window.BF.fileImport.guessTitleFromFileName(fileName)
      : 'My Comeback Stage';
    return window.BF.parsers.cleanMap({
      id: logic.uid('map'),
      title: titleGuess || 'My Comeback Stage',
      artist: fileName ? window.BF.fileImport.guessArtistFromFileName(fileName) : 'Unknown Artist', creator: 'Clifton',
      difficultyName: 'Comeback', genre: config.GENRE_DEFAULT,
      tags: ['k-pop'], keys: 4, bpm: 120, offsetMs: 0, durationMs: 0,
      audio: audioRef || { type: 'builtin', trackId: window.BF.tracks.TRACKS[0].id },
      sections: [{ time: 0, label: 'Intro' }], lyrics: [], notes: [], source: 'custom'
    });
  }
  window.BF.newCustomMap = newCustomMap;

  async function mapKpopFlow() {
    const choice = await modal('🎤 Map a K-pop song',
      '<p>Bring your own song file (mp3 / ogg / wav / m4a) and chart it on the stage. ' +
      'The file is copied into the app so your map keeps working.</p>' +
      '<p class="hint">Tip: after attaching, set the BPM + offset, mark the Chorus section, ' +
      'then auto-chart for a first draft and refine it by hand.</p>',
      [{ label: 'Cancel', value: 'cancel' },
       { label: 'Start from a built-in track', value: 'builtin' },
       { label: 'Choose my song file…', value: 'file', primary: true }]);
    if (choice === 'builtin') {
      window.BF.editor.open(newCustomMap());
    } else if (choice === 'file') {
      window.BF.pickAudioFile(async file => {
        try {
          const ref = await window.BF.storage.storeFile('audio', file);
          const map = newCustomMap(ref, file.name);
          await window.BF.editor.open(map);
          toast('Song attached. Set BPM/offset, then auto-chart or place notes.');
        } catch (e) { toast('Could not attach song: ' + e.message); }
      });
    }
  }

  /* ---------- unified import pipeline (dialog / OS-open / drag-drop) ----------
   * Items: {name, text?, bytes?, file?}. Everything is validated and
   * parsed before anything is committed, so a corrupt/unsupported/
   * oversized file aborts the whole batch with no partial imports.
   * Drops/opens during gameplay are queued until the stage ends. */
  const fileImport = window.BF.fileImport;
  let importing = false;
  const queuedImports = [];

  async function itemText(item) {
    if (item.text != null) return item.text;
    if (item.file) return item.file.text();
    if (item.bytes) return new TextDecoder().decode(item.bytes);
    throw new Error(item.name + ' has no readable content.');
  }
  async function itemBytes(item) {
    if (item.bytes) return item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
    if (item.file) return new Uint8Array(await item.file.arrayBuffer());
    throw new Error(item.name + ' has no readable content.');
  }

  function importFiles(items, opts) {
    opts = opts || {};
    if (window.BF.game && window.BF.game.isRunning()) {
      queuedImports.push({ items, opts });
      toast('Import queued — it will open when this stage ends.');
      return Promise.resolve({ ok: true, queued: true });
    }
    return runImport(items, opts);
  }
  window.BF.importFiles = importFiles;

  function processQueuedImports() {
    if (importing || !queuedImports.length) return;
    if (window.BF.game && window.BF.game.isRunning()) return;
    const next = queuedImports.shift();
    runImport(next.items, next.opts).then(() => processQueuedImports());
  }
  window.BF.processQueuedImports = processQueuedImports;

  async function runImport(items, opts) {
    if (importing) { queuedImports.push({ items, opts }); return { ok: true, queued: true }; }
    importing = true;
    try {
      return await doImport(items || [], opts || {});
    } catch (e) {
      toast('Import failed: ' + e.message);
      return { ok: false, error: e.message };
    } finally {
      importing = false;
      processQueuedImports();
    }
  }

  async function doImport(items, opts) {
    const fail = message => { toast('Import failed: ' + message); return { ok: false, error: message }; };
    if (opts.preErrors && opts.preErrors.length) return fail(opts.preErrors[0].error);
    if (!items.length) return fail('no files were provided.');

    // Classify + size-check everything up front.
    for (const item of items) {
      item.kind = fileImport.fileKind(item.name);
      const size = item.size != null ? item.size
        : item.file ? item.file.size
        : item.bytes ? item.bytes.length
        : item.text ? item.text.length : 0;
      item.size = size;
      if (item.kind === 'unsupported') {
        return fail(item.name + ' is not a beatmap (.biasbeat/.osu/.qua), map package (.biasbeatset/.osz/.qp) or song file (mp3/ogg/wav/m4a). Nothing was imported.');
      }
      const tooBig = fileImport.sizeError(item.name, size);
      if (tooBig) return fail(tooBig + ' Nothing was imported.');
    }

    // Expand map packages (.biasbeatset/.osz/.qp): charts + packaged
    // audio/background become ordinary import items, so the song
    // attaches automatically with no prompt — the osu! behaviour.
    const expanded = [];
    for (const item of items) {
      if (item.kind !== 'package') { expanded.push(item); continue; }
      let pkg;
      try {
        pkg = window.BF.packages.parsePackage(item.name, await itemBytes(item));
      } catch (e) { return fail(e.message + ' Nothing was imported.'); }
      for (const chart of pkg.charts) {
        expanded.push({ name: chart.name, kind: 'map', text: chart.text,
          size: chart.text.length, _background: pkg.background || null });
      }
      if (pkg.audio) {
        expanded.push({ name: pkg.audio.name, kind: 'audio',
          bytes: pkg.audio.bytes, size: pkg.audio.bytes.length });
      }
    }
    items = expanded;

    // Parse maps and decode-check audio before committing anything.
    for (const item of items) {
      if (item.kind === 'map') {
        try { item.map = window.BF.parsers.parseAnyMapFile(item.name, await itemText(item)); }
        catch (e) { return fail(item.name + ': ' + e.message + ' Nothing was imported.'); }
      } else {
        try {
          item._bytes = await itemBytes(item);
          const buffer = await window.BF.audio.decode(item._bytes);
          item.durationMs = Math.round(buffer.duration * 1000);
        } catch (e) {
          return fail(item.name + ' could not be decoded as audio. Nothing was imported.');
        }
      }
    }

    const { pairs, audioOnly } = fileImport.pairFiles(items);
    const audioRefCache = new Map();
    async function audioRefFor(audioItem) {
      if (!audioRefCache.has(audioItem)) {
        audioRefCache.set(audioItem,
          await window.BF.storage.storeBytes('audio', audioItem.name, audioItem._bytes));
      }
      return audioRefCache.get(audioItem);
    }
    async function makeAudioMap(audioItem) {
      const ref = await audioRefFor(audioItem);
      const map = newCustomMap(ref, audioItem.name);
      map.durationMs = audioItem.durationMs || 0;
      return window.BF.parsers.cleanMap(map);
    }

    if (!pairs.length) {
      // Song(s) alone: new custom map(s), first one opens in the editor.
      const created = [];
      for (const audioItem of audioOnly) created.push(await makeAudioMap(audioItem));
      state.customMaps.push(...created);
      await saveData();
      state.selectedId = created[0].id;
      await window.BF.editor.open(window.BF.parsers.cleanMap(created[0]));
      toast(created.length === 1
        ? 'Song imported — set the BPM, then auto-chart or place notes.'
        : created.length + ' songs imported — editing the first one.');
      return { ok: true, imported: created.length, mapIds: created.map(m => m.id) };
    }

    // Maps with no paired song: one prompt covers them all.
    const unpaired = pairs.filter(p => !p.audio);
    let promptAudioItem = null;
    let useBuiltin = false;
    if (unpaired.length) {
      const first = unpaired[0].map.map;
      const choice = await modal('Attach the song audio',
        '<p>Imported <b>' + escapeHtml(first.title) + '</b> [' + escapeHtml(first.difficultyName) + '] — ' +
        first.notes.length + ' notes, ' + first.keys + 'K, ' + Math.round(first.bpm) + ' BPM' +
        (unpaired.length > 1 ? ', plus ' + (unpaired.length - 1) + ' more map(s) without a song' : '') + '.</p>' +
        '<p>Map files don\'t contain the song itself. Attach your audio file' +
        (first.audio && first.audio.fileName ? ' (<b>' + escapeHtml(first.audio.fileName) + '</b>)' : '') +
        ', or preview over a built-in track.</p>',
        [{ label: 'Cancel import', value: 'cancel' },
         { label: 'Use built-in track', value: 'builtin' },
         { label: 'Attach my audio file…', value: 'file', primary: true }]);
      if (choice === 'cancel') {
        toast('Import cancelled — nothing was imported.');
        return { ok: false, cancelled: true };
      }
      if (choice === 'file') {
        const file = await new Promise(resolve => window.BF.pickAudioFile(resolve));
        promptAudioItem = { name: file.name, kind: 'audio', file };
        try {
          promptAudioItem._bytes = await itemBytes(promptAudioItem);
          const buffer = await window.BF.audio.decode(promptAudioItem._bytes);
          promptAudioItem.durationMs = Math.round(buffer.duration * 1000);
        } catch (e) {
          return fail(file.name + ' could not be decoded as audio. Nothing was imported.');
        }
      } else {
        useBuiltin = true;
      }
    }

    // Commit: store audio (once per file, shared across difficulties),
    // then add every map.
    const imported = [];
    for (const pair of pairs) {
      const map = pair.map.map;
      const audioItem = pair.audio || promptAudioItem;
      if (audioItem) {
        map.audio = await audioRefFor(audioItem);
        if (!map.durationMs && audioItem.durationMs) map.durationMs = audioItem.durationMs;
      } else if (useBuiltin) {
        map.audio = { type: 'builtin', trackId: window.BF.tracks.TRACKS[0].id };
      }
      map.source = 'custom';
      if (pair.map._background) {
        try {
          map.background = await window.BF.storage.storeBytes('background',
            pair.map._background.name, pair.map._background.bytes);
        } catch (e) { /* background is decorative; chart still imports */ }
      }
      imported.push(window.BF.parsers.cleanMap(map));
    }
    // Leftover songs become their own editable maps too.
    for (const audioItem of audioOnly) imported.push(await makeAudioMap(audioItem));

    state.customMaps.push(...imported);
    await saveData();
    state.selectedId = imported[0].id;
    showScreen('stage');
    renderSongList();
    toast(imported.length === 1
      ? 'Stage imported: ' + imported[0].title + ' — ready to play.'
      : imported.length + ' stages imported — ' + imported[0].title + ' is selected and ready.');
    return { ok: true, imported: imported.length, mapIds: imported.map(m => m.id) };
  }

  async function importMapFlow() {
    if (window.biasBeatAPI) {
      const picked = await window.biasBeatAPI.importFile();
      if (!picked) return;
      await importFiles(picked.files || [], { preErrors: picked.errors || [] });
    } else {
      const files = await new Promise(resolve => {
        const input = $('file-map');
        input.onchange = () => { resolve([...input.files]); input.value = ''; };
        input.click();
      });
      if (!files.length) return;
      await importFiles(files.map(file => ({ name: file.name, file })));
    }
  }

  /* ---------- drag & drop anywhere on the window ---------- */
  let dragDepth = 0;
  function showDropOverlay(show) { $('drop-overlay').hidden = !show; }
  window.BF.showDropOverlay = showDropOverlay;
  function bindDragDrop() {
    const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
    window.addEventListener('dragenter', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      showDropOverlay(true);
    });
    window.addEventListener('dragover', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      showDropOverlay(true);
    });
    window.addEventListener('dragleave', e => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 || !e.relatedTarget) { dragDepth = 0; showDropOverlay(false); }
    });
    window.addEventListener('drop', e => {
      e.preventDefault();
      dragDepth = 0;
      showDropOverlay(false);
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
      if (files.length) importFiles(files.map(file => ({ name: file.name, file })));
    });
  }

  /* ---------- auto-update UI ---------- */
  let lastUpdateState = null;
  function renderUpdateStatus(status) {
    if (!status) return;
    if (status.version) $('update-version').textContent = 'v' + status.version;
    $('update-status').textContent = status.message ||
      'Installed builds update themselves from GitHub Releases.';
    $('btn-install-update').hidden = status.state !== 'downloaded';
    $('btn-check-updates').disabled =
      status.state === 'checking' || status.state === 'downloading';
    if (status.state === 'downloaded' && lastUpdateState !== 'downloaded') {
      toast('Update ' + (status.newVersion || '') + ' downloaded — restart from Settings to install.');
    }
    lastUpdateState = status.state;
  }
  async function initUpdates() {
    $('update-version').textContent = 'v' + config.APP_VERSION;
    if (!window.biasBeatAPI) {
      renderUpdateStatus({ state: 'unavailable', version: config.APP_VERSION,
        message: 'Updates run in the installed Windows app.' });
      return;
    }
    try {
      const info = await window.biasBeatAPI.appInfo();
      if (info && info.version) $('update-version').textContent = 'v' + info.version;
      if (info && info.updateState) renderUpdateStatus(info.updateState);
    } catch (e) { /* version label already set */ }
    window.biasBeatAPI.onUpdateStatus(renderUpdateStatus);
    $('btn-check-updates').onclick = async () => {
      renderUpdateStatus({ state: 'checking', message: 'Checking for updates…' });
      renderUpdateStatus(await window.biasBeatAPI.checkForUpdates());
    };
    $('btn-install-update').onclick = () => window.biasBeatAPI.installUpdate();
  }

  /* ---------- settings UI ---------- */
  function applyAccent(skinId) {
    const theme = config.ACCENT_THEMES.find(t => t.id === skinId) || config.ACCENT_THEMES[0];
    document.documentElement.style.setProperty('--accent', theme.accent);
    document.documentElement.style.setProperty('--accent2', theme.accent2);
  }
  function renderSettings() {
    const s = state.settings;
    $('set-scroll').value = s.scrollSpeed;
    $('set-scroll-val').textContent = Number(s.scrollSpeed).toFixed(2) + 'x';
    $('set-offset').value = s.offsetMs;
    $('set-offset-val').textContent = s.offsetMs + 'ms';
    $('set-judgement-y').value = s.judgementY;
    $('set-bgdim').value = s.bgDim;
    $('set-music-vol').value = s.musicVolume;
    $('set-sfx-vol').value = s.sfxVolume;
    $('set-skin').value = s.skin;
    $('mod-rate').value = String(s.rate);
    $('mod-mirror').checked = !!s.mirror;
    $('mod-random').checked = !!s.random;
    $('mod-nofail').checked = !!s.noFail;
    renderKeybinds();
    applyAccent(s.skin);
  }
  function renderKeybinds() {
    for (const [id, binds] of [['keybinds4', state.settings.keybinds4], ['keybinds7', state.settings.keybinds7]]) {
      const box = $(id);
      box.innerHTML = '';
      binds.forEach((code, lane) => {
        const btn = document.createElement('button');
        btn.className = 'keybind';
        btn.textContent = window.BF.game.keyLabel(code);
        btn.title = 'Lane ' + (lane + 1) + ' — click, then press a key';
        btn.onclick = () => {
          btn.classList.add('listening');
          btn.textContent = '…';
          const handler = e => {
            e.preventDefault();
            window.removeEventListener('keydown', handler, true);
            if (e.code !== 'Escape') {
              binds[lane] = e.code;
              saveDataSoon();
              updateKeysHint();
            }
            renderKeybinds();
          };
          window.addEventListener('keydown', handler, true);
        };
        box.appendChild(btn);
      });
    }
  }
  function bindSettings() {
    const s = () => state.settings;
    $('set-scroll').oninput = e => { s().scrollSpeed = Number(e.target.value); renderSettingsLabels(); saveDataSoon(); };
    $('set-offset').oninput = e => { s().offsetMs = Number(e.target.value); renderSettingsLabels(); saveDataSoon(); };
    $('set-judgement-y').oninput = e => { s().judgementY = Number(e.target.value); saveDataSoon(); };
    $('set-bgdim').oninput = e => { s().bgDim = Number(e.target.value); saveDataSoon(); };
    $('set-music-vol').oninput = e => { s().musicVolume = Number(e.target.value); window.BF.audio.setVolumes(s().musicVolume, s().sfxVolume); saveDataSoon(); };
    $('set-sfx-vol').oninput = e => { s().sfxVolume = Number(e.target.value); window.BF.audio.setVolumes(s().musicVolume, s().sfxVolume); saveDataSoon(); };
    $('set-skin').innerHTML = config.ACCENT_THEMES.map(t =>
      '<option value="' + t.id + '">' + t.name + '</option>').join('');
    $('set-skin').onchange = e => { s().skin = e.target.value; applyAccent(s().skin); saveDataSoon(); };
    $('ed-accent').innerHTML = $('set-skin').innerHTML;
    $('btn-reset-keys').onclick = () => {
      s().keybinds4 = logic.DEFAULT_SETTINGS.keybinds4.slice();
      s().keybinds7 = logic.DEFAULT_SETTINGS.keybinds7.slice();
      renderKeybinds(); updateKeysHint(); saveDataSoon();
    };
    $('mod-rate').onchange = e => { s().rate = Number(e.target.value); saveDataSoon(); };
    $('mod-mirror').onchange = e => { s().mirror = e.target.checked; saveDataSoon(); };
    $('mod-random').onchange = e => { s().random = e.target.checked; saveDataSoon(); };
    $('mod-nofail').onchange = e => { s().noFail = e.target.checked; saveDataSoon(); };
  }
  function renderSettingsLabels() {
    $('set-scroll-val').textContent = Number(state.settings.scrollSpeed).toFixed(2) + 'x';
    $('set-offset-val').textContent = state.settings.offsetMs + 'ms';
  }

  /* ---------- help ---------- */
  async function helpModal() {
    await modal('How to play',
      '<p><b>Goal:</b> hit notes as they cross the receptors. Holds: keep the key down until the tail passes.</p>' +
      '<p><b>4K:</b> D F J K &nbsp;·&nbsp; <b>7K:</b> S D F Space J K L (remappable in Settings)</p>' +
      '<p><b>Judgements:</b> Marvelous ±25ms · Perfect ±50 · Great ±100 · Good ±150 · Bad ±200 · Miss beyond that.</p>' +
      '<p><b>During a stage:</b> Esc/P pause · ` quick restart · F11 fullscreen.</p>' +
      '<p><b>Mapping:</b> “Map a K-pop song” → attach your audio → set BPM/offset → mark sections ' +
      '(Intro/Verse/Chorus…), add fanchant lines, auto-chart a draft, then refine. ' +
      'Click = tap note, drag = hold, right-click = delete, Ctrl+Z = undo.</p>' +
      '<p><b>Import:</b> open a ' + config.FILE_EXT + ' / .osu / .qua beatmap, a ' +
      '.biasbeatset / .osz / .qp package (chart + song inside, like osu!), or a song file ' +
      'with Bias Beat, or drag files onto the window. Drop a map and its song together ' +
      'and they pair up automatically; a song on its own opens in the editor.</p>',
      [{ label: 'Let\'s go', value: true, primary: true }]);
  }

  /* ---------- init ---------- */
  async function init() {
    document.title = config.APP_NAME;
    $('app-name').textContent = config.APP_NAME;
    $('app-tagline').textContent = config.APP_TAGLINE;
    try {
      const saved = await window.BF.storage.loadData();
      if (saved) {
        state.settings = logic.mergeSettings(saved.settings);
        state.scores = saved.scores || {};
        state.customMaps = Array.isArray(saved.customMaps) ? saved.customMaps : [];
        state.tutorialDone = saved.tutorialDone && typeof saved.tutorialDone === 'object' ? saved.tutorialDone : {};
        state.seenTutorialPrompt = !!saved.seenTutorialPrompt;
      }
    } catch (e) { /* first run */ }

    window.BF.editor.init();
    bindSettings();
    renderSettings();
    renderSongList();

    $('nav-stage').onclick = () => { showScreen('stage'); renderSongList(); };
    $('nav-editor').onclick = () => {
      const map = selectedMap();
      if (map && map.source === 'custom') window.BF.editor.open(window.BF.parsers.cleanMap(map));
      else window.BF.editor.open(newCustomMap());
    };
    $('nav-settings').onclick = () => { renderSettings(); showScreen('settings'); };
    $('btn-help').onclick = helpModal;
    $('btn-fullscreen').onclick = toggleFullscreen;
    $('btn-map-kpop').onclick = mapKpopFlow;
    $('btn-import-map').onclick = importMapFlow;
    for (const id of ['search', 'filter-keys', 'filter-source', 'sort-by']) {
      $(id).addEventListener('input', renderSongList);
      $(id).addEventListener('change', renderSongList);
    }
    $('pause-resume').onclick = () => window.BF.game.resume();
    $('pause-restart').onclick = () => window.BF.game.restart();
    $('pause-quit').onclick = () => window.BF.game.quit();
    $('fail-retry').onclick = () => window.BF.game.restart();
    $('fail-quit').onclick = () => window.BF.game.quit();

    window.addEventListener('keydown', e => {
      if (e.code === 'F11') { e.preventDefault(); toggleFullscreen(); }
      // Prevent Space/arrows scrolling the page outside text fields.
      const tag = (e.target && e.target.tagName) || '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' &&
          ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        if (!window.BF.game.isRunning()) e.preventDefault();
      }
    });
    bindDragDrop();
    initUpdates();
    if (window.biasBeatAPI && window.biasBeatAPI.onOpenFiles) {
      window.biasBeatAPI.onOpenFiles(payload => {
        importFiles((payload && payload.files) || [],
          { preErrors: (payload && payload.errors) || [] });
      });
      // Tell main we can receive queued opened files now.
      window.biasBeatAPI.rendererReady();
    }
    window.BF.ready = true;
    maybeOfferTutorial();
  }
  async function maybeOfferTutorial() {
    const fresh = !state.seenTutorialPrompt &&
      !Object.keys(state.scores).length && !state.customMaps.length &&
      !window.BF.tutorials.completedCount(state.tutorialDone);
    if (!fresh) return;
    state.seenTutorialPrompt = true;
    saveDataSoon();
    const choice = await modal('New to Bias Beat? 🎓',
      '<p>Start with <b>Tutorial 1: First Steps</b> — a one-minute guided lesson ' +
      'with on-screen prompts and no-fail on. Two more short lessons cover holds, ' +
      'chords, streams and 7K.</p>',
      [{ label: 'Skip for now', value: 'skip' },
       { label: '▶ Start Tutorial 1', value: 'start', primary: true }]);
    if (choice === 'start') {
      const t1 = allMaps().find(m => m.id === 'tutorial-1');
      if (t1) { state.selectedId = t1.id; startGame(t1, {}); }
    }
  }
  window.BF.maybeOfferTutorial = maybeOfferTutorial;

  async function toggleFullscreen() {
    if (window.biasBeatAPI) await window.biasBeatAPI.toggleFullscreen();
    else if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
