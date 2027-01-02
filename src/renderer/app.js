/* App shell: state, stage (song) select, settings, import flows,
 * results, modal/toast. Gameplay lives in game.js, editor in editor.js. */
(function () {
  'use strict';
  const logic = window.BF.logic;
  const config = window.BF.config;
  const $ = id => document.getElementById(id);

  const state = {
    settings: logic.mergeSettings(null, config.APP_VERSION, config.ADMIN_BUILD),
    scores: {},       // mapId -> best result
    account: null,    // library account {username,isAdmin}; token NEVER here
    scoreQueue: [],   // pending leaderboard submissions (per account)
    submittedScores: {}, // queueKey -> best score server accepted
    favourites: [],   // beatmap set keys (see setKeyFor)
    customMaps: [],
    tutorialDone: {}, // tutorialId -> true
    seenTutorialPrompt: false,
    maps: [],         // tutorials + custom, rebuilt on render
    selectedId: null, // selected difficulty (map id)
    selectedSetKey: null,
    visibleSets: [],
    previewTimer: null,
    previewFadeTimer: null,
    previewUiTimer: null,
    previewToken: 0,
    previewInfo: null,
    previewStats: { decodes: 0, cacheHits: 0, preloads: 0,
      lastLatencyMs: null, lastDecodeMs: null, lastSource: null },
    skinPreviewKeys: 4,
    appliedFpsCap: 'display', // cap main.js launched Chromium with
    bgCache: {}
  };
  window.BF.state = state;

  /* ---------- persistence ---------- */
  let saveTimer = null;
  let saveDirty = false;
  // Map objects as of the last successful save/load/rescan. Map
  // mutations replace/push/filter objects (editor save swaps in a
  // cleaned copy), so an identity diff finds changed/deleted maps
  // in O(n) without touching notes. Settings/score saves then send
  // no maps at all — previously every save cloned, IPC'd, cleaned,
  // serialized and folder-scanned all ~145 maps (~140ms main +
  // ~50ms renderer) and the game felt laggy after 1.8.1.
  let savedMapRefs = null;
  function markMapsClean() { savedMapRefs = state.customMaps.slice(); }
  window.BF.markMapsClean = markMapsClean;
  async function saveData() {
    // Snapshot now: later mutations must not leak into this write,
    // and a newer change during the async save re-marks dirty.
    const mapRefsSnapshot = state.customMaps.slice();
    const payload = JSON.parse(JSON.stringify({
      settings: state.settings, scores: state.scores,
      account: state.account, scoreQueue: state.scoreQueue,
      submittedScores: state.submittedScores,
      favourites: state.favourites,
      tutorialDone: state.tutorialDone,
      seenTutorialPrompt: state.seenTutorialPrompt }));
    if (!window.BF.storage.isElectron || !savedMapRefs) {
      payload.customMaps = JSON.parse(JSON.stringify(state.customMaps));
    } else {
      const before = new Map(savedMapRefs.map(m => [m.id, m]));
      const currentIds = new Set();
      const changed = [];
      for (const m of state.customMaps) {
        currentIds.add(m.id);
        if (before.get(m.id) !== m) changed.push(m);
      }
      const deleted = savedMapRefs
        .filter(m => !currentIds.has(m.id)).map(m => m.id);
      if (changed.length) {
        payload.customMapsChanged =
          JSON.parse(JSON.stringify(changed));
      }
      if (deleted.length) payload.customMapsDeleted = deleted;
    }
    saveDirty = false;
    try {
      await window.BF.storage.saveData(payload);
      savedMapRefs = mapRefsSnapshot;
      return true;
    } catch (e) {
      saveDirty = true;
      toast('Could not save your settings/data: ' + e.message);
      return false;
    }
  }
  function saveDataSoon() {
    saveDirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveData, 300);
  }
  /* Flush any pending debounced save right now (close/quit/hide). */
  async function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (saveDirty) await saveData();
  }
  window.BF.saveData = saveData;
  window.BF.saveDataSoon = saveDataSoon;
  window.BF.flushSave = flushSave;
  // Main intercepts window close and asks us to flush before it
  // actually closes, so a setting changed a split-second before
  // quitting still lands on disk.
  if (window.biasBeatAPI && window.biasBeatAPI.onFlushSave) {
    window.biasBeatAPI.onFlushSave(async () => {
      try { await flushSave(); } finally {
        if (window.biasBeatAPI.flushSaveDone) window.biasBeatAPI.flushSaveDone();
      }
    });
  }
  window.addEventListener('beforeunload', () => { flushSave(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });

  function recordScore(result) {
    const prev = state.scores[result.mapId];
    // A modded/rate play never overwrites a standard best.
    result.isPersonalBest = logic.shouldReplaceBest(prev, result);
    if (result.isPersonalBest) state.scores[result.mapId] = result;
    autoBestCache = null;
    saveDataSoon();
    updateProfileCard();
  }
  window.BF.recordScore = recordScore;

  /* ---------- screens / toast / modal ---------- */
  function showScreen(name) {
    stopPreview();
    if (name !== 'editor') window.BF.editor.stopPreview();
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.body.dataset.screen = name;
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
  window.BF.modal = modal;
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


  /* ---------- Photocard Stage identity (v1.7) ---------- */
  function reduceMotionNow() {
    return !!(state.settings && state.settings.reduceMotion) ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function initials(map) {
    const words = String((map && map.title) || '?').trim().split(/\s+/).filter(Boolean);
    return escapeHtml(words.slice(0, 2).map(w => w.charAt(0).toUpperCase()).join('') || '?');
  }
  /* Album-colour tint: dominant saturated colour of the selected
   * map's background photo, lerped into --album/--album-soft so the
   * beams, photocard stack and glows follow the song. Gradient maps
   * tint from their hue. Cached per background; instant under
   * reduce-motion. */
  const tintCache = {};
  let tintAnim = null;
  let tintCurrent = [255, 79, 163];
  function hexToRgb(hex) {
    const m = String(hex).match(/^#([0-9a-f]{6})$/i);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function hslToRgb(h, sat, lig) {
    h = ((h % 360) + 360) % 360 / 360;
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const pp = 2 * lig - q;
    const f = t => {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return pp + (q - pp) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return pp + (q - pp) * (2 / 3 - t) * 6;
      return pp;
    };
    return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
  }
  function applyAlbumTint(rgb) {
    if (!rgb) return;
    const root = document.documentElement.style;
    const setVars = c => {
      root.setProperty('--album', 'rgb(' + c.join(',') + ')');
      root.setProperty('--album-soft', 'rgba(' + c.join(',') + ',0.45)');
      root.setProperty('--album-faint', 'rgba(' + c.join(',') + ',0.16)');
    };
    if (reduceMotionNow()) { tintCurrent = rgb.slice(); setVars(rgb); return; }
    cancelAnimationFrame(tintAnim);
    const from = tintCurrent.slice(), t0 = performance.now(), dur = 480;
    const step = now => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      tintCurrent = from.map((v, i) => Math.round(v + (rgb[i] - v) * e));
      setVars(tintCurrent);
      if (k < 1) tintAnim = requestAnimationFrame(step);
    };
    tintAnim = requestAnimationFrame(step);
  }
  function extractTintFromUrl(url, cacheKey) {
    if (tintCache[cacheKey]) { applyAlbumTint(tintCache[cacheKey]); return; }
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = 24; cv.height = 24;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, 24, 24);
        const data = cx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const R = data[i], G = data[i + 1], B = data[i + 2];
          const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
          const w = 0.25 + (mx - mn) / 255; // favour saturated pixels
          r += R * w; g += G * w; b += B * w; wsum += w;
        }
        let rgb = [r / wsum, g / wsum, b / wsum].map(v => Math.round(v));
        // Lift very dark/bright averages toward a vivid stage tint.
        const lum = (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) / 255;
        if (lum < 0.32) rgb = rgb.map(v => Math.min(255, Math.round(v * 1.7 + 24)));
        if (lum > 0.82) rgb = rgb.map(v => Math.round(v * 0.72));
        tintCache[cacheKey] = rgb;
        applyAlbumTint(rgb);
      } catch (e) { /* tint is decorative */ }
    };
    img.src = url;
  }
  function updateAlbumTint(map) {
    if (!map) return;
    const bg = map.background;
    if (bg && bg.dataUrl) { extractTintFromUrl(bg.dataUrl, 'data:' + map.id); return; }
    if (bg && bg.storedName && state.bgCache[bg.storedName]) {
      extractTintFromUrl(state.bgCache[bg.storedName], 'file:' + bg.storedName);
      return;
    }
    const hue = map.hue != null ? map.hue : (logic.hashString(map.title) % 360);
    applyAlbumTint(hslToRgb(hue, 0.85, 0.58));
  }
  /* ---------- favourites + bias pick ---------- */
  function isFavouriteSet(set) {
    return !!set && state.favourites.includes(set.key);
  }
  function chosenBias() { return logic.sanitizeBiasArtist(state.settings.biasArtist); }
  /* Best stage = highest performance value (difficulty rating x
   * accuracy^8, logic.performanceValue), NOT raw score — raw
   * score scales with note count, so Auto used to follow the
   * longest chart, not the best clear. Cached per render/score
   * change; difficultyOf is itself cached per map. */
  let autoBestCache = null;
  function autoBestStage() {
    if (autoBestCache) return autoBestCache;
    const maps = allMaps();
    const byId = new Map(maps.map(m => [m.id, m]));
    const entries = Object.values(state.scores || {}).map(score => {
      const map = byId.get(score.mapId) || null;
      return { score, map, rating: map ? difficultyOf(map).rating : null };
    });
    let best = logic.pickBestStage(entries);
    if (!best) {
      // Nothing rated (e.g. every best is an orphan whose map was
      // deleted): fall back to the artist of the most accurate
      // standard orphan so Auto still shows someone. Unrated
      // entries never beat a rated performance.
      const orphans = entries.filter(e => !e.map &&
        logic.isStandardScore(e.score) && e.score.artist)
        .sort((a, b) => (b.score.accuracy - a.score.accuracy) ||
          (b.score.score - a.score.score));
      if (orphans.length) best = Object.assign({}, orphans[0], { value: null, orphan: true });
    }
    autoBestCache = best || { score: null, map: null, rating: null, value: null };
    return autoBestCache;
  }
  window.BF.autoBestStage = autoBestStage;
  /* Chosen bias wins; with no pick, Auto follows the artist of
   * your best performance. '' when neither exists. */
  function effectiveBias() {
    const chosen = chosenBias();
    if (chosen) return chosen;
    const best = autoBestStage();
    return (best.score && best.score.artist) || '';
  }
  function isBiasMap(map) { return logic.isBiasArtist(map && map.artist, effectiveBias()); }
  function toggleFavouriteSet(set) {
    if (!set) return false;
    state.favourites = logic.toggleFavourite(state.favourites, set.key);
    saveDataSoon();
    const nowFav = isFavouriteSet(set);
    // Under the favourites filter/sort the list itself changes;
    // otherwise update hearts in place so selection/preview and
    // scroll position survive the toggle.
    const source = $('filter-source') && $('filter-source').value;
    const sort = $('sort-by') && $('sort-by').value;
    if (source === 'favourites' || sort === 'favourites') renderSongList();
    else { syncFavouriteUi(set); updateDailySpotlight(); updateProfileCard(); }
    toast(nowFav ? '♥ Added to favourites: ' + set.rep.title
      : 'Removed from favourites: ' + set.rep.title);
    return nowFav;
  }
  function syncFavouriteUi(set) {
    document.querySelectorAll('.song-card').forEach(card => {
      if (card.dataset.setKey !== set.key) return;
      const btn = card.querySelector('.fav-btn');
      if (btn) paintFavButton(btn, isFavouriteSet(set));
      card.classList.toggle('is-favourite', isFavouriteSet(set));
    });
    const detailBtn = $('detail-favourite');
    const sel = selectedSet();
    if (detailBtn && sel && sel.key === set.key) {
      paintFavButton(detailBtn, isFavouriteSet(set), true);
    }
  }
  function paintFavButton(btn, fav, labelled) {
    btn.classList.toggle('active', fav);
    btn.setAttribute('aria-pressed', fav ? 'true' : 'false');
    btn.title = fav ? 'Remove from favourites (F)' : 'Add to favourites (F)';
    btn.textContent = labelled
      ? (fav ? '♥ Favourited' : '♡ Favourite')
      : (fav ? '♥' : '♡');
  }
  function setBiasArtist(name) {
    state.settings.biasArtist = logic.sanitizeBiasArtist(name);
    saveDataSoon();
    renderBiasPicker();
    if (window.BF.leaderboardClient) window.BF.leaderboardClient.renderAccount();
    updateProfileCard();
    renderSongList();
    toast(state.settings.biasArtist
      ? '♥ Bias pick: ' + state.settings.biasArtist
      : 'Bias pick: auto (your best performance)');
  }
  window.BF.toggleFavouriteSet = toggleFavouriteSet;
  window.BF.setBiasArtist = setBiasArtist;
  window.BF.effectiveBias = effectiveBias;
  /* Bias picker (settings rail): artists from the player's binder,
   * most-charted first, plus Auto and a custom-text escape hatch
   * for a group they have not imported yet. */
  function renderBiasPicker() {
    const sel = $('bias-artist-select');
    if (!sel) return;
    const chosen = chosenBias();
    const options = logic.artistOptions(
      allMaps().filter(m => !isTutorial(m)));
    sel.innerHTML = '<option value="">Auto — best stage</option>' +
      options.map(o => '<option value="' + escapeHtml(o.name) + '">♥ ' +
        escapeHtml(o.name) + ' (' + o.count + ')</option>').join('');
    const match = options.find(o => logic.isBiasArtist(o.name, chosen));
    sel.value = match ? match.name : '';
    const custom = $('bias-artist-custom');
    if (custom && document.activeElement !== custom) {
      custom.value = chosen && !match ? chosen : '';
      custom.placeholder = chosen && match
        ? 'Different group…' : 'Type a group…';
    }
  }
  window.BF.renderBiasPicker = renderBiasPicker;

  /* Daily Spotlight: the LIBRARY's pick for today, fetched from
   * GET /api/daily-spotlight (same helper as the library homepage
   * hero) and matched to a local set. Favourites/bias/scores must
   * NEVER influence it — beta.33 bug: the pool was favourites-first,
   * so favouriting a song instantly made it the spotlight.
   * Offline fallback mirrors the library rotation formula
   * (ordinal(date) % N, logic.pickDailySpotlightSet) over the
   * local binder; it is fav/bias-independent too. */
  let librarySpotlight = null; // {date, beatmap:{id,title,artist,mapper_name}}
  let spotlightFetchInFlight = false;
  let spotlightNetworkOff = false; // smoke runs: no real library
  try {
    const cached = JSON.parse(localStorage.getItem('biasbeat-daily-spotlight') || 'null');
    if (cached && cached.beatmap && cached.beatmap.title) librarySpotlight = cached;
  } catch (e) { /* no cache */ }
  async function refreshLibrarySpotlight() {
    if (spotlightFetchInFlight || spotlightNetworkOff || typeof fetch !== 'function') return;
    spotlightFetchInFlight = true;
    try {
      const res = await fetch(config.LIBRARY_URL + '/api/daily-spotlight');
      if (!res.ok) return;
      const body = await res.json();
      if (body && body.beatmap && body.beatmap.title) {
        librarySpotlight = { date: body.date || null, beatmap: body.beatmap };
        try {
          localStorage.setItem('biasbeat-daily-spotlight',
            JSON.stringify(librarySpotlight));
        } catch (e) { /* cache is best-effort */ }
        updateDailySpotlight();
      }
    } catch (e) { /* offline: local rotation fallback stands */ }
    finally { spotlightFetchInFlight = false; }
  }
  window.BF.refreshLibrarySpotlight = refreshLibrarySpotlight;
  window.BF.setLibrarySpotlightForTest = pick => {
    librarySpotlight = pick; updateDailySpotlight();
  };
  function dailySpotlightSet() {
    const sets = groupSets(allMaps());
    if (librarySpotlight && librarySpotlight.beatmap) {
      const matched = logic.matchSpotlightSet(sets, librarySpotlight.beatmap);
      if (matched) return matched;
      // Library pick not installed locally: no local substitute.
      return null;
    }
    const day = new Date();
    return logic.pickDailySpotlightSet(
      sets, day.getFullYear(), day.getMonth() + 1, day.getDate());
  }
  function updateDailySpotlight() {
    const el = $('daily-title');
    const set = dailySpotlightSet();
    const libTitle = librarySpotlight && librarySpotlight.beatmap
      ? librarySpotlight.beatmap.title : null;
    if (el) el.textContent = set ? set.rep.title : (libTitle || '—');
    const tile = $('daily-spotlight');
    if (tile) tile.disabled = !set && !libTitle;
    return set;
  }

  /* Profile card: real numbers from saved bests — level from clears,
   * S-rank count, chosen bias (auto fallback), favourite count. */
  function updateProfileCard() {
    const sub = $('profile-sub');
    if (!sub) return;
    const accountName = state.account && state.account.username;
    const nameEl = $('profile-name');
    if (nameEl) nameEl.textContent = accountName || 'Cliftan';
    const avatarEl = document.querySelector('.profile-avatar');
    if (avatarEl) avatarEl.textContent =
      (accountName || 'Cliftan').trim().charAt(0).toUpperCase() || 'C';
    const bests = Object.values(state.scores || {});
    const sRanks = bests.filter(b => b.grade === 'S').length;
    const level = 1 + Math.floor(Math.sqrt(bests.length * 4));
    const bias = effectiveBias() || 'your pick';
    // Count only favourites/bias songs that still exist as sets.
    const maps = state.maps.length ? state.maps : allMaps();
    const setKeys = new Set();
    const biasKeys = new Set();
    for (const m of maps) {
      const k = setKeyFor(m);
      setKeys.add(k);
      if (isBiasMap(m)) biasKeys.add(k);
    }
    const favCount = state.favourites.filter(k => setKeys.has(k)).length;
    const biasCount = biasKeys.size;
    sub.textContent = 'LV ' + level + ' · S-rank ×' + sRanks +
      ' · ♥ bias: ' + bias + (favCount ? ' · ♥ ' + favCount + ' fav' : '');
    const pick = $('bias-pick-title');
    if (pick) pick.textContent = 'Bias pick: ' + bias +
      (chosenBias() ? '' : ' (auto)');
    const pickSub = $('bias-pick-sub');
    if (pickSub) {
      const parts = [];
      if (bests.length) parts.push(bests.length + ' stage' + (bests.length === 1 ? '' : 's') + ' cleared');
      if (favCount) parts.push('♥ ' + favCount + ' favourite' + (favCount === 1 ? '' : 's'));
      if (biasCount) parts.push(biasCount + ' bias song' + (biasCount === 1 ? '' : 's'));
      pickSub.textContent = parts.length ? parts.join(' · ') : 'Your stage, your pick';
    }
    const autoFrom = $('bias-auto-from');
    if (autoFrom) {
      const best = chosenBias() ? null : autoBestStage();
      if (best && best.score && best.map) {
        autoFrom.textContent = 'Auto from ' + best.score.title + ' · ' +
          best.score.difficultyName + ' ★' + best.rating.toFixed(2) +
          ' · ' + best.score.accuracy.toFixed(2) + '%';
        autoFrom.hidden = false;
      } else if (best && best.score && best.orphan) {
        autoFrom.textContent = 'Auto from ' + best.score.title +
          ' (map not in your library)';
        autoFrom.hidden = false;
      } else autoFrom.hidden = true;
    }
  }
  window.BF.updateProfileCard = updateProfileCard;

  /* ---------- maps ---------- */
  /* v1.7.3 launch fix: cleanMap() copies+sorts every note and
   * difficulty() rescans/sorts them again — doing that for the whole
   * binder on every list render was ~165ms of synchronous work with
   * Clifton's 78 maps, before covers even loaded. Cache both, keyed
   * by object identity + a notes fingerprint so edits invalidate. */
  const cleanCache = new WeakMap();
  function cleanCached(m) {
    const notes = m.notes || [];
    const hit = cleanCache.get(m);
    if (hit && hit.notes === m.notes && hit.len === notes.length &&
        hit.title === m.title && hit.artist === m.artist &&
        hit.difficultyName === m.difficultyName &&
        hit.background === m.background && hit.audio === m.audio &&
        hit.bpm === m.bpm && hit.durationMs === m.durationMs) return hit.clean;
    const clean = window.BF.parsers.cleanMap(m);
    cleanCache.set(m, { clean, notes: m.notes, len: notes.length,
      title: m.title, artist: m.artist, difficultyName: m.difficultyName,
      background: m.background, audio: m.audio, bpm: m.bpm,
      durationMs: m.durationMs });
    return clean;
  }
  const ratingCache = new WeakMap();
  function difficultyOf(map) {
    const notes = (map && map.notes) || [];
    const hit = ratingCache.get(map);
    if (hit && hit.notes === map.notes && hit.len === notes.length &&
        hit.first === (notes[0] && notes[0].time) &&
        hit.last === (notes[notes.length - 1] && notes[notes.length - 1].time)) {
      return hit.result;
    }
    const result = logic.difficulty(map);
    ratingCache.set(map, { notes: map.notes, len: notes.length,
      first: notes[0] && notes[0].time,
      last: notes[notes.length - 1] && notes[notes.length - 1].time, result });
    return result;
  }
  window.BF.difficultyOf = difficultyOf;
  let tutorialCache = null;
  function allMaps() {
    // Default stages are ONLY the 3 tutorials; everything else is
    // the player's own imported/created maps.
    if (!tutorialCache) tutorialCache = window.BF.tutorials.tutorialMaps();
    return tutorialCache.concat(state.customMaps.map(cleanCached));
  }
  function isTutorial(map) { return !!(map && map.source === 'tutorial'); }
  function trackFor(map) {
    const id = map && map.audio && map.audio.trackId;
    // Unknown/legacy track ids (e.g. remixes of removed built-ins)
    // fall back to Tutorial 1's music so the map still plays.
    return window.BF.tutorials.trackById(id) || window.BF.tutorials.TUTORIAL_TRACKS[0];
  }
  window.BF.trackFor = trackFor;
  function difficultyLabel(map) {
    const rating = difficultyOf(map).rating;
    const idx = rating < 1.6 ? 0 : rating < 2.8 ? 1 : rating < 4.2 ? 2 : rating < 7.5 ? 3 : 4;
    return { rating, label: config.DIFFICULTY_LABELS[idx] };
  }
  function coverStyle(map) {
    const hue = map.hue != null ? map.hue : (logic.hashString(map.title) % 360);
    return 'background:linear-gradient(135deg,hsl(' + hue + ',85%,55%),hsl(' + ((hue + 38) % 360) + ',85%,45%))';
  }
  function coverLetter(map) { return escapeHtml((map.title || '?').trim().charAt(0).toUpperCase()); }

  /* ---------- song select: grouped beatmap sets ---------- */
  function setKeyFor(map) { return logic.beatmapSetKey(map); }
  function groupSets(maps) {
    const byKey = new Map();
    for (const map of maps) {
      const key = setKeyFor(map);
      if (!byKey.has(key)) byKey.set(key, { key, maps: [] });
      byKey.get(key).maps.push(map);
    }
    const sets = [...byKey.values()];
    for (const set of sets) {
      set.maps.sort((a, b) => difficultyOf(a).rating - difficultyOf(b).rating ||
        a.difficultyName.localeCompare(b.difficultyName));
      set.rep = set.maps[0];
      set.minRating = difficultyOf(set.maps[0]).rating;
      set.maxRating = difficultyOf(set.maps[set.maps.length - 1]).rating;
      const bestEntry = logic.pickBestStage(set.maps
        .filter(m => state.scores[m.id])
        .map(m => ({ score: state.scores[m.id], map: m,
          rating: difficultyOf(m).rating })));
      if (bestEntry) {
        set.best = bestEntry.score;
        set.bestValue = bestEntry.value;
        set.bestMap = bestEntry.map;
      } else {
        // Only tutorial/modded bests: still show a grade on the
        // card (most accurate), but it carries no performance
        // value for sorting/auto-bias.
        set.best = set.maps.map(m => state.scores[m.id]).filter(Boolean)
          .sort((a, b) => b.accuracy - a.accuracy || b.score - a.score)[0] || null;
        set.bestValue = 0;
        set.bestMap = set.best
          ? set.maps.find(m => m.id === set.best.mapId) || null : null;
      }
    }
    return sets;
  }
  function selectedSet() {
    // Selected difficulty is the source of truth; the cached key can
    // lag after imports/results set selectedId directly.
    return state.visibleSets.find(s => s.maps.some(m => m.id === state.selectedId)) ||
      state.visibleSets.find(s => s.key === state.selectedSetKey) || null;
  }
  function diffChipsHtml(set) {
    return '<div class="song-diff-chips">' + set.maps.map(m =>
      '<button class="diff-chip' + (m.id === state.selectedId ? ' active' : '') +
      '" data-diff-id="' + escapeHtml(m.id) + '">' + escapeHtml(m.difficultyName) +
      ' \u2605' + difficultyOf(m).rating.toFixed(2) + '</button>').join('') + '</div>';
  }
  function bindDiffChips(card, set) {
    card.querySelectorAll('.diff-chip').forEach(chip => {
      chip.onclick = e => {
        e.stopPropagation();
        const diff = set.maps.find(m => m.id === chip.dataset.diffId);
        if (diff) selectDifficulty(diff, { previewDelay: 0 });
      };
      chip.ondblclick = e => e.stopPropagation();
    });
  }
  /* Selection-only UI update: toggle card classes/chips + detail,
   * instead of rebuilding the whole list (and every cover) on each
   * click/arrow press. Returns false if a full render is needed. */
  let lastSelectAt = 0;
  let detailDebounce = null;
  let detailPending = false;
  function tryUpdateSelectionUi() {
    const set = selectedSet();
    const cards = (shelfAnim.cards && shelfAnim.cards.length &&
      shelfAnim.cards[0].isConnected)
      ? shelfAnim.cards : [...document.querySelectorAll('.song-card')];
    if (!set || !cards.length || cards.length !== state.visibleSets.length) return false;
    const newCard = cards.find(c => c.dataset.setKey === set.key);
    if (!newCard) return false;
    const selIdx = state.visibleSets.indexOf(set);
    cards.forEach((card, idx) => {
      const isSel = card === newCard;
      card.classList.toggle('selected', isSel);
      for (let d = 0; d <= 4; d++) card.classList.toggle('dist-' + d, Math.min(Math.abs(idx - selIdx), 4) === d);
      card.style.zIndex = String(30 - Math.min(Math.abs(idx - selIdx), 10));
      // Charm chain lives on every toploader; the carousel fades
      // it in/out with distance-to-centre so it never pops.
      if (adminRedesign() && !(shelfAnim.charms && shelfAnim.charms[idx]) &&
          !card.querySelector('.charm-chain')) {
        card.insertAdjacentHTML('beforeend', '<span class="charm-chain" aria-hidden="true">' +
          '<i class="charm-link"></i><i class="charm-heart">♡</i>' +
          '<i class="charm-note">♪</i><i class="charm-bunny">🐰</i></span>');
      }
      card.setAttribute('aria-selected', isSel ? 'true' : 'false');
      const chips = card.querySelector('.song-diff-chips');
      if (chips && !isSel) chips.remove();
    });
    if (set.maps.length > 1 && !adminRedesign()) {
      const old = newCard.querySelector('.song-diff-chips');
      if (old) old.remove();
      const main = newCard.querySelector('.song-main');
      if (main) { main.insertAdjacentHTML('beforeend', diffChipsHtml(set)); bindDiffChips(newCard, set); }
    }
    // Don't rebuild detail/leaderboard/tint mid-flip (DOM rebuild
    // during the carousel animation is the jank source): debounce
    // 120ms and wait for the shelf spring to settle first.
    const nowMs = performance.now();
    if (adminRedesign()) {
      detailPending = true; // rendered on spring settle, timer is backup
      clearTimeout(detailDebounce);
      const renderWhenSettled = () => {
        if (shelfAnim.raf || shelfAnim.timer) {
          detailDebounce = setTimeout(renderWhenSettled, 60);
        } else renderDetail();
      };
      detailDebounce = setTimeout(renderWhenSettled, 120);
    } else if (nowMs - lastSelectAt < 150) {
      clearTimeout(detailDebounce);
      detailDebounce = setTimeout(() => { renderDetail(); }, 120);
    } else {
      renderDetail();
    }
    lastSelectAt = nowMs;
    // Bottom bar crossfades/slides with the flip instead of
    // swapping content in one frame.
    if (adminRedesign() && !shelfReducedMotion()) {
      const bar = document.querySelector('.stage-detail-column');
      if (bar && bar.animate) {
        const anim = bar.animate(
          [{ opacity: 0.45, transform: 'translateY(7px)' },
           { opacity: 1, transform: 'translateY(0)' }],
          { duration: 230, easing: 'cubic-bezier(.22,.9,.3,1)' });
        setTimeout(() => { try { anim.cancel(); } catch (e) {} }, 300);
      }
    }
    updateKeysHint();
    updateShelfDecor(state.visibleSets.length, selIdx);
    prefetchCoversAround(selIdx);
    return true;
  }
  /* Prefetch/decode covers ±3 around the selection so scrolling
   * never waits on a cover (placeholder gradient, no layout shift:
   * cover box is fixed-size). Priority-queued nearest-first. */
  function prefetchCoversAround(selIdx) {
    if (!adminRedesign()) return;
    // Cancel stale queued cover loads for songs scrolled past.
    const keep = new Set();
    for (let i = selIdx - 3; i <= selIdx + 3; i++) {
      if (state.visibleSets[i]) keep.add(state.visibleSets[i].rep.id);
    }
    for (let i = coverQueue.length - 1; i >= 0; i--) {
      if (!keep.has(coverQueue[i].map.id)) coverQueue.splice(i, 1);
    }
    const cards = document.querySelectorAll('.song-card');
    for (let d = 3; d >= 0; d--) {
      for (const i of (d === 0 ? [selIdx] : [selIdx - d, selIdx + d])) {
        const set = state.visibleSets[i];
        const card = cards[i];
        if (!set || !card) continue;
        const cover = card.querySelector('.song-cover');
        if (cover && !cover.classList.contains('has-bg')) {
          queueCover(cover, set.rep, true);
        }
      }
    }
  }
  window.BF.prefetchCoversAround = prefetchCoversAround;
  function selectDifficulty(map, opts) {
    if (!map) return;
    opts = opts || {};
    state.selectedId = map.id;
    state.selectedSetKey = setKeyFor(map);
    if (!tryUpdateSelectionUi()) renderSongList();
    if (opts.preview !== false) schedulePreview(map, opts.previewDelay);
    scrollSelectedIntoView();
  }
  function selectSet(set, opts) {
    if (!set) return;
    const keep = set.maps.find(m => m.id === state.selectedId);
    selectDifficulty(keep || set.maps[0], opts);
  }
  /* ---- Toploader Shelf carousel motion (admin redesign) ----
   * Continuous fractional position springs to the selected index;
   * every frame the row scrolls to the interpolated centre and
   * each nearby card's scale/opacity/lift/rotation/charm is
   * interpolated from its distance to centre. All cards share one
   * layout size (selected = transform only), so nothing reflows
   * or pops mid-flip. Rapid wheel/arrow/tap input retargets the
   * spring from the current fractional position + velocity — no
   * restart jump, no queue. Transform/opacity writes only, and
   * only for cards within ±5 of centre (far cards styled once). */
  const shelfAnim = { pos: null, target: 0, vel: 0, raf: 0, last: 0,
    centres: null, listW: 0, count: -1, programmatic: false,
    scrollBound: false, nativeTimer: 0, timer: 0, tickId: 0,
    applyMs: 0, applySamples: [] };
  function shelfReducedMotion() {
    return document.body.classList.contains('reduce-motion') ||
      document.body.classList.contains('effects-off');
  }
  function shelfAnchor(anchors, d) {
    const a = Math.min(Math.abs(d), anchors.length - 1);
    const lo = Math.floor(a), hi = Math.min(lo + 1, anchors.length - 1);
    return anchors[lo] + (anchors[hi] - anchors[lo]) * (a - lo);
  }
  function shelfMeasure(list, cards) {
    shelfAnim.centres = cards.map(c => c.offsetLeft + c.offsetWidth / 2);
    shelfAnim.cards = cards;
    shelfAnim.charms = cards.map(c => c.querySelector('.charm-chain'));
    const dots = $('shelf-dots');
    shelfAnim.dots = dots ? [...dots.children] : [];
    shelfAnim.listW = list.clientWidth;
    shelfAnim.count = cards.length;
  }
  function shelfApply(pos, opts) {
    const t0 = performance.now();
    const list = $('song-list');
    if (!list) return;
    let cards = shelfAnim.cards;
    if (!cards || !cards.length || cards[0].parentNode !== list ||
        shelfAnim.count !== list.children.length) {
      cards = [...list.querySelectorAll('.song-card')];
      if (!cards.length) return;
      shelfMeasure(list, cards);
    } else if (!shelfAnim.centres ||
        shelfAnim.listW !== list.clientWidth ||
        (opts && opts.remeasure)) shelfMeasure(list, cards);
    const portrait = document.body.classList.contains('portrait-layout');
    const scales = portrait ? [1, 0.80, 0.72, 0.66, 0.60]
      : [1, 0.70, 0.63, 0.58, 0.54];
    const opacities = portrait ? [1, 0.94, 0.82, 0.68, 0.55]
      : [1, 0.92, 0.80, 0.66, 0.52];
    const clamped = Math.max(0, Math.min(cards.length - 1, pos));
    if (!opts || opts.scroll !== false) {
      const lo = Math.floor(clamped);
      const hi = Math.min(lo + 1, cards.length - 1);
      const centre = shelfAnim.centres[lo] +
        (shelfAnim.centres[hi] - shelfAnim.centres[lo]) * (clamped - lo);
      shelfAnim.programmatic = true;
      list.scrollLeft = centre - list.clientWidth / 2;
      shelfAnim.lastScrollLeft = list.scrollLeft;
      clearTimeout(shelfAnim.progTimer);
      shelfAnim.progTimer = setTimeout(
        () => { shelfAnim.programmatic = false; }, 60);
    }
    // Mid-flip arc: near-centre cards rise slightly with speed,
    // settle back exactly onto the plank.
    const arc = Math.min(Math.abs(shelfAnim.vel), 6) / 6 *
      (portrait ? 16 : 9);
    cards.forEach((card, idx) => {
      const d = idx - pos;
      const ad = Math.abs(d);
      if (ad > 5) {
        if (card.dataset.shelfFar !== '1') {
          card.dataset.shelfFar = '1';
          card.style.transform = 'scale(' + scales[4] + ')';
          card.style.opacity = String(opacities[4]);
          card.style.zIndex = '5';
          const charm = shelfAnim.charms[idx];
          if (charm) charm.style.opacity = '0';
        }
        return;
      }
      card.dataset.shelfFar = '';
      const lift = -arc * Math.max(0, 1 - ad);
      const rot = Math.max(-2, Math.min(2, d)) * 1.1;
      card.style.transform = 'translateY(' + lift.toFixed(2) + 'px) ' +
        'rotate(' + rot.toFixed(3) + 'deg) scale(' +
        shelfAnchor(scales, d).toFixed(4) + ')';
      card.style.opacity = shelfAnchor(opacities, d).toFixed(3);
      const z = String(30 - Math.round(ad * 3));
      if (card.style.zIndex !== z) card.style.zIndex = z;
      const charm = shelfAnim.charms[idx];
      if (charm) {
        const near = Math.max(0, 1 - ad);
        charm.style.opacity = near.toFixed(3);
        charm.style.transform = 'translateY(' +
          ((1 - near) * -10).toFixed(2) + 'px) scale(' +
          (0.7 + 0.3 * near).toFixed(3) + ')';
      }
    });
    // Dots swell toward the fractional position, not just on/off.
    // Dots are rebuilt by updateShelfDecor on selection change;
    // refresh the cache if the node set changed.
    const dotsEl = $('shelf-dots');
    if (dotsEl && (!shelfAnim.dots || !shelfAnim.dots.length ||
        shelfAnim.dots[0].parentNode !== dotsEl)) {
      shelfAnim.dots = [...dotsEl.children];
    }
    if (shelfAnim.dots && shelfAnim.dots.length) {
      const total = cards.length;
      const spacing = total <= 7 ? 1 : (total - 1) / 6;
      shelfAnim.dots.forEach((dot, i) => {
        const dotPos = total <= 7 ? i : i * spacing;
        const near = Math.max(0, 1 - Math.abs(dotPos - pos) / spacing);
        dot.style.transform = 'scale(' + (1 + 0.45 * near).toFixed(3) + ')';
        dot.classList.toggle('on', near > 0.5);
      });
    }
    shelfAnim.applyMs = performance.now() - t0;
    shelfAnim.applySamples.push(shelfAnim.applyMs);
    if (shelfAnim.applySamples.length > 240)
      shelfAnim.applySamples.splice(0, 120);
  }
  function shelfCancelTick() {
    cancelAnimationFrame(shelfAnim.raf);
    clearTimeout(shelfAnim.timer);
    shelfAnim.raf = 0; shelfAnim.timer = 0; shelfAnim.tickId++;
  }
  function shelfSchedule() {
    // rAF when visible; a 16ms timer races it so the flip still
    // progresses if rAF is throttled (background/headless).
    const id = ++shelfAnim.tickId;
    const fire = () => {
      if (id !== shelfAnim.tickId) return;
      shelfAnim.tickId++;
      cancelAnimationFrame(shelfAnim.raf);
      clearTimeout(shelfAnim.timer);
      shelfAnim.raf = 0; shelfAnim.timer = 0;
      shelfFrame(performance.now());
    };
    shelfAnim.raf = requestAnimationFrame(fire);
    shelfAnim.timer = setTimeout(fire, 16);
  }
  function shelfFrame(now) {
    shelfAnim.raf = 0; shelfAnim.timer = 0;
    const dt = Math.min(0.05, Math.max(0.001,
      (now - shelfAnim.last) / 1000 || 0.016));
    shelfAnim.last = now;
    // Spring: stiffness/damping settle one step in ~320ms with a
    // whisper of overshoot; retargeting keeps velocity, so rapid
    // ticks and reversals stay fluid.
    const k = 175, c = 24.5;
    const accel = k * (shelfAnim.target - shelfAnim.pos) -
      c * shelfAnim.vel;
    shelfAnim.vel += accel * dt;
    shelfAnim.pos += shelfAnim.vel * dt;
    if (Math.abs(shelfAnim.target - shelfAnim.pos) < 0.0012 &&
        Math.abs(shelfAnim.vel) < 0.02) {
      shelfAnim.pos = shelfAnim.target;
      shelfAnim.vel = 0;
      shelfApply(shelfAnim.pos);
      if (detailPending) renderDetail();
      return;
    }
    shelfApply(shelfAnim.pos);
    shelfSchedule();
  }
  function shelfAnimateTo(idx, opts) {
    // A pending native-scroll snap must never fire into a new
    // selection/flip and reselect the card it was aimed at.
    clearTimeout(shelfAnim.nativeTimer);
    opts = opts || {};
    const list = $('song-list');
    if (!list || !adminRedesign()) return;
    shelfBindNativeScroll(list);
    const count = list.querySelectorAll('.song-card').length;
    if (!count) return;
    idx = Math.max(0, Math.min(count - 1, idx));
    shelfAnim.target = idx;
    shelfAnim.applyMs = 0;
    if (shelfAnim.pos === null || opts.instant || shelfReducedMotion()) {
      shelfCancelTick();
      shelfAnim.pos = idx; shelfAnim.vel = 0;
      shelfApply(idx, { remeasure: true });
      return;
    }
    // Long jumps (search/filter/PageUp/Down): slide in from a few
    // cards out instead of flying through the whole collection.
    if (Math.abs(idx - shelfAnim.pos) > 4) {
      shelfAnim.pos = idx - Math.sign(idx - shelfAnim.pos) * 3;
      shelfAnim.vel = 0;
    }
    if (!shelfAnim.raf && !shelfAnim.timer) {
      shelfAnim.last = performance.now();
      shelfSchedule();
    }
  }
  /* Native drag/scrollbar/touch pan: cards follow the scroll with
   * the same interpolation, then selection snaps to the card that
   * landed in the centre. */
  function shelfPosFromScroll(list) {
    const cards = [...list.querySelectorAll('.song-card')];
    if (!cards.length) return null;
    if (!shelfAnim.centres || shelfAnim.count !== cards.length ||
        shelfAnim.listW !== list.clientWidth) shelfMeasure(list, cards);
    const centre = list.scrollLeft + list.clientWidth / 2;
    const cs = shelfAnim.centres;
    if (centre <= cs[0]) return 0;
    if (centre >= cs[cs.length - 1]) return cs.length - 1;
    let lo = 0;
    while (lo < cs.length - 2 && cs[lo + 1] < centre) lo++;
    return lo + (centre - cs[lo]) / Math.max(1, cs[lo + 1] - cs[lo]);
  }
  function shelfSyncFromScroll() {
    const list = $('song-list');
    if (!list || !adminRedesign()) return;
    const pos = shelfPosFromScroll(list);
    if (pos === null) return;
    shelfCancelTick();
    shelfAnim.pos = pos; shelfAnim.vel = 0;
    shelfApply(pos, { scroll: false });
  }
  function shelfSnapToNearest() {
    if (shelfAnim.pos === null) return;
    const idx = Math.round(shelfAnim.pos);
    const set = state.visibleSets[idx];
    if (set && set.key !== state.selectedSetKey) {
      selectSet(set, { previewDelay: 150 });
    } else shelfAnimateTo(idx);
  }
  function shelfBindNativeScroll(list) {
    if (shelfAnim.scrollBound) return;
    shelfAnim.scrollBound = true;
    list.addEventListener('scroll', () => {
      if (!adminRedesign() || shelfAnim.programmatic ||
          shelfAnim.raf || shelfAnim.timer) return;
      // Late-delivered events from our own scrollLeft writes
      // (headless/background) must not read as a native drag.
      if (shelfAnim.lastScrollLeft !== undefined &&
          Math.abs(list.scrollLeft - shelfAnim.lastScrollLeft) <= 1) return;
      shelfSyncFromScroll();
      clearTimeout(shelfAnim.nativeTimer);
      shelfAnim.nativeTimer = setTimeout(shelfSnapToNearest, 150);
    }, { passive: true });
  }
  window.BF.shelfMotion = () => ({ pos: shelfAnim.pos,
    target: shelfAnim.target, vel: shelfAnim.vel,
    animating: !!(shelfAnim.raf || shelfAnim.timer),
    applyMs: shelfAnim.applyMs,
    applySamples: shelfAnim.applySamples.slice(),
    centres: shelfAnim.centres ? shelfAnim.centres.slice() : null,
    listW: shelfAnim.listW });
  window.BF.shelfResetApplySamples = () => {
    shelfAnim.applySamples.length = 0;
  };
  window.BF.shelfSyncFromScroll = shelfSyncFromScroll;
  window.BF.shelfSnapToNearest = shelfSnapToNearest;
  function scrollSelectedIntoView(opts) {
    const el = document.querySelector('.song-card.selected');
    const list = $('song-list');
    if (!el || !list) return;
    if (adminRedesign()) {
      // Centre the hero toploader in the shelf row only — never
      // scrollIntoView, which also scrolls the page/screen in
      // portrait and left the selected card off-frame on entry.
      const cards = [...list.querySelectorAll('.song-card')];
      shelfAnimateTo(cards.indexOf(el), opts);
    } else if (el.scrollIntoView) {
      el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'auto' });
    }
  }
  window.BF.scrollSelectedIntoView = scrollSelectedIntoView;

  function updateShelfDecor(total, selIdx) {
    const dots = $('shelf-dots');
    if (!dots) return;
    const n = Math.min(total, 7);
    let html = '';
    for (let i = 0; i < n; i++) {
      const pos = total <= 7 ? i : Math.round(i * (total - 1) / 6);
      html += '<i class="' + (pos === selIdx ? 'on' : '') + '"></i>';
    }
    dots.innerHTML = html;
    for (const id of ['shelf-prev', 'shelf-next']) {
      const b = $(id); if (b) b.hidden = !adminRedesign();
    }
  }
  function shelfStep(dir) {
    const sets = state.visibleSets || [];
    if (!sets.length) return;
    const i = sets.findIndex(x => x.key === state.selectedSetKey);
    const next = sets[Math.max(0, Math.min(sets.length - 1, (i < 0 ? 0 : i) + dir))];
    if (next) selectSet(next, { previewDelay: 300 });
  }
  function renderSongList() {
    autoBestCache = null; // maps/scores may have changed
    // Drop cover jobs/observations for the cards being replaced;
    // cached art re-applies synchronously to the new cards.
    coverQueue.length = 0;
    if (coverObserver) coverObserver.disconnect();
    state.maps = allMaps();
    const query = $('search').value.trim().toLowerCase();
    const keyFilter = $('filter-keys').value;
    const sourceFilter = $('filter-source').value;
    const sortBy = $('sort-by').value;
    const maps = state.maps.filter(m => {
      if (keyFilter !== 'all' && m.keys !== Number(keyFilter)) return false;
      if (sourceFilter === 'tutorial' && m.source !== 'tutorial') return false;
      if (sourceFilter === 'custom' && m.source !== 'custom') return false;
      if (sourceFilter === 'favourites' && !state.favourites.includes(setKeyFor(m))) return false;
      if (sourceFilter === 'bias' && !isBiasMap(m)) return false;
      if (query) {
        const hay = (m.title + ' ' + m.artist + ' ' + m.creator + ' ' +
          m.difficultyName + ' ' + (m.tags || []).join(' ')).toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    const sets = groupSets(maps);
    sets.sort((a, b) => {
      if (sortBy === 'favourites') {
        const fav = (isFavouriteSet(b) ? 1 : 0) - (isFavouriteSet(a) ? 1 : 0);
        if (fav) return fav;
        const bias = (isBiasMap(b.rep) ? 1 : 0) - (isBiasMap(a.rep) ? 1 : 0);
        if (bias) return bias;
        return a.minRating - b.minRating || a.rep.title.localeCompare(b.rep.title);
      }
      const pin = (isTutorial(a.rep) ? 0 : 1) - (isTutorial(b.rep) ? 0 : 1);
      if (pin) return pin;
      if (isTutorial(a.rep) && isTutorial(b.rep)) return a.rep.tutorialOrder - b.rep.tutorialOrder;
      if (sortBy === 'title') return a.rep.title.localeCompare(b.rep.title);
      if (sortBy === 'bpm') return a.rep.bpm - b.rep.bpm;
      if (sortBy === 'best') return (b.bestValue || 0) - (a.bestValue || 0) ||
        ((b.best || {}).accuracy || 0) - ((a.best || {}).accuracy || 0);
      return a.minRating - b.minRating || a.rep.title.localeCompare(b.rep.title);
    });
    state.visibleSets = sets;
    if (!sets.some(s => s.maps.some(m => m.id === state.selectedId))) {
      state.selectedId = sets.length ? sets[0].maps[0].id : null;
    }
    const sel = selectedSet();
    state.selectedSetKey = sel ? sel.key : null;
    const headEl = document.querySelector('.stage-browser-head h1');
    if (headEl) headEl.textContent = adminRedesign()
      ? 'Song select' : 'Photocard binder';
    const countEl = $('stage-count');
    if (countEl) countEl.textContent = sets.length + ' set' + (sets.length === 1 ? '' : 's') +
      ' · ' + maps.length + ' difficulties';
    const list = $('song-list');
    list.innerHTML = '';
    const frag = document.createDocumentFragment();
    $('song-empty').hidden = sets.length > 0;
    if (!sets.length) {
      $('song-empty').textContent = sourceFilter === 'favourites'
        ? 'No favourites yet — tap ♡ on a song card (or press F) to add one.'
        : sourceFilter === 'bias'
          ? 'No songs by your bias artist yet — pick one in Settings, or import their songs.'
          : 'No stages match. Try a different search — or map the song yourself.';
    }
    const selIdx = Math.max(0, sets.findIndex(x => sel && x.key === sel.key));
    sets.forEach((set, setIdx) => {
      const map = set.maps.find(m => m.id === state.selectedId) || set.rep;
      const isSel = sel && set.key === sel.key;
      const card = document.createElement('div');
      const fav = isFavouriteSet(set);
      const dist = Math.abs(setIdx - selIdx);
      card.className = 'song-card' + (isSel ? ' selected' : '') +
        (fav ? ' is-favourite' : '') + ' dist-' + Math.min(dist, 4);
      card.style.zIndex = String(30 - Math.min(dist, 10));
      card.dataset.setKey = set.key;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', isSel ? 'true' : 'false');
      const stars = set.maps.length > 1
        ? '★' + set.minRating.toFixed(2) + '–' + set.maxRating.toFixed(2)
        : '★' + set.minRating.toFixed(2);
      if (adminRedesign()) {
        // Toploader: title inside the sleeve, group art dominant,
        // one quiet strip underneath. Detail lives in bottom bar.
        card.innerHTML =
          '<div class="sleeve-title">' + escapeHtml(map.title) + '</div>' +
          '<div class="song-cover" style="' + coverStyle(map) + '"><span>' + coverLetter(map) + '</span>' +
          (isBiasMap(map) ? '<span class="sleeve-bias">♥ bias</span>' : '') + '</div>' +
          '<div class="song-main"><div class="song-meta">' + escapeHtml(map.artist) + '</div>' +
          '<div class="sleeve-strip"><span class="sleeve-diff">' +
          escapeHtml(map.difficultyName) + '</span><span>★' + difficultyOf(map).rating.toFixed(2) + '</span><span>' +
          logic.bpmRangeLabel(map) + '</span>' +
          (set.maps.length > 1
            ? '<span>' + set.maps.length + ' difficulties</span>' : '') +
          (map.source === 'tutorial'
            ? '<span>🎓</span>' +
              (state.tutorialDone[map.id] ? '<span>✓ Completed</span>' : '')
            : '') +
          '</div>' +
          '</div>' +
          '<button class="fav-btn' + (fav ? ' active' : '') + '" aria-pressed="' + fav +
            '" aria-label="Favourite ' + escapeHtml(map.title) + '" title="' +
            (fav ? 'Remove from favourites (F)' : 'Add to favourites (F)') + '">' +
            (fav ? '♥' : '♡') + '</button>' +
          '<div class="song-best">' + (set.best
            ? '<div class="grade grade-' + set.best.grade + '">' + set.best.grade + '</div>'
            : '') + '</div>' +
          '<span class="charm-chain" aria-hidden="true">' +
            '<i class="charm-link"></i><i class="charm-heart">♡</i>' +
            '<i class="charm-note">♪</i><i class="charm-bunny">🐰</i></span>';
      } else card.innerHTML =
        '<div class="song-cover" style="' + coverStyle(map) + '"><span>' + coverLetter(map) + '</span></div>' +
        '<div class="song-main"><div class="song-title">' + escapeHtml(map.title) + '</div>' +
        '<div class="song-meta">' + escapeHtml(map.artist) + ' · mapped by ' + escapeHtml(map.creator) + '</div>' +
        '<div class="song-badges">' +
        '<span class="badge">' + set.maps.length + (set.maps.length === 1 ? ' difficulty' : ' difficulties') + '</span>' +
        '<span class="badge">' + [...new Set(set.maps.map(m => m.keys + 'K'))].join(' / ') + '</span>' +
        '<span class="badge">' + logic.bpmRangeLabel(map) + '</span>' +
        (map.source === 'tutorial'
          ? '<span class="badge mine">🎓 Tutorial</span>' +
            (state.tutorialDone[map.id] ? '<span class="badge">✓ Completed</span>' : '')
          : '<span class="badge mine">My map</span>') +
        (isBiasMap(map) ? '<span class="badge bias-badge">♥ Bias</span>' : '') +
        '</div>' +
        (isSel && set.maps.length > 1 ? diffChipsHtml(set) : '') +
        '</div>' +
        '<button class="fav-btn' + (fav ? ' active' : '') + '" aria-pressed="' + fav +
          '" aria-label="Favourite ' + escapeHtml(map.title) + '" title="' +
          (fav ? 'Remove from favourites (F)' : 'Add to favourites (F)') + '">' +
          (fav ? '♥' : '♡') + '</button>' +
        '<span class="binder-stars">' + stars + '</span>' +
        '<div class="song-best">' + (set.best
          ? '<div class="grade grade-' + set.best.grade + '">' + set.best.grade + '</div>' +
            '<small>' + set.best.accuracy.toFixed(2) + '%</small>'
          : '<div class="grade dim">—</div><small>No score</small>') + '</div>';
      card.onclick = () => selectSet(set, { previewDelay: 0 });
      // Hover intent: start decoding the preview clip before the
      // click lands, so selecting the card plays instantly.
      card.onmouseenter = () => scheduleHoverPreload(map);
      card.onmouseleave = () => clearTimeout(hoverPreloadTimer);
      card.ondblclick = () => startGame(map, {});
      const favBtn = card.querySelector('.fav-btn');
      favBtn.onclick = e => { e.stopPropagation(); toggleFavouriteSet(set); };
      favBtn.ondblclick = e => e.stopPropagation();
      bindDiffChips(card, set);
      frag.appendChild(card);
      applyCoverBackground(card.querySelector('.song-cover'), map);
    });
    list.appendChild(frag);
    shelfAnim.centres = null; shelfAnim.cards = null; // remeasure on apply
    updateShelfDecor(sets.length, selIdx);
    // Full re-render (search/filter/return to shelf): land centred
    // instantly; stepping between songs animates via selectSet.
    scrollSelectedIntoView({ instant: true });
    renderDetail();
    updateKeysHint();
    updateDailySpotlight();
    updateProfileCard();
  }
  window.BF.renderSongList = renderSongList;

  /* Maps folder rescan: maps are .biasbeat files in
   * %APPDATA%\Bias Beat\maps — deleting/adding/editing a file in
   * File Explorer shows up here. Runs on window focus (back from
   * Explorer) and from Settings → General → Refresh maps. Skipped
   * mid-game/editor so a rescan never yanks the map being played
   * or edited; the next focus on stage/settings picks it up. */
  let rescanInFlight = false;
  let lastMapErrorKey = '';
  function reportMapFileErrors(errors) {
    const list = Array.isArray(errors) ? errors : [];
    const key = list.map(e => e.fileName + ':' + e.message).join('|');
    if (!list.length || key === lastMapErrorKey) return;
    lastMapErrorKey = key;
    toast('Skipped ' + list.length + ' map file' +
      (list.length === 1 ? '' : 's') + ' in the maps folder: ' +
      list.map(e => e.fileName).join(', '));
  }
  window.BF.reportMapFileErrors = reportMapFileErrors;
  async function rescanMaps(opts) {
    if (rescanInFlight || !window.BF.storage.rescanMaps) return false;
    const screen = document.body.dataset.screen;
    if (!(opts && opts.force) && screen !== 'stage' && screen !== 'settings') {
      return false;
    }
    rescanInFlight = true;
    try {
      await flushSave(); // land pending edits before comparing
      const result = await window.BF.storage.rescanMaps(
        !!(opts && opts.manual));
      if (!result) return false;
      reportMapFileErrors(result.errors);
      // Main stat-caches the folder: an unchanged rescan transfers
      // no maps and we skip re-rendering the whole binder. This is
      // the common focus path (alt-tab back into the game).
      if (result.unchanged || !Array.isArray(result.maps)) return false;
      state.customMaps = result.maps;
      markMapsClean();
      // Cover/preview caches key off stored files; drop decoded
      // previews so an edited map re-reads its audio/background.
      state.bgCache = {};
      renderSongList();
      if (opts && opts.announce) toast('Maps refreshed from the maps folder.');
      return true;
    } catch (e) {
      if (opts && opts.announce) toast('Could not rescan maps folder: ' + e.message);
      return false;
    } finally {
      rescanInFlight = false;
    }
  }
  window.BF.rescanMaps = rescanMaps;
  window.addEventListener('focus', () => { rescanMaps(); refreshLibrarySpotlight(); });

  function selectedMap() { return state.maps.find(m => m.id === state.selectedId) || null; }

  /* Per-map background art for covers/detail. Gradient + initial
   * letter remains the fallback.
   * v1.7.3: binder covers load lazily (IntersectionObserver +
   * max 4 concurrent IPC reads/decodes). Detail hero immediate.
   * Lobby-images fix: renderSongList builds cards in a detached
   * fragment, so a cache-warm cover used to take the "immediate"
   * queue path and get dropped by the isConnected checks before
   * the fragment was appended — first load (cache miss, via the
   * observer) worked, returning from gameplay showed gradients.
   * Now cached art applies synchronously during card creation
   * (before first paint), binder cards use a downscaled thumbnail
   * whose decoded bitmap is pinned in bgPins so gameplay memory
   * pressure can't evict it, and loads dedupe per stored file. */
  const coverQueue = [];
  let coverActive = 0;
  let coverPumpScheduled = false;
  let coverObserver = null;
  const bgThumbCache = {};            // storedName -> thumbnail blob URL
  const bgPins = new Map();           // key -> decoded Image (kept alive)
  const bgLoadInFlight = new Map();   // storedName -> Promise<{full,thumb}>
  function pinBgImage(key, img) {
    bgPins.delete(key);
    bgPins.set(key, img);
    while (bgPins.size > 64) bgPins.delete(bgPins.keys().next().value);
  }
  function pumpCoverQueue() {
    coverPumpScheduled = false;
    while (coverActive < 6 && coverQueue.length) {
      const job = coverQueue.shift();
      if (!job.el.isConnected) continue;
      coverActive++;
      loadCoverBackground(job.el, job.map)
        .catch(() => {})
        .finally(() => { coverActive--; pumpCoverQueue(); });
    }
  }
  function queueCover(el, map, priority) {
    if (priority) coverQueue.unshift({ el, map });
    else coverQueue.push({ el, map });
    // Defer the pump a microtask: callers may still be building a
    // detached fragment that gets appended in the same turn.
    if (!coverPumpScheduled) {
      coverPumpScheduled = true;
      queueMicrotask(pumpCoverQueue);
    }
  }
  function showCover(el, map, url) {
    if (!url) return;
    // No isConnected guard: setting style on a detached card is
    // exactly what makes the image present at first paint.
    el.style.backgroundImage = 'url("' + url + '")';
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = '50% 35%';
    el.classList.add('has-bg');
    if (el.classList.contains('detail-cover')) {
      extractTintFromUrl(url, map.background.storedName
        ? 'file:' + map.background.storedName : 'data:' + map.id);
    }
  }
  /* Synchronous cache lookup: thumbnail for binder cards, full
   * art everywhere else — with thumbnail fallback so the album
   * flip/detail never show the letter when ANY art is cached
   * (beta.33 bug: flip required full-size cache, thumb-only songs
   * flipped as a letter). Null when a load is still needed. */
  function cachedCoverUrl(el, map) {
    const bg = map.background;
    if (bg.dataUrl) return bg.dataUrl;
    const name = bg.storedName;
    if (!name) return null;
    if (el.classList.contains('song-cover') && bgThumbCache[name]) {
      return bgThumbCache[name];
    }
    return state.bgCache[name] || bgThumbCache[name] || null;
  }
  function applyCoverBackground(el, map) {
    if (!el || !map || !map.background) return;
    const cached = cachedCoverUrl(el, map);
    if (cached) {
      showCover(el, map, cached);
      // Thumb shown instantly; upgrade to full art in background
      // for non-card surfaces (detail/album flip/results).
      const name = map.background.storedName;
      if (name && !el.classList.contains('song-cover') &&
          !state.bgCache[name] && !map.background.dataUrl) {
        queueCover(el, map, true);
      }
      return;
    }
    // Only binder cards lazy-load via the observer (rooted at the
    // song list). Detail/album-flip/results covers live outside
    // that root, so observing them meant the load NEVER fired and
    // a cold cover flipped as a letter — queue them immediately,
    // ahead of card thumbnails.
    if (!el.classList.contains('song-cover') ||
        !('IntersectionObserver' in window)) {
      queueCover(el, map, true);
      return;
    }
    if (!coverObserver) {
      // Root is the binder scroll container: with the viewport as
      // root, cards clipped by the list never counted as near.
      coverObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          coverObserver.unobserve(entry.target);
          const job = entry.target.__coverJob;
          if (job) queueCover(entry.target, job);
        }
      }, { root: $('song-list'), rootMargin: '1400px' });
    }
    el.__coverJob = map;
    coverObserver.observe(el);
  }
  /* Downscale once to a binder thumbnail (480px wide) and pin its
   * decoded bitmap; full-size art stays for detail/album/game. */
  async function makeCoverThumb(name, img) {
    if (bgThumbCache[name]) return bgThumbCache[name];
    try {
      const scale = Math.min(1, 480 / (img.naturalWidth || 480));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round((img.naturalWidth || 480) * scale));
      cv.height = Math.max(1, Math.round((img.naturalHeight || 270) * scale));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      bgThumbCache[name] = url;
      const pin = new Image();
      pin.src = url;
      try { await pin.decode(); } catch (e) { /* pin anyway */ }
      pinBgImage('thumb:' + name, pin);
      return url;
    } catch (e) { return null; }
  }
  function loadBackgroundArt(map) {
    const name = map.background.storedName;
    if (bgLoadInFlight.has(name)) return bgLoadInFlight.get(name);
    const promise = (async () => {
      const bytes = await window.BF.storage.readFileBytes('background', map.background);
      const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
      const full = URL.createObjectURL(new Blob([bytes], { type }));
      state.bgCache[name] = full;
      // Show the art NOW (album flip is 900ms); decode + thumbnail
      // finish in the background and pin for later renders. Waiting
      // on decode/thumb here kept cold covers as letters.
      const img = new Image();
      img.src = full;
      // decode() can hang for offscreen images in some builds;
      // race it so the thumbnail still gets made.
      Promise.race([img.decode().catch(() => {}),
        new Promise(r => setTimeout(r, 600))]).then(() => {
        pinBgImage('full:' + name, img);
        makeCoverThumb(name, img).catch(() => {});
      });
      return { full, thumb: bgThumbCache[name] || null };
    })();
    bgLoadInFlight.set(name, promise);
    promise.catch(() => {}).finally(() => bgLoadInFlight.delete(name));
    return promise;
  }
  async function loadCoverBackground(el, map) {
    if (!el || !map || !map.background) return;
    const name = map.background.storedName;
    const fullCached = map.background.dataUrl ||
      (name && state.bgCache[name]) || null;
    if (fullCached) { showCover(el, map, fullCached); return; }
    if (el.classList.contains('song-cover') && name && bgThumbCache[name]) {
      showCover(el, map, bgThumbCache[name]); return;
    }
    if (!name) return;
    const art = await loadBackgroundArt(map);
    showCover(el, map, el.classList.contains('song-cover')
      ? (art.thumb || art.full) : art.full);
  }
  /* Gameplay already decoded this map's background: adopt it so
   * the lobby cover/detail/album art is cache-warm on return. */
  window.BF.adoptBackgroundImage = (map, img, url) => {
    const name = map && map.background && map.background.storedName;
    if (!name || !url) return;
    if (!state.bgCache[name]) state.bgCache[name] = url;
    if (img) {
      pinBgImage('full:' + name, img);
      makeCoverThumb(name, img).catch(() => {});
    }
  };
  window.BF.applyCoverBackground = applyCoverBackground;
  window.BF.cachedCoverUrl = cachedCoverUrl;
  window.BF.seedCoverThumbForTest = (name, url) => { bgThumbCache[name] = url; };
  window.BF.coverStats = () => ({
    cached: Object.keys(state.bgCache).length,
    thumbs: Object.keys(bgThumbCache).length,
    pins: bgPins.size, queue: coverQueue.length, active: coverActive
  });

  let lastDetailSetKey = null;
  function renderDetail() {
    detailPending = false;
    const map = selectedMap();
    const set = selectedSet();
    const el = $('detail-card');
    if (!map || !set) {
      el.innerHTML = '<p class="hint">No stage selected.</p>';
      if (window.BF.leaderboardClient) window.BF.leaderboardClient.renderDetail(null);
      return;
    }
    const preview = logic.previewPointMs(map, PREVIEW_CLIP_MS);
    const setIdx = state.visibleSets.findIndex(x => x.key === set.key);
    const cardNo = String(setIdx + 1).padStart(2, '0') + '/' +
      String(state.visibleSets.length).padStart(2, '0');
    const flip = lastDetailSetKey !== set.key && !reduceMotionNow();
    lastDetailSetKey = set.key;
    // Full set from the library, not the filtered lobby view: a
    // search/keys filter can hide difficulties that delete-all
    // must still count and remove.
    const allLevels = map.source === 'custom'
      ? logic.songSetMaps(state.customMaps, set.key) : [];
    const diffIcon = name => {
      const n = String(name || '').toLowerCase();
      if (n.includes('debut') || n.includes('trainee')) return 'diff-debut';
      if (n.includes('spotlight')) return 'diff-spotlight';
      if (n.includes('encore') || n.includes('world')) return 'diff-encore';
      return 'diff-comeback';
    };
    el.innerHTML =
      '<div class="photocard-wrap' + (flip ? ' photocard-flip' : '') + '">' +
        '<div class="photocard">' +
          '<div class="detail-cover" style="' + coverStyle(map) + '">' +
            '<span class="detail-cover-letter">' + initials(map) + '</span>' +
            '<span class="photocard-album">' + escapeHtml((map.genre || 'K-Pop').toUpperCase()) + '</span>' +
          '</div>' +
          '<div class="photocard-caption"><div class="photocard-title">' + escapeHtml(map.title) + '</div>' +
          '<div class="photocard-sub">' + escapeHtml(map.artist) + ' · photocard ' + cardNo + '</div></div>' +
          (isBiasMap(map) ? '<span class="bias-pick-badge">♥ Bias pick</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="now-stage">' +
        '<p class="now-eyebrow">Now on stage</p>' +
        '<h2 class="now-title">' + escapeHtml(map.title) + '</h2>' +
        '<p class="now-artist">' + escapeHtml(map.artist) + ' · mapped by ' + escapeHtml(map.creator) + '</p>' +
        '<div class="detail-meta">' +
          '<span class="meta-keys">' + map.keys + 'K</span>' +
          '<span>' + escapeHtml((map.genre || 'K-Pop').toUpperCase()) + '</span>' +
          '<span>' + logic.bpmRangeLabel(map) + '</span>' +
          '<span>' + logic.formatTime(map.durationMs) + '</span>' +
          '<span>' + set.maps.length + (set.maps.length === 1 ? ' difficulty' : ' difficulties') + '</span>' +
        '</div>' +
        '<div class="preview-bar" id="preview-bar">' +
          '<button class="preview-play" id="detail-preview" title="Play highlight preview">▶</button>' +
          '<span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>' +
          '<div class="preview-track"><div class="preview-fill" id="preview-fill"></div></div>' +
          '<span class="preview-label" id="preview-label">♪ ' + escapeHtml(preview.label) +
            ' · ' + logic.formatTime(preview.startMs) + '</span>' +
        '</div>' +
        '<div class="difficulty-list" role="listbox" aria-label="Difficulties">' +
        set.maps.map(m => {
          const d = difficultyLabel(m);
          const b = state.scores[m.id];
          return '<button class="difficulty-row' + (m.id === map.id ? ' active' : '') +
            '" data-diff-id="' + escapeHtml(m.id) + '" role="option" aria-selected="' +
            (m.id === map.id) + '">' +
            '<span class="diff-icon ' + diffIcon(m.difficultyName) + '" aria-hidden="true">♪</span>' +
            '<span class="diff-name">' + escapeHtml(m.difficultyName) +
              '<small class="diff-sub">' + m.keys + 'K · ' + d.label + ' · ' + m.notes.length + ' notes</small></span>' +
            '<span class="diff-stars ' + diffIcon(m.difficultyName) + '">★ ' + d.rating.toFixed(2) + '</span>' +
            '<span class="diff-best">' + (b ? b.accuracy.toFixed(2) + '%' : 'No score') + '</span>' +
            '<span class="diff-grade' + (b ? ' grade-' + b.grade : ' dim') + '">' + (b ? b.grade : '—') + '</span>' +
            '</button>';
        }).join('') +
        '</div>' +
        '<button class="btn primary big play-btn" id="detail-play"><span class="play-stick" aria-hidden="true"></span>PLAY</button>' +
        '<div class="btn-row wrap detail-fav-row">' +
          '<button class="btn small fav-btn-labelled' + (isFavouriteSet(set) ? ' active' : '') +
            '" id="detail-favourite" aria-pressed="' + isFavouriteSet(set) + '">' +
            (isFavouriteSet(set) ? '♥ Favourited' : '♡ Favourite') + '</button>' +
          (logic.isBiasArtist(map.artist, chosenBias())
            ? '<span class="badge bias-badge">♥ Your bias: ' + escapeHtml(chosenBias()) + '</span>'
            : '<button class="btn small" id="detail-set-bias">♥ Set ' +
              escapeHtml(map.artist) + ' as my bias</button>') +
        '</div>' +
        '<div class="btn-row wrap detail-actions">' +
        (map.source === 'custom'
          ? '<button class="btn small" id="detail-edit">✏️ Edit map</button>' +
            '<button class="btn small" id="detail-export-package">📦 Export package…</button>' +
            '<button class="btn small" id="detail-duplicate">Duplicate</button>' +
            '<button class="btn small danger" id="detail-delete">Delete level</button>' +
            (allLevels.length > 1
              ? '<button class="btn small danger" id="detail-delete-all">' +
                'Delete all levels (' + allLevels.length + ')</button>'
              : '')
          : '<button class="btn small" id="detail-remix">✏️ Remix in editor</button>') +
        '</div>' +
        (map.source === 'tutorial'
          ? '<p class="hint">Guided lesson with on-screen prompts — no-fail is on, ' +
            'so just learn the ropes. ' +
            (state.tutorialDone[map.id] ? '✓ Completed — replay any time.' : 'Finish it to earn the checkmark.') + '</p>'
          : '') +
      '</div>';
    updateAlbumTint(map);
    applyCoverBackground(el.querySelector('.detail-cover'), map);
    $('detail-play').onclick = () => startGame(map, {});
    $('detail-favourite').onclick = () => toggleFavouriteSet(set);
    const setBiasBtn = $('detail-set-bias');
    if (setBiasBtn) setBiasBtn.onclick = () => setBiasArtist(map.artist);
    $('detail-preview').onclick = () => {
      if (state.previewInfo && state.previewInfo.mapId === map.id) stopPreview();
      else preview(map);
    };
    el.querySelectorAll('.difficulty-row').forEach(row => {
      row.onclick = () => {
        const diffMap = set.maps.find(m => m.id === row.dataset.diffId);
        if (diffMap && diffMap.id !== state.selectedId) selectDifficulty(diffMap, { previewDelay: 0 });
      };
      row.ondblclick = () => {
        const diffMap = set.maps.find(m => m.id === row.dataset.diffId);
        if (diffMap) startGame(diffMap, {});
      };
    });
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
      const ok = await window.BF.confirmModal('Delete this level?',
        '"' + map.title + ' [' + map.difficultyName + ']" will be removed.' +
        (allLevels.length > 1
          ? ' The other ' + (allLevels.length - 1) + ' level' +
            (allLevels.length === 2 ? '' : 's') + ' of this song stay.'
          : ''));
      if (!ok) return;
      if (state.previewInfo && state.previewInfo.mapId === map.id) stopPreview();
      state.customMaps = state.customMaps.filter(m => m.id !== map.id);
      // Last level gone: the set's favourite entry goes with it.
      if (!logic.songSetMaps(state.customMaps, set.key).length) {
        state.favourites = state.favourites.filter(k => k !== set.key);
      }
      await saveData();
      renderSongList();
      toast('Deleted "' + map.title + ' [' + map.difficultyName + ']".');
    };
    const delAllBtn = $('detail-delete-all');
    if (delAllBtn) delAllBtn.onclick = async () => {
      // Recompute at click time: the library may have changed
      // (rescan/import) since this detail panel rendered.
      const levels = logic.songSetMaps(state.customMaps, set.key);
      if (levels.length < 2) { renderSongList(); return; }
      const names = levels.map(m => m.difficultyName).join(', ');
      const ok = await window.BF.confirmModal('Delete all levels?',
        'All ' + levels.length + ' levels of "' + map.title + '" by ' +
        map.artist + ' (' + names + ') will be removed, including ' +
        'their map files. This cannot be undone.' +
        (isFavouriteSet(set) ? ' The song will also leave your favourites.' : '') +
        ' Your best scores are kept if you re-import it later.');
      if (!ok) return;
      const removedIds = new Set(levels.map(m => m.id));
      if (state.previewInfo && removedIds.has(state.previewInfo.mapId)) {
        stopPreview();
      }
      const result = logic.deleteSongSet(state.customMaps,
        state.favourites, set.key);
      state.customMaps = result.kept;
      state.favourites = result.favourites;
      // saveData diffs against the last save, so every removed id
      // lands in customMapsDeleted and main deletes each map file.
      await saveData();
      renderSongList();
      toast('Deleted all ' + result.removed.length + ' levels of "' +
        map.title + '".');
    };
    updatePreviewUi();
    if (window.BF.leaderboardClient) window.BF.leaderboardClient.renderDetail(map);
  }

  function updateKeysHint() {
    const map = selectedMap();
    const binds = map && map.keys === 7 ? state.settings.keybinds7 : state.settings.keybinds4;
    $('keys-hint').textContent = binds.map(window.BF.game.keyLabel).join(' ');
    const ph = $('pause-hint');
    if (ph) ph.textContent = window.BF.game.keyLabel(state.settings.pauseKey) + ' pause · ' +
      window.BF.game.keyLabel(state.settings.restartKey) + ' quick restart';
  }

  /* ---------- highlight preview ---------- */
  const PREVIEW_CLIP_MS = 15000;
  let previewDebounce = null;
  let previewPreloadTimer = null;

  /* Decoded-preview LRU. Slow-preview root cause: the cache used
   * to hold FULL decoded songs (~63MB for 3min stereo) under a
   * 96MB cap, so only 1-2 sets survived and neighbor preloads
   * evicted the rest — most clicks re-read + re-decoded the whole
   * mp3. Now only the 15s highlight clip is kept (~5MB), so a
   * dozen sets stay cached inside a smaller byte budget. Cold
   * decode still decodes the file once, then slices the clip. */
  const PREVIEW_CACHE_MAX = 12;
  const PREVIEW_CACHE_MAX_BYTES = 64 * 1024 * 1024;
  const previewBufferCache = new Map(); // clipKey -> {buffer, bytes}
  const previewDecodeInFlight = new Map(); // clipKey -> Promise<buffer>
  let previewCacheBytes = 0;
  let hoverPreloadTimer = null;
  let previewLoadingMapId = null;
  function previewAudioKey(map) {
    const a = (map && map.audio) || {};
    if (a.type !== 'file') return null;
    if (a.storedName) return 'file:' + a.storedName;
    if (a.dataUrl) return 'data:' + a.dataUrl.length + ':' + a.dataUrl.slice(0, 64);
    return a.fileName ? 'name:' + a.fileName : null;
  }
  function previewClipKey(map, point) {
    const key = previewAudioKey(map);
    return key ? key + '@' + point.startMs : null;
  }
  function slicePreviewClip(buffer, startMs) {
    const ctx = window.BF.audio.ensureCtx();
    const rate = buffer.sampleRate;
    const from = Math.min(buffer.length - 1,
      Math.max(0, Math.floor(startMs / 1000 * rate)));
    const len = Math.max(1, Math.min(buffer.length - from,
      Math.round(PREVIEW_CLIP_MS / 1000 * rate)));
    const clip = ctx.createBuffer(buffer.numberOfChannels, len, rate);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      clip.copyToChannel(buffer.getChannelData(ch).subarray(from, from + len), ch);
    }
    return clip;
  }
  function storePreviewClip(key, clip) {
    if (!key) return;
    const old = previewBufferCache.get(key);
    if (old) previewCacheBytes -= old.bytes;
    const size = clip.length * clip.numberOfChannels * 4;
    previewBufferCache.delete(key);
    previewBufferCache.set(key, { buffer: clip, bytes: size });
    previewCacheBytes += size;
    while (previewBufferCache.size > PREVIEW_CACHE_MAX ||
           previewCacheBytes > PREVIEW_CACHE_MAX_BYTES) {
      const oldestKey = previewBufferCache.keys().next().value;
      if (oldestKey === key) break;
      previewCacheBytes -= previewBufferCache.get(oldestKey).bytes;
      previewBufferCache.delete(oldestKey);
    }
  }
  async function getPreviewBuffer(map, point) {
    const key = previewClipKey(map, point);
    const hit = key && previewBufferCache.get(key);
    if (hit) {
      previewBufferCache.delete(key); // LRU touch
      previewBufferCache.set(key, hit);
      state.previewStats.cacheHits++;
      return { buffer: hit.buffer, source: 'cache' };
    }
    if (key && previewDecodeInFlight.has(key)) {
      return { buffer: await previewDecodeInFlight.get(key), source: 'inflight' };
    }
    const decodePromise = (async () => {
      const t0 = performance.now();
      const bytes = await window.BF.storage.readFileBytes('audio', map.audio);
      const full = await window.BF.audio.decode(bytes);
      state.previewStats.decodes++;
      state.previewStats.lastDecodeMs = Math.round(performance.now() - t0);
      const clip = slicePreviewClip(full, point.startMs);
      storePreviewClip(key, clip);
      return clip;
    })();
    if (key) previewDecodeInFlight.set(key, decodePromise);
    try {
      return { buffer: await decodePromise, source: 'decode' };
    } finally {
      if (key) previewDecodeInFlight.delete(key);
    }
  }
  /* Gameplay already decoded the full song: seed the clip cache
   * so the lobby preview is instant when Clifton returns. */
  window.BF.seedPreviewClip = (map, fullBuffer) => {
    try {
      if (!map || !fullBuffer || !previewAudioKey(map)) return;
      const point = logic.previewPointMs(map, PREVIEW_CLIP_MS);
      storePreviewClip(previewClipKey(map, point),
        slicePreviewClip(fullBuffer, point.startMs));
      state.previewStats.seeded = (state.previewStats.seeded || 0) + 1;
    } catch (e) { /* best-effort */ }
  };
  function preloadPreviewFor(map) {
    if (!map || !map.audio || map.audio.type !== 'file') return;
    const point = logic.previewPointMs(map, PREVIEW_CLIP_MS);
    const key = previewClipKey(map, point);
    if (!key || previewBufferCache.has(key) ||
        previewDecodeInFlight.has(key)) return;
    state.previewStats.preloads++;
    getPreviewBuffer(map, point).catch(() => {});
  }
  function scheduleHoverPreload(map) {
    clearTimeout(hoverPreloadTimer);
    hoverPreloadTimer = setTimeout(() => preloadPreviewFor(map), 90);
  }
  /* After selection settles, decode prev/next sets at idle so
   * arrowing/clicking to a neighbor previews instantly. Stale work
   * is abandoned when the selection moves. */
  function scheduleNeighborPreload(map) {
    clearTimeout(previewPreloadTimer);
    const forSetKey = setKeyFor(map);
    previewPreloadTimer = setTimeout(() => {
      const run = async () => {
        if (state.selectedSetKey !== forSetKey) return;
        const idx = state.visibleSets.findIndex(s2 => s2.key === forSetKey);
        if (idx < 0) return;
        for (const nIdx of [idx + 1, idx - 1, idx + 2, idx - 2]) {
          if (state.selectedSetKey !== forSetKey) return;
          const neighbor = state.visibleSets[nIdx];
          if (neighbor) preloadPreviewFor(neighbor.rep);
        }
      };
      if (window.requestIdleCallback) requestIdleCallback(() => run(), { timeout: 1200 });
      else run();
    }, 350);
  }
  function schedulePreview(map, delayMs) {
    state.previewStats.scheduled = (state.previewStats.scheduled || 0) + 1;
    clearTimeout(previewDebounce);
    clearTimeout(previewPreloadTimer);
    const requestedAt = performance.now();
    const delay = delayMs == null ? 0 : delayMs;
    if (delay <= 0) { preview(map, requestedAt); return; }
    previewDebounce = setTimeout(() => preview(map, requestedAt), delay);
  }
  async function preview(map, requestedAt) {
    if (!map) return;
    const t0 = requestedAt || performance.now();
    const point = logic.previewPointMs(map, PREVIEW_CLIP_MS);
    // Difficulty switch within the playing set: keep the preview
    // running instead of restarting the same audio.
    const key = previewClipKey(map, point);
    if (state.previewInfo && key && state.previewInfo.audioKey === key &&
        window.BF.audio.isPlaying()) {
      state.previewInfo.mapId = map.id;
      state.previewStats.lastSource = 'already-playing';
      state.previewStats.lastLatencyMs = 0;
      updatePreviewUi();
      return;
    }
    const token = ++state.previewToken;
    clearTimeout(state.previewTimer);
    clearTimeout(state.previewFadeTimer);
    // Instant feedback while a cold decode runs: the bar/button
    // show loading in the same turn as the click.
    previewLoadingMapId = map.id;
    updatePreviewUi();
    try {
      window.BF.audio.ensureCtx();
      window.BF.audio.setVolumes(0, state.settings.sfxVolume, state.settings.masterVolume);
      window.BF.audio.setHitsoundStyle(state.settings.hitsoundStyle);
      window.BF.audio.setCustomHitsound(state.settings.customHitsound);
      let source = 'procedural';
      if (map.audio && map.audio.type === 'file') {
        const got = await getPreviewBuffer(map, point);
        if (token !== state.previewToken) return; // selection moved on
        source = got.source;
        // Clip buffer is already sliced to the highlight.
        window.BF.audio.playBuffer(got.buffer, { startFromMs: 0, bpm: map.bpm, offsetMs: map.offsetMs });
      } else {
        window.BF.audio.playProcedural(trackFor(map),
          { startFromMs: point.startMs, bpm: map.bpm, offsetMs: map.offsetMs });
      }
      previewLoadingMapId = null;
      state.previewInfo = { mapId: map.id, audioKey: key, startMs: point.startMs,
        clipStartMs: point.startMs,
        endMs: point.startMs + PREVIEW_CLIP_MS, label: point.label };
      state.previewStats.lastSource = source;
      state.previewStats.lastLatencyMs = Math.round(performance.now() - t0);
      window.BF.audio.fadeMusicTo(state.settings.previewVolume, 0.25);
      state.previewFadeTimer = setTimeout(() => {
        if (token === state.previewToken) window.BF.audio.fadeMusicTo(0, 0.9);
      }, PREVIEW_CLIP_MS - 900);
      state.previewTimer = setTimeout(() => {
        if (token === state.previewToken) stopPreview();
      }, PREVIEW_CLIP_MS);
      clearInterval(state.previewUiTimer);
      state.previewUiTimer = setInterval(updatePreviewUi, 180);
      updatePreviewUi();
      scheduleNeighborPreload(map);
    } catch (e) {
      if (token === state.previewToken) {
        previewLoadingMapId = null;
        updatePreviewUi();
      }
    }
  }
  function updatePreviewUi() {
    const fill = $('preview-fill');
    const btn = $('detail-preview');
    const label = $('preview-label');
    const info = state.previewInfo;
    const map = selectedMap();
    const active = !!(info && map && info.mapId === map.id && window.BF.audio.isPlaying());
    const loading = !!(map && previewLoadingMapId === map.id && !active);
    if (btn) btn.textContent = active ? '⏸' : loading ? '…' : '▶';
    if (fill) {
      // Clip buffers play from 0; procedural previews keep song time.
      const pos = window.BF.audio.positionMs();
      const pct = active
        ? logic.clamp((info.audioKey ? pos : pos - info.startMs) /
            Math.max(1, info.endMs - info.startMs), 0, 1) * 100
        : 0;
      fill.style.width = pct.toFixed(1) + '%';
    }
    if (label && map) {
      const point = active ? info : logic.previewPointMs(map, PREVIEW_CLIP_MS);
      label.textContent = '♪ ' + point.label + ' · ' + logic.formatTime(point.startMs);
    }
    const bar = $('preview-bar');
    if (bar) {
      bar.classList.toggle('playing', active);
      bar.classList.toggle('loading', loading);
    }
  }
  function stopPreview() {
    state.previewToken++;
    previewLoadingMapId = null;
    clearTimeout(previewDebounce);
    clearTimeout(previewPreloadTimer);
    clearTimeout(hoverPreloadTimer);
    clearTimeout(state.previewTimer);
    clearTimeout(state.previewFadeTimer);
    clearInterval(state.previewUiTimer);
    state.previewInfo = null;
    if (!window.BF.game.isRunning()) window.BF.audio.stop();
    updatePreviewUi();
  }
  window.BF.previewState = () => state.previewInfo;
  window.BF.previewStats = () => Object.assign({}, state.previewStats,
    { cacheSize: previewBufferCache.size, cacheBytes: previewCacheBytes });

  /* ---------- in-game volume (pause sliders + hotkeys) ---------- */
  const VOLUME_FIELDS = { music: 'musicVolume', sfx: 'sfxVolume', master: 'masterVolume' };
  function syncVolumeUi() {
    const s = state.settings;
    const set = (id, v) => { const el = $(id); if (el) el.value = v; };
    const text = (id, v) => { const el = $(id); if (el) el.textContent = Math.round(v * 100) + '%'; };
    set('pause-music-vol', s.musicVolume); text('pause-music-val', s.musicVolume);
    set('pause-sfx-vol', s.sfxVolume); text('pause-sfx-val', s.sfxVolume);
    set('pause-master-vol', s.masterVolume); text('pause-master-val', s.masterVolume);
    set('set-music-vol', s.musicVolume); text('set-music-vol-val', s.musicVolume);
    set('set-sfx-vol', s.sfxVolume); text('set-sfx-vol-val', s.sfxVolume);
    set('set-master-vol', s.masterVolume); text('set-master-vol-val', s.masterVolume);
  }
  function setVolume(kind, value, opts) {
    const field = VOLUME_FIELDS[kind];
    if (!field) return null;
    state.settings[field] = logic.stepVolume(value, 0);
    window.BF.audio.ensureCtx();
    window.BF.audio.setVolumes(state.settings.musicVolume,
      state.settings.sfxVolume, state.settings.masterVolume);
    syncVolumeUi();
    saveDataSoon();
    if (!opts || opts.toast !== false) {
      toast((kind === 'music' ? '🎵 Music' : kind === 'sfx' ? '🔔 Hit sound' : '🔊 Master') +
        ' volume ' + Math.round(state.settings[field] * 100) + '%');
    }
    return state.settings[field];
  }
  function adjustVolume(kind, delta, opts) {
    const field = VOLUME_FIELDS[kind];
    if (!field) return null;
    const value = setVolume(kind, logic.stepVolume(state.settings[field], delta), opts);
    showVolumeOverlay(kind);
    return value;
  }
  window.BF.setVolume = setVolume;
  window.BF.adjustVolume = adjustVolume;
  window.BF.syncVolumeUi = syncVolumeUi;
  function updateHitsoundDesc() {
    const custom = state.settings.customHitsound;
    const style = window.BF.hitsound.normalizeHitsoundStyle(
      state.settings.hitsoundStyle);
    state.settings.hitsoundStyle = style;
    const sel = $('set-hitsound');
    if (sel) sel.value = style;
    const desc = $('set-hitsound-desc');
    if (desc) desc.textContent = window.BF.hitsound.HITSOUND_DESCRIPTIONS[style];
    const status = $('hitsound-custom-status');
    if (status) {
      status.textContent = custom
        ? 'Custom hit sound: ' + custom.name + ' (replaces ' +
          window.BF.hitsound.HITSOUND_LABELS[style] + ' everywhere)'
        : 'Using ' + window.BF.hitsound.HITSOUND_LABELS[style] + ' (built-in).';
    }
    const remove = $('btn-remove-hitsound');
    if (remove) remove.hidden = !custom;
  }
  window.BF.updateHitsoundDesc = updateHitsoundDesc;

  /* osu!-style volume controls, available on every screen:
   * Alt+scroll adjusts master; the overlay popup's rows adjust
   * their own channel on hover+scroll; Alt+Left/Right selects the
   * effect/music channel (osu! semantics), Alt+Up/Down adjusts
   * the selected channel in 5% steps. [ ] and ; ' keep working. */
  let volumeChannel = 'master';
  let volumeOverlayTimer = null;
  function showVolumeOverlay(kind) {
    if (kind && VOLUME_FIELDS[kind]) volumeChannel = kind;
    const overlay = $('volume-overlay');
    if (!overlay) return;
    const s = state.settings;
    overlay.querySelectorAll('.vol-row').forEach(row => {
      const k = row.dataset.kind;
      const v = s[VOLUME_FIELDS[k]];
      row.classList.toggle('selected', k === volumeChannel);
      row.querySelector('.vol-fill').style.width = Math.round(v * 100) + '%';
      row.querySelector('.vol-pct').textContent = Math.round(v * 100) + '%';
    });
    overlay.hidden = false;
    clearTimeout(volumeOverlayTimer);
    volumeOverlayTimer = setTimeout(() => {
      overlay.hidden = true;
      volumeChannel = 'master';
    }, 2600);
  }
  window.BF.showVolumeOverlay = showVolumeOverlay;
  window.BF.volumeChannel = () => volumeChannel;
  document.querySelectorAll('#volume-overlay .vol-row').forEach(row => {
    row.addEventListener('mouseenter', () => showVolumeOverlay(row.dataset.kind));
  });
  window.addEventListener('wheel', e => {
    const row = e.target && e.target.closest
      ? e.target.closest('#volume-overlay .vol-row') : null;
    if (!e.altKey && !row) return;
    if (!e.deltaY) return;
    e.preventDefault();
    e.stopPropagation();
    const kind = row ? row.dataset.kind : 'master';
    adjustVolume(kind, e.deltaY < 0 ? 0.05 : -0.05, { toast: false });
  }, { passive: false, capture: true });
  window.addEventListener('keydown', e => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'SELECT' ||
        (tag === 'INPUT' && e.target.type !== 'range')) return;
    // A lane/pause/restart bind on an arrow key always wins.
    const reserved = [...state.settings.keybinds4, ...state.settings.keybinds7,
      state.settings.pauseKey, state.settings.restartKey];
    if (reserved.includes(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'ArrowLeft') showVolumeOverlay('sfx');
    else if (e.code === 'ArrowRight') showVolumeOverlay('music');
    else adjustVolume(volumeChannel, e.code === 'ArrowUp' ? 0.05 : -0.05,
      { toast: false });
  }, true);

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
    albumOpenTransition(map);
    window.BF.game.start(map, opts || {});
  }
  window.BF.startGame = startGame;

  /* Album-open transition (~900ms; 420ms read as way too fast):
   * the photocard cover lifts and flips open over the playfield
   * while the game/countdown already run
   * underneath — no delay to audio sync.
   * Not gated on Reduce motion / Effects: Clifton asked for this
   * animation explicitly and his install has Reduce motion on,
   * which silently swallowed it. Reduce motion only makes the
   * flip gentler/shorter (CSS). Animations are scoped to .play
   * so removing/re-adding the class reliably restarts them. */
  let albumOpenTimer = null;
  function albumOpenTransition(map) {
    const el = $('album-open');
    if (!el) return;
    const cover = el.querySelector('.album-open-cover');
    cover.setAttribute('style', coverStyle(map));
    cover.classList.remove('has-bg');
    cover.textContent = '';
    const span = document.createElement('span');
    span.innerHTML = initials(map);
    cover.appendChild(span);
    // Cached art (full or thumb) applies synchronously; a cold
    // load is priority-queued and swaps in mid-flip when it lands
    // (has-bg hides the letter). Letter only when no cover exists.
    applyCoverBackground(cover, map);
    el.classList.remove('play');
    el.hidden = false;
    void el.offsetWidth; // restart CSS animation
    el.classList.add('play');
    clearTimeout(albumOpenTimer);
    const gentle = document.body.classList.contains('reduce-motion');
    albumOpenTimer = setTimeout(() => {
      el.hidden = true;
      el.classList.remove('play');
    }, gentle ? 640 : 940);
  }
  window.BF.albumOpenTransition = albumOpenTransition;
  window.BF.albumOpenState = () => {
    const el = $('album-open');
    if (!el) return null;
    const cover = el.querySelector('.album-open-cover');
    const cs = getComputedStyle(cover);
    const anim = cover.getAnimations && cover.getAnimations()[0];
    return { hidden: el.hidden, playing: el.classList.contains('play'),
      opacity: Number(getComputedStyle(el).opacity),
      coverTransform: cs.transform, coverHasBg: cover.classList.contains('has-bg'),
      coverAnimMs: anim ? Math.round(anim.currentTime || 0) : null,
      coverAnimDurationMs: anim && anim.effect && anim.effect.getTiming
        ? Math.round(anim.effect.getTiming().duration || 0) : null };
  };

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
    $('res-grade').className = 'res-grade grade-' + result.grade;
    const storedBest = state.scores[result.mapId];
    const isPb = result.isPersonalBest != null ? result.isPersonalBest
      : !storedBest || result.score >= storedBest.score;
    $('res-pb').hidden = !isPb;
    $('res-eyebrow').textContent = result.grade === 'F'
      ? 'Stage cleared — encore next time'
      : 'Encore stage clear!';
    $('res-title').textContent = result.title + ' · ' + result.difficultyName;
    $('res-subtitle').textContent = result.artist + ' · ' + result.keys + 'K · ' +
      result.rate.toFixed(2) + 'x';
    $('res-scoreline').textContent = result.score.toLocaleString() + '  ·  ' +
      result.accuracy.toFixed(2) + '%  ·  max combo ' + result.maxCombo + '×';
    // Judgement bars (Marvelous -> Miss), proportional to the top count.
    const judgeNames = ['Marvelous', 'Perfect', 'Great', 'Good', 'Bad', 'Miss'];
    const maxCount = Math.max(1, ...judgeNames.map(n => result.counts[n] || 0));
    $('res-judgements').innerHTML = judgeNames.map(n =>
      '<div class="res-judge-row"><span>' + n + '</span>' +
      '<span class="res-judge-track"><i class="judge-' + n.toLowerCase() +
      '" style="width:' + ((result.counts[n] || 0) / maxCount * 100).toFixed(1) + '%"></i></span>' +
      '<b>' + (result.counts[n] || 0) + '</b></div>').join('');
    // White best-stage photocard + next Daily Spotlight. This is
    // the actual best performance across the binder, not blindly
    // the run that just finished.
    const daily = dailySpotlightSet();
    const bestCard = $('res-best-card');
    autoBestCache = null; // the run just recorded may be the new best
    const best = autoBestStage();
    const bestScore = best.score || result;
    const bestMap = best.map || finishedMap;
    const isJustPlayed = bestScore.mapId === result.mapId &&
      bestScore.date === result.date;
    const bestDate = bestScore.date ? new Date(bestScore.date) : null;
    const isToday = bestDate && !isNaN(bestDate) &&
      bestDate.toDateString() === new Date().toDateString();
    const when = isJustPlayed ? ' · just now' : isToday ? ' · today' : '';
    bestCard.innerHTML =
      '<div class="res-best-cover" style="' + (bestMap ? coverStyle(bestMap) : '') + '">' +
      '<span>' + (bestMap ? initials(bestMap) : '♪') + '</span></div>' +
      '<div class="res-best-text"><b>Your best stage</b>' +
      '<small>' + escapeHtml(bestScore.title) + ' · ' +
      escapeHtml(bestScore.difficultyName) +
      (best.rating ? ' ★' + best.rating.toFixed(2) : '') + '</small>' +
      '<small>' + escapeHtml(bestScore.artist) + ' · ' +
      bestScore.accuracy.toFixed(2) + '% · ' + bestScore.grade + '-rank' +
      when + '</small>' +
      (daily ? '<button class="btn small res-next-daily" id="res-next-daily">Next: Daily Spotlight · ' +
        escapeHtml(daily.rep.title) + ' →</button>' : '') + '</div>';
    if (bestMap) applyCoverBackground(bestCard.querySelector('.res-best-cover'), bestMap);
    const dailyBtn = $('res-next-daily');
    if (dailyBtn && daily) dailyBtn.onclick = () => {
      showScreen('stage');
      state.selectedId = daily.rep.id;
      renderSongList();
      selectSet(daily, { previewDelay: 0 });
    };
    updateProfileCard();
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
    // Leaderboard: enqueue + submit in background, panel fills in
    // async. Tutorials and editor test-play never submit.
    if (window.BF.leaderboardClient) {
      window.BF.leaderboardClient.handleResults(result, {
        fromEditor: !!fromEditor,
        tutorial: !!(finishedMap && isTutorial(finishedMap))
      });
    }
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
      audio: audioRef || { type: 'builtin', trackId: 'tutorial-1' },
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
       { label: 'Start from a tutorial track', value: 'builtin' },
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
        first.notes.length + ' notes, ' + first.keys + 'K, ' + logic.bpmRangeLabel(first) +
        (unpaired.length > 1 ? ', plus ' + (unpaired.length - 1) + ' more map(s) without a song' : '') + '.</p>' +
        '<p>Map files don\'t contain the song itself. Attach your audio file' +
        (first.audio && first.audio.fileName ? ' (<b>' + escapeHtml(first.audio.fileName) + '</b>)' : '') +
        ', or preview over a tutorial track.</p>',
        [{ label: 'Cancel import', value: 'cancel' },
         { label: 'Use tutorial track', value: 'builtin' },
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
        map.audio = { type: 'builtin', trackId: 'tutorial-1' };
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
    const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files') &&
      !(e.target && e.target.closest && e.target.closest('#skin-image-drop'));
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
      if (e.target && e.target.closest && e.target.closest('#skin-image-drop')) return;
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
    $('btn-check-updates').textContent =
      status.state === 'error' ? 'Retry update check' : 'Check for updates';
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

  /* ---------- settings UI (v1.2 tabbed) ---------- */
  function applyAccent(skinId) {
    const theme = config.ACCENT_THEMES.find(t => t.id === skinId) || config.ACCENT_THEMES[0];
    document.documentElement.style.setProperty('--accent', theme.accent);
    document.documentElement.style.setProperty('--accent2', theme.accent2);
  }
  /* Shorts / portrait: body.shorts-mode = explicit 9:16 mode with
   * platform safe areas; body.portrait-layout = the stacked layout
   * itself, auto-applied on a portrait viewport only when the
   * admin-only Shorts feature is allowed (below). */
  /* Shorts is ADMIN-ONLY, never public (Clifton 2026-12-26):
   * visible/active only in an admin build (build-time flag) with
   * the admin test channel on. Public builds hide the nav toggle
   * + settings card and ignore/reset persisted shortsMode. */
  function shortsAllowed() {
    return logic.shortsFeatureEnabled(config.ADMIN_BUILD,
      state.settings.adminTestChannel);
  }
  window.BF.shortsAllowed = shortsAllowed;
  /* Binder/Shelf redesign default look: on in every build since
   * v2.0.0 (admin-tested Dec 2026), no toggle. */
  function adminRedesign() {
    return logic.adminRedesignEnabled(config.ADMIN_BUILD);
  }
  window.BF.adminRedesign = adminRedesign;
  /* Admin test channel toggle: ADMIN BUILDS ONLY. Public builds
   * hide the toggle + hint entirely and force the setting off
   * (mergeSettings already resets a persisted true on load; this
   * also covers in-memory/imported state), so players can never
   * opt into prerelease admin builds (and thus Shorts). */
  function refreshAdminChannelUi() {
    const admin = config.ADMIN_BUILD === true;
    if (!admin && state.settings.adminTestChannel) {
      state.settings.adminTestChannel = false;
    }
    const row = $('admin-channel-row');
    if (row) row.hidden = !admin;
    const hint = $('admin-channel-hint');
    if (hint) hint.hidden = !admin;
    const box = $('set-admin-channel');
    if (box) box.checked = admin && !!state.settings.adminTestChannel;
  }
  window.BF.refreshAdminChannelUi = refreshAdminChannelUi;
  function refreshPortraitClass() {
    const allowed = shortsAllowed();
    if (!allowed && state.settings.shortsMode) {
      state.settings.shortsMode = false; // reset, don't revive later
    }
    const on = allowed && !!state.settings.shortsMode;
    const portrait = on ||
      (allowed && logic.isPortraitViewport(window.innerWidth, window.innerHeight));
    const wasPortrait = document.body.classList.contains('portrait-layout');
    document.body.classList.toggle('portrait-layout', portrait);
    if (portrait !== wasPortrait && adminRedesign()) {
      // Card sizes change with the layout; re-centre the hero
      // toploader once the new geometry is in place.
      requestAnimationFrame(() => scrollSelectedIntoView());
    }
    // Binder + Shelf redesign default: every build since v2.0.0.
    document.body.classList.toggle('admin-redesign', adminRedesign());
    document.body.classList.toggle('admin-dark',
      adminRedesign() && !!state.settings.binderDarkMode);
    // Binder toggles live in Settings > Graphics (Clifton 2026-12-30),
    // not the shelf header. Same persisted keys.
    const darkRow = $('row-binder-dark'), shapeRow = $('row-binder-note-shape');
    if (darkRow) darkRow.hidden = !adminRedesign();
    if (shapeRow) shapeRow.hidden = !adminRedesign();
    const darkCheck = $('set-binder-dark');
    if (darkCheck) darkCheck.checked = !!state.settings.binderDarkMode;
    const shapeSel = $('set-binder-note-shape');
    if (shapeSel) shapeSel.value =
      state.settings.binderNoteShape === 'diamond' ? 'diamond' : 'bar';
    document.body.classList.toggle('shorts-mode', on);
    const nav = $('nav-shorts');
    if (nav) {
      nav.hidden = !allowed;
      nav.setAttribute('aria-pressed', String(on));
    }
    const card = $('shorts-card');
    if (card) card.hidden = !allowed;
    const status = $('shorts-status');
    if (status) {
      status.textContent = on
        ? 'On — 9:16 portrait, safe areas clear. Window is ' +
          window.innerWidth + '×' + window.innerHeight + '.'
        : 'Off — landscape layout.';
    }
  }
  window.addEventListener('resize', refreshPortraitClass);
  /* Enter/exit Shorts mode. preset: 'shorts' (1080×1920 content),
   * 'fit' (tallest 9:16 on this display), 'landscape' (restore),
   * or null (layout only, don't touch the window). */
  async function setShortsMode(on, preset) {
    if (on && !shortsAllowed()) {
      state.settings.shortsMode = false;
      refreshPortraitClass();
      return null;
    }
    state.settings.shortsMode = !!on;
    if (on) state.settings.fullscreen = false;
    refreshPortraitClass();
    const box = $('set-shorts');
    if (box) box.checked = !!on;
    const fsBox = $('set-fullscreen');
    if (fsBox && on) fsBox.checked = false;
    applySettingsGlobal();
    saveDataSoon();
    if (preset && window.biasBeatAPI && window.biasBeatAPI.setPortraitWindow) {
      const res = await window.biasBeatAPI.setPortraitWindow(preset);
      refreshPortraitClass();
      if (res) {
        toast(on
          ? '📱 Shorts mode — window ' + res.contentWidth + '×' +
            res.contentHeight + ' (9:16). Record the window as-is.'
          : 'Landscape layout restored.');
      }
      return res;
    }
    if (preset && !window.biasBeatAPI) {
      toast(on ? '📱 Shorts layout on — resize the window to 9:16.'
        : 'Landscape layout restored.');
    }
    return null;
  }
  window.BF.setShortsMode = setShortsMode;
  window.BF.refreshPortraitClass = refreshPortraitClass;

  /* Portrait scrolling: the lobby detail column is fixed and only
   * the binder scrolls, so a wheel over the detail (most of the
   * frame) did nothing. Forward it to the binder. Mouse drag also
   * scrolls portrait containers (touch uses native pan-y);
   * gameplay canvas is never involved. */
  const PORTRAIT_SCrollers = '#song-list, #screen-settings, ' +
    '#screen-editor, #screen-results, .markers';
  let shelfWheelAcc = 0;
  let shelfWheelAt = 0;
  window.addEventListener('wheel', e => {
    // Toploader Shelf: wheel ANYWHERE on the song-select screen
    // changes song (Clifton, beta.28 — not only over the shelf).
    // Alt+scroll stays volume; search/select/input keep native
    // behaviour; modal/overlay open = no song change.
    if (document.body.classList.contains('admin-redesign') &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const stage = $('screen-stage');
      const modalOpen = document.querySelector(
        '#modal:not([hidden]), #drop-overlay:not([hidden])');
      const inControl = e.target.closest && e.target.closest(
        'input, select, textarea, #volume-overlay');
      if (stage && stage.classList.contains('active') && !modalOpen &&
          !inControl && (e.deltaY || e.deltaX)) {
        e.preventDefault();
        const now = performance.now();
        if (now - shelfWheelAt > 250) shelfWheelAcc = 0;
        shelfWheelAt = now;
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX)
          ? e.deltaY : e.deltaX;
        // One physical notch = exactly one song. A mouse notch is
        // ~100-120px (or 3 lines); the old 50px threshold stepped
        // twice per notch. Large deltas step once and reset;
        // small trackpad deltas accumulate to 50px.
        const px = e.deltaMode === 1 ? delta * 33
          : e.deltaMode === 2 ? delta * 400 : delta;
        if (Math.abs(px) >= 50) {
          shelfStep(px > 0 ? 1 : -1);
          shelfWheelAcc = 0;
        } else {
          shelfWheelAcc += px;
          if (Math.abs(shelfWheelAcc) >= 50) {
            shelfStep(shelfWheelAcc > 0 ? 1 : -1);
            shelfWheelAcc = 0;
          }
        }
        return;
      }
    }
    if (!document.body.classList.contains('portrait-layout')) return;
    if (e.altKey || !e.deltaY) return;
    const stage = $('screen-stage');
    if (!stage || !stage.classList.contains('active')) return;
    if (e.target.closest && e.target.closest(
      '#song-list, select, input, textarea')) return;
    const list = $('song-list');
    if (!list) return;
    list.scrollTop += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    e.preventDefault();
  }, { passive: false });
  let dragScroll = null;
  let suppressClickUntil = 0;
  document.addEventListener('pointerdown', e => {
    if (!document.body.classList.contains('portrait-layout')) return;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (e.target.closest && e.target.closest(
      'button, select, input, textarea, a, canvas, .diff-row, ' +
      '.difficulty-row, .mod-pill, .settings-tab')) return;
    const box = e.target.closest
      ? e.target.closest(PORTRAIT_SCrollers) : null;
    if (!box) return;
    // The portrait shelf is a horizontal row of toploaders: drag
    // sideways to scroll it. Other portrait screens scroll down.
    const horizontal = box.id === 'song-list' &&
      document.body.classList.contains('admin-redesign');
    if (horizontal ? box.scrollWidth <= box.clientWidth
      : box.scrollHeight <= box.clientHeight) return;
    dragScroll = { box, horizontal, x: e.clientX, y: e.clientY,
      left: box.scrollLeft, top: box.scrollTop, moved: false };
  }, true);
  document.addEventListener('pointermove', e => {
    if (!dragScroll) return;
    const dx = e.clientX - dragScroll.x;
    const dy = e.clientY - dragScroll.y;
    if (Math.abs(dragScroll.horizontal ? dx : dy) > 6) dragScroll.moved = true;
    if (dragScroll.moved) {
      if (dragScroll.horizontal) dragScroll.box.scrollLeft = dragScroll.left - dx;
      else dragScroll.box.scrollTop = dragScroll.top - dy;
      e.preventDefault();
    }
  }, true);
  document.addEventListener('pointerup', () => {
    if (dragScroll && dragScroll.moved) {
      suppressClickUntil = Date.now() + 250;
      // Dragged shelf settles on the card nearest centre.
      if (dragScroll.horizontal && window.BF.shelfSnapToNearest)
        window.BF.shelfSnapToNearest();
    }
    dragScroll = null;
  }, true);
  document.addEventListener('click', e => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  function applySettingsGlobal() {
    const s = state.settings;
    refreshAdminChannelUi(); // public: toggle hidden, channel forced off
    applyAccent(s.skin);
    document.body.classList.toggle('reduce-motion', !!s.reduceMotion);
    document.body.classList.toggle('effects-off', s.effects === 'off');
    document.body.classList.toggle('effects-high', s.effects === 'high');
    refreshPortraitClass();
    /* Shorts renders at zoom 1 so a 1080×1920 window is pixel-exact
     * 1080×1920; the UI-scale zoom returns in landscape. */
    document.body.style.zoom = (shortsAllowed() && s.shortsMode) ? 1 : s.uiScale;
    if (s.activeSkin) window.BF.skinRender.preloadSkinImages(s.activeSkin);
    window.BF.audio.setVolumes(s.musicVolume, s.sfxVolume, s.masterVolume);
    window.BF.audio.setHitsoundStyle(s.hitsoundStyle);
    window.BF.audio.setCustomHitsound(s.customHitsound);
    if (window.biasBeatAPI && window.biasBeatAPI.setAutoCheckUpdates) {
      window.biasBeatAPI.setAutoCheckUpdates(s.autoCheckUpdates);
    }
    if (window.biasBeatAPI && window.biasBeatAPI.setAdminTestChannel) {
      window.biasBeatAPI.setAdminTestChannel(s.adminTestChannel);
    }
    drawSettingsPreview();
  }
  window.BF.applySettingsGlobal = applySettingsGlobal;

  function pct(v) { return Math.round(v * 100) + '%'; }
  function renderSettings() {
    const s = state.settings;
    const set = (id, v) => { const el = $(id); if (el) el.value = v; };
    const check = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
    set('set-scroll', s.scrollSpeed);
    set('set-offset', s.offsetMs);
    set('set-judgement-y', s.judgementY);
    set('set-combo-size', s.comboSize);
    set('set-judgement-size', s.judgementSize);
    set('set-lane-cover', s.laneCover);
    set('set-countdown', String(s.countdownMs));
    set('set-countin', String(s.countInBeats));
    set('set-countin-vol', s.countInVolume);
    check('set-earlylate', s.showEarlyLate);
    check('set-hiterror', s.showHitError);
    check('set-showcombo', s.showCombo);
    check('set-nofail', s.noFail);
    set('set-skin', s.skin);
    set('set-effects', s.effects);
    set('set-bgdim', s.bgDim);
    set('set-bgblur', s.bgBlur);
    set('set-note-size', s.noteSize);
    set('set-lane-width', s.laneWidthScale);
    set('set-ui-scale', s.uiScale);
    set('set-fps-cap', s.fpsCap);
    check('set-fps', s.showFps);
    updateFpsCapUi();
    check('set-fullscreen', s.fullscreen);
    check('set-shorts', s.shortsMode);
    check('set-reduce-motion', s.reduceMotion);
    set('set-master-vol', s.masterVolume);
    set('set-music-vol', s.musicVolume);
    set('set-sfx-vol', s.sfxVolume);
    set('set-preview-vol', s.previewVolume);
    updateHitsoundDesc();
    check('set-mute-blur', s.muteOnBlur);
    check('set-auto-update', s.autoCheckUpdates);
    check('set-admin-channel', s.adminTestChannel);
    set('mod-rate', String(s.rate));
    check('mod-mirror', s.mirror);
    check('mod-random', s.random);
    check('mod-nofail', s.noFail);
    renderSkinSwatches();
    renderSkinEditor();
    renderKeybinds();
    renderBiasPicker();
    updateProfileCard();
    renderSettingsLabels();
    applySettingsGlobal();
  }
  window.BF.renderSettings = renderSettings;
  /* FPS cap: crossing display<->uncapped needs a relaunch (Chromium
   * switches are read at startup); uncapped-to-uncapped is live. */
  function updateFpsCapUi() {
    const row = $('fps-cap-restart-row');
    if (!row) return;
    const selected = state.settings.fpsCap;
    const applied = state.appliedFpsCap;
    const needs = !!window.biasBeatAPI && logic.fpsCapNeedsRestart(selected, applied);
    row.hidden = !needs;
    if (needs) {
      $('fps-cap-restart-note').textContent =
        'Currently running at ' + logic.fpsCapLabel(applied) +
        '; ' + logic.fpsCapLabel(selected) + ' applies after restart.';
    }
  }
  window.BF.updateFpsCapUi = updateFpsCapUi;
  function renderSettingsLabels() {
    const s = state.settings;
    const text = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    text('set-scroll-val', Number(s.scrollSpeed).toFixed(2) + 'x');
    text('set-offset-val', s.offsetMs + 'ms');
    text('set-combo-size-val', Number(s.comboSize).toFixed(2) + 'x');
    text('set-judgement-size-val', Number(s.judgementSize).toFixed(2) + 'x');
    text('set-lane-cover-val', pct(s.laneCover));
    text('set-countin-vol-val', pct(s.countInVolume));
    text('set-bgdim-val', pct(s.bgDim));
    text('set-bgblur-val', s.bgBlur + 'px');
    text('set-note-size-val', Number(s.noteSize).toFixed(2) + 'x');
    text('set-lane-width-val', Number(s.laneWidthScale).toFixed(2) + 'x');
    text('set-ui-scale-val', pct(s.uiScale));
    text('set-master-vol-val', pct(s.masterVolume));
    text('set-music-vol-val', pct(s.musicVolume));
    text('set-sfx-vol-val', pct(s.sfxVolume));
    text('set-preview-vol-val', pct(s.previewVolume));
  }
  function renderSkinSwatches() {
    const box = $('skin-swatches');
    if (!box) return;
    box.innerHTML = '';
    const themes = adminRedesign()
      ? [{ id: 'photocard-binder', name: 'Photocard Binder', accent: '#ff8fb8', accent2: '#b79ced' }]
      : config.ACCENT_THEMES;
    for (const t of themes) {
      const b = document.createElement('button');
      b.className = 'skin-swatch' + (state.settings.skin === t.id ? ' active' : '');
      b.title = t.name;
      b.style.background = 'linear-gradient(135deg,' + t.accent + ',' + t.accent2 + ')';
      b.onclick = () => applyPresetSkin(t.id);
      box.appendChild(b);
    }
  }

  /* ---------- skin editor (v1.4) ---------- */
  const skinCore = window.BF.skin;
  function activeSkin() { return state.settings.activeSkin; }

  function skinStatusText() {
    const s = state.settings;
    const saved = s.customSkins.find(e => e.id === s.activeCustomSkinId);
    if (saved) {
      const dirty = JSON.stringify(saved.skin) !== JSON.stringify(s.activeSkin);
      return (dirty ? 'Unsaved changes to “' + saved.skin.name + '” — Save skin to keep them.'
        : 'Saved skin “' + saved.skin.name + '” is active.') +
        ' ' + s.customSkins.length + ' saved skin' + (s.customSkins.length === 1 ? '' : 's') + '.';
    }
    return '“' + s.activeSkin.name + '” is active (not saved yet — Save skin to keep it).' +
      (s.customSkins.length ? ' ' + s.customSkins.length + ' saved.' : '');
  }

  /* Any skin tweak: apply instantly, redraw preview, persist. The
   * saved copy is only updated on explicit Save. */
  function skinChanged() {
    state.settings.skin = activeSkin().basePreset;
    window.BF.skinRender.preloadSkinImages(activeSkin());
    applySettingsGlobal();
    const status = $('skin-status');
    if (status) status.textContent = skinStatusText();
    saveDataSoon();
  }

  function applyPresetSkin(presetId) {
    if (adminRedesign()) presetId = 'photocard-binder'; // only skin
    state.settings.skin = presetId;
    state.settings.activeSkin = skinCore.presetSkin(presetId);
    state.settings.activeCustomSkinId = null;
    const sel = $('set-skin');
    if (sel) sel.value = presetId;
    renderSkinSwatches();
    renderSkinEditor();
    skinChanged();
  }

  function loadSavedSkin(id) {
    if (adminRedesign()) return false; // saved skins removed
    const entry = state.settings.customSkins.find(e => e.id === id);
    if (!entry) return false;
    state.settings.activeSkin = skinCore.cloneSkin(entry.skin);
    state.settings.activeCustomSkinId = entry.id;
    state.settings.skin = entry.skin.basePreset;
    const sel = $('set-skin');
    if (sel) sel.value = state.settings.skin;
    renderSkinSwatches();
    renderSkinEditor();
    skinChanged();
    return true;
  }

  function saveSkin() {
    if (adminRedesign()) { toast('Photocard Binder is the skin — saved skins are removed in this build.'); return false; }
    const s = state.settings;
    const nameInput = $('skin-name');
    const name = (nameInput && nameInput.value.trim()) || s.activeSkin.name;
    s.activeSkin.name = name.slice(0, 60);
    const existing = s.customSkins.find(e => e.id === s.activeCustomSkinId);
    if (existing) {
      existing.skin = skinCore.cloneSkin(s.activeSkin);
    } else {
      if (s.customSkins.length >= skinCore.MAX_CUSTOM_SKINS) {
        toast('Saved-skin limit reached (' + skinCore.MAX_CUSTOM_SKINS + '). Delete one first.');
        return false;
      }
      const id = logic.uid('skin');
      s.customSkins.push({ id, skin: skinCore.cloneSkin(s.activeSkin) });
      s.activeCustomSkinId = id;
    }
    renderSkinEditor();
    skinChanged();
    toast('Skin “' + s.activeSkin.name + '” saved.');
    return true;
  }

  function duplicateSkin() {
    if (adminRedesign()) { toast('Photocard Binder is the skin — saved skins are removed in this build.'); return false; }
    const s = state.settings;
    if (s.customSkins.length >= skinCore.MAX_CUSTOM_SKINS) {
      toast('Saved-skin limit reached (' + skinCore.MAX_CUSTOM_SKINS + '). Delete one first.');
      return;
    }
    const copy = skinCore.cloneSkin(s.activeSkin);
    copy.name = (copy.name + ' copy').slice(0, 60);
    const id = logic.uid('skin');
    s.customSkins.push({ id, skin: copy });
    loadSavedSkin(id);
    toast('Duplicated as “' + copy.name + '”.');
  }

  function deleteSavedSkin() {
    const s = state.settings;
    const entry = s.customSkins.find(e => e.id === s.activeCustomSkinId);
    if (!entry) { toast('No saved skin is active — pick one from Saved skin first.'); return; }
    s.customSkins = s.customSkins.filter(e => e.id !== entry.id);
    s.activeCustomSkinId = null; // active look stays, now unsaved
    renderSkinEditor();
    skinChanged();
    toast('Deleted saved skin “' + entry.skin.name + '”.');
  }

  function exportSkinText() { return skinCore.exportSkin(activeSkin()); }

  function importSkinText(text) {
    if (adminRedesign()) throw new Error('Photocard Binder is the skin — skin import is removed in this build.');
    const skin = skinCore.importSkin(text); // throws friendly errors
    const s = state.settings;
    if (s.customSkins.length >= skinCore.MAX_CUSTOM_SKINS) {
      throw new Error('Saved-skin limit reached (' + skinCore.MAX_CUSTOM_SKINS + '). Delete one first.');
    }
    const id = logic.uid('skin');
    s.customSkins.push({ id, skin });
    loadSavedSkin(id);
    return skin;
  }

  async function exportSkinFile() {
    try {
      const text = exportSkinText();
      const fileName = skinCore.skinFileName(activeSkin());
      if (window.biasBeatAPI && window.biasBeatAPI.exportSkin) {
        const saved = await window.biasBeatAPI.exportSkin(fileName, text);
        if (saved) toast('Skin exported to ' + saved);
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        a.download = fileName; a.click();
        URL.revokeObjectURL(a.href);
      }
    } catch (e) { toast('Could not export skin: ' + e.message); }
  }

  async function importSkinFile() {
    try {
      let text = null;
      if (window.biasBeatAPI && window.biasBeatAPI.importSkin) {
        text = await window.biasBeatAPI.importSkin();
      } else {
        const file = await new Promise(resolve => {
          const input = $('file-skin-json');
          input.onchange = () => { const f = input.files[0] || null; input.value = ''; resolve(f); };
          input.click();
        });
        if (file) text = await file.text();
      }
      if (!text) return;
      const skin = importSkinText(text);
      toast('Skin “' + skin.name + '” imported and applied.');
    } catch (e) { toast('Could not import skin: ' + e.message); }
  }

  /* Custom PNG for one element. slot: tap|holdHead|holdBody|
   * holdTail|receptor; lane: null = all lanes (per-lane only for
   * tap/receptor). Validates type, size, PNG signature, dimensions. */
  async function importSkinImageFile(file) {
    const slot = $('skin-image-slot').value;
    const laneVal = $('skin-image-lane').value;
    const lane = laneVal === 'all' ? null : Number(laneVal);
    try {
      if (!file) return false;
      const isPng = file.type === 'image/png' || /\.png$/i.test(file.name || '');
      if (!isPng) throw new Error('Custom skin images must be PNG files.');
      if (file.size > skinCore.MAX_IMAGE_BYTES) {
        throw new Error('Image is too large (' + (file.size / 1048576).toFixed(1) +
          ' MB, max ' + Math.round(skinCore.MAX_IMAGE_BYTES / 1048576) + ' MB).');
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) {
        throw new Error('That file is not really a PNG image.');
      }
      const dataUrl = window.BF.storage.bytesToDataUrl(bytes, 'image/png');
      const dims = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => reject(new Error('PNG could not be decoded.'));
        img.src = dataUrl;
      });
      if (dims.w > 1024 || dims.h > 1024) {
        throw new Error('Image is ' + dims.w + '×' + dims.h + ' — max 1024×1024.');
      }
      setSkinImage(slot, lane, { dataUrl, name: file.name || 'image.png' });
      toast('Image set for ' + slotLabel(slot) +
        (lane == null ? ' (all lanes).' : ' (lane ' + (lane + 1) + ').'));
      return true;
    } catch (e) {
      toast('Could not use image: ' + e.message);
      return false;
    }
  }

  function slotLabel(slot) {
    return { tap: 'tap note', holdHead: 'hold head', holdBody: 'hold body',
      holdTail: 'hold tail', receptor: 'receptor' }[slot] || slot;
  }

  function setSkinImage(slot, lane, entry) {
    const images = activeSkin().images;
    const clean = entry ? skinCore.sanitizeImage(entry) : null;
    if (entry && !clean) throw new Error('Invalid PNG image data.');
    if (lane != null && (slot === 'tap' || slot === 'receptor')) {
      images[slot + 'ByLane'][lane] = clean;
    } else {
      images[slot] = clean;
    }
    renderSkinImageList();
    skinChanged();
  }

  function renderSkinImageList() {
    const box = $('skin-image-list');
    if (!box) return;
    box.innerHTML = '';
    const images = activeSkin().images;
    const rows = [];
    for (const slot of skinCore.IMAGE_SLOTS) {
      if (images[slot]) rows.push({ slot, lane: null, entry: images[slot] });
    }
    for (const slot of ['tap', 'receptor']) {
      images[slot + 'ByLane'].forEach((entry, lane) => {
        if (entry) rows.push({ slot, lane, entry });
      });
    }
    if (!rows.length) {
      box.innerHTML = '<p class="hint">No custom images — notes and receptors use the shape + colors above.</p>';
      return;
    }
    for (const row of rows) {
      const div = document.createElement('div');
      div.className = 'skin-image-row';
      const img = document.createElement('img');
      img.src = row.entry.dataUrl;
      img.alt = '';
      const label = document.createElement('span');
      label.className = 'grow';
      label.textContent = slotLabel(row.slot) +
        (row.lane == null ? ' · all lanes' : ' · lane ' + (row.lane + 1)) +
        ' — ' + row.entry.name;
      const remove = document.createElement('button');
      remove.className = 'btn small danger';
      remove.textContent = 'Remove';
      remove.onclick = () => setSkinImage(row.slot, row.lane, null);
      div.append(img, label, remove);
      box.appendChild(div);
    }
  }

  function colorCell(label, value, onInput) {
    const cell = document.createElement('label');
    cell.className = 'color-cell';
    const input = document.createElement('input');
    input.type = 'color';
    input.value = value;
    input.title = label;
    input.addEventListener('input', () => onInput(input.value));
    const span = document.createElement('span');
    span.textContent = label;
    cell.append(input, span);
    return cell;
  }

  function renderSkinEditor() {
    if (!$('skin-preset-row')) return;
    const s = state.settings;
    const skin = s.activeSkin;
    const keys = state.skinPreviewKeys;
    // Preset buttons.
    const presetRow = $('skin-preset-row');
    presetRow.innerHTML = '';
    for (const id of (adminRedesign() ? ['photocard-binder'] : skinCore.PRESET_IDS)) {
      const b = document.createElement('button');
      b.className = 'btn small' + (skin.basePreset === id && !s.activeCustomSkinId ? ' primary' : '');
      b.textContent = skinCore.PRESETS[id].name;
      b.onclick = () => applyPresetSkin(id);
      presetRow.appendChild(b);
    }
    // Saved skins select.
    const savedSel = $('skin-saved-select');
    savedSel.innerHTML = '';
    const unsaved = document.createElement('option');
    unsaved.value = '';
    unsaved.textContent = s.customSkins.length ? '— pick a saved skin —' : '(none saved yet)';
    savedSel.appendChild(unsaved);
    for (const entry of s.customSkins) {
      const opt = document.createElement('option');
      opt.value = entry.id;
      opt.textContent = entry.skin.name;
      savedSel.appendChild(opt);
    }
    savedSel.value = s.activeCustomSkinId || '';
    const nameInput = $('skin-name');
    if (document.activeElement !== nameInput) nameInput.value = skin.name;
    $('skin-status').textContent = skinStatusText();
    // 4K/7K editing toggle.
    $('skin-keys-4').classList.toggle('active', keys === 4);
    $('skin-keys-7').classList.toggle('active', keys === 7);
    // Lane + receptor color grids for the editing key mode.
    const laneGrid = $('skin-lane-colors');
    laneGrid.innerHTML = '';
    const laneList = keys === 7 ? skin.laneColors7 : skin.laneColors4;
    laneList.forEach((c, lane) => {
      laneGrid.appendChild(colorCell('Lane ' + (lane + 1), c, v => {
        laneList[lane] = v;
        if (skin.receptorFollowLane) renderSkinEditorLight();
        skinChanged();
      }));
    });
    $('skin-receptor-follow').checked = skin.receptorFollowLane;
    const recGrid = $('skin-receptor-colors');
    recGrid.innerHTML = '';
    recGrid.style.display = skin.receptorFollowLane ? 'none' : '';
    const recList = keys === 7 ? skin.receptorColors7 : skin.receptorColors4;
    recList.forEach((c, lane) => {
      recGrid.appendChild(colorCell('Receptor ' + (lane + 1), c, v => {
        recList[lane] = v; skinChanged();
      }));
    });
    // Shapes / playfield / effects controls.
    const setVal = (id, v) => { const el = $(id); if (el) el.value = v; };
    const setCheck = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
    setVal('skin-note-shape', skin.noteShape);
    setVal('skin-receptor-style', skin.receptorStyle);
    setVal('skin-receptor-size', skin.receptorSize);
    $('skin-receptor-size-val').textContent = Number(skin.receptorSize).toFixed(2) + 'x';
    setVal('skin-pf-color', skin.playfield.color);
    setVal('skin-pf-opacity', skin.playfield.opacity);
    setCheck('skin-tint-alternate', skin.laneTint.alternate);
    setVal('skin-tint-color', skin.laneTint.color);
    setVal('skin-tint-opacity', skin.laneTint.opacity);
    setCheck('skin-sep-show', skin.laneSeparators.show);
    setVal('skin-sep-color', skin.laneSeparators.color);
    setVal('skin-sep-opacity', skin.laneSeparators.opacity);
    setCheck('skin-jline-show', skin.judgementLine.show);
    setVal('skin-jline-style', skin.judgementLine.style);
    setVal('skin-jline-color', skin.judgementLine.color);
    setVal('skin-jline-opacity', skin.judgementLine.opacity);
    const jGrid = $('skin-judgement-colors');
    jGrid.innerHTML = '';
    for (const name of skinCore.JUDGEMENT_NAMES) {
      jGrid.appendChild(colorCell(name, skin.judgementColors[name], v => {
        skin.judgementColors[name] = v; skinChanged();
      }));
    }
    setVal('skin-combo-color', skin.comboColor);
    setVal('skin-hit-effect', skin.hitEffect);
    setVal('skin-hit-effect-mode', skin.hitEffectColorMode);
    setVal('skin-hit-effect-color', skin.hitEffectColor);
    renderSkinImageLaneOptions();
    renderSkinImageList();
  }
  /* Re-render only grids that mirror other controls (color pickers
   * keep focus/drag while the native picker is open). */
  function renderSkinEditorLight() { /* preview redraw covers feedback */ }

  function renderSkinImageLaneOptions() {
    const slot = $('skin-image-slot').value;
    const laneSel = $('skin-image-lane');
    const prev = laneSel.value;
    laneSel.innerHTML = '<option value="all">All lanes</option>';
    if (slot === 'tap' || slot === 'receptor') {
      for (let lane = 0; lane < 7; lane++) {
        const opt = document.createElement('option');
        opt.value = String(lane);
        opt.textContent = 'Lane ' + (lane + 1) + ' only';
        laneSel.appendChild(opt);
      }
    }
    laneSel.value = [...laneSel.options].some(o => o.value === prev) ? prev : 'all';
    laneSel.disabled = !(slot === 'tap' || slot === 'receptor');
  }

  function bindSkinEditor() {
    const skin = () => activeSkin();
    $('skin-saved-select').onchange = e => { if (e.target.value) loadSavedSkin(e.target.value); };
    $('skin-name').addEventListener('input', e => {
      skin().name = e.target.value.slice(0, 60) || skin().name;
      $('skin-status').textContent = skinStatusText();
      saveDataSoon();
    });
    $('skin-save').onclick = saveSkin;
    $('skin-duplicate').onclick = duplicateSkin;
    $('skin-delete').onclick = deleteSavedSkin;
    $('skin-export').onclick = exportSkinFile;
    $('skin-import').onclick = importSkinFile;
    $('skin-reset').onclick = () => applyPresetSkin(skin().basePreset);
    $('skin-keys-4').onclick = () => { state.skinPreviewKeys = 4; renderSkinEditor(); drawSettingsPreview(); };
    $('skin-keys-7').onclick = () => { state.skinPreviewKeys = 7; renderSkinEditor(); drawSettingsPreview(); };
    $('skin-receptor-follow').onchange = e => {
      skin().receptorFollowLane = e.target.checked;
      renderSkinEditor(); skinChanged();
    };
    const select = (id, apply) => { $(id).onchange = e => { apply(e.target.value); skinChanged(); }; };
    const range = (id, apply) => { $(id).oninput = e => { apply(Number(e.target.value)); skinChanged(); }; };
    const color = (id, apply) => { $(id).oninput = e => { apply(e.target.value); skinChanged(); }; };
    const check = (id, apply) => { $(id).onchange = e => { apply(e.target.checked); skinChanged(); }; };
    select('skin-note-shape', v => { skin().noteShape = v; });
    select('skin-receptor-style', v => { skin().receptorStyle = v; });
    range('skin-receptor-size', v => {
      skin().receptorSize = v;
      $('skin-receptor-size-val').textContent = v.toFixed(2) + 'x';
    });
    color('skin-pf-color', v => { skin().playfield.color = v; });
    range('skin-pf-opacity', v => { skin().playfield.opacity = v; });
    check('skin-tint-alternate', v => { skin().laneTint.alternate = v; });
    color('skin-tint-color', v => { skin().laneTint.color = v; });
    range('skin-tint-opacity', v => { skin().laneTint.opacity = v; });
    check('skin-sep-show', v => { skin().laneSeparators.show = v; });
    color('skin-sep-color', v => { skin().laneSeparators.color = v; });
    range('skin-sep-opacity', v => { skin().laneSeparators.opacity = v; });
    check('skin-jline-show', v => { skin().judgementLine.show = v; });
    select('skin-jline-style', v => { skin().judgementLine.style = v; });
    color('skin-jline-color', v => { skin().judgementLine.color = v; });
    range('skin-jline-opacity', v => { skin().judgementLine.opacity = v; });
    color('skin-combo-color', v => { skin().comboColor = v; });
    select('skin-hit-effect', v => { skin().hitEffect = v; });
    select('skin-hit-effect-mode', v => { skin().hitEffectColorMode = v; });
    color('skin-hit-effect-color', v => { skin().hitEffectColor = v; });
    $('skin-image-slot').onchange = renderSkinImageLaneOptions;
    $('skin-image-pick').onclick = () => $('file-skin-image').click();
    $('file-skin-image').addEventListener('change', e => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) importSkinImageFile(f);
    });
    const drop = $('skin-image-drop');
    drop.addEventListener('dragover', e => {
      e.preventDefault(); e.stopPropagation();
      drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      drop.classList.remove('dragover');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) importSkinImageFile(f);
    });
    window.BF.skinRender.setOnImageReady(() => drawSettingsPreview());
  }
  window.BF.skinEditor = {
    applyPreset: applyPresetSkin, loadSaved: loadSavedSkin, save: saveSkin,
    duplicate: duplicateSkin, deleteSaved: deleteSavedSkin,
    exportText: exportSkinText, importText: importSkinText,
    reset: () => applyPresetSkin(activeSkin().basePreset),
    setImage: setSkinImage, importImageFile: importSkinImageFile,
    setPreviewKeys: keys => { state.skinPreviewKeys = keys === 7 ? 7 : 4; renderSkinEditor(); drawSettingsPreview(); },
    render: renderSkinEditor
  };

  /* Mini highway preview: draws the active skin exactly as gameplay
   * does (shapes, images, playfield, receptors, judgement/combo
   * colors, hit effect) for the 4K/7K mode being edited. */
  function drawSettingsPreview() {
    const cv = $('settings-preview-canvas');
    if (!cv) return;
    // v1.7.3: don't paint the hidden preview canvas at launch /
    // on every global settings apply — only when Settings is open.
    if (!$('screen-settings').classList.contains('active')) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height, s = state.settings;
    const skin = s.activeSkin || skinCore.presetSkin(s.skin);
    const theme = config.ACCENT_THEMES.find(t => t.id === skin.basePreset) || config.ACCENT_THEMES[0];
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, theme.accent2); grad.addColorStop(0.55, theme.accent); grad.addColorStop(1, '#090614');
    if (s.bgBlur > 0) ctx.filter = 'blur(' + Math.min(16, s.bgBlur) + 'px)';
    ctx.fillStyle = grad; ctx.fillRect(-20, -20, W + 40, H + 40);
    ctx.filter = 'none';
    ctx.fillStyle = 'rgba(5,3,14,' + s.bgDim + ')'; ctx.fillRect(0, 0, W, H);
    const keys = state.skinPreviewKeys === 7 ? 7 : 4;
    const laneW = Math.min((keys === 7 ? 38 : 58) * s.laneWidthScale, (W * 0.92) / keys);
    const fieldW = laneW * keys, fieldX = (W - fieldW) / 2;
    const receptorY = H * 0.86;
    const laneColor = lane => skinCore.laneColor(skin, keys, lane);
    if (skin.playfield.opacity > 0) {
      ctx.fillStyle = skinCore.hexToRgba(skin.playfield.color, skin.playfield.opacity);
      window.BF.skinRender.roundRectPath(ctx, fieldX - 4, -14, fieldW + 8, receptorY + 48, 16);
      ctx.fill();
    }
    for (let lane = 0; lane < keys; lane++) {
      const x = fieldX + lane * laneW;
      if (skin.laneTint.alternate && lane % 2) {
        ctx.fillStyle = skinCore.hexToRgba(skin.laneTint.color, skin.laneTint.opacity);
        ctx.fillRect(x, 0, laneW, receptorY + 30);
      } else {
        ctx.fillStyle = lane % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.02)';
        ctx.fillRect(x, 0, laneW, receptorY + 30);
      }
      if (skin.laneSeparators.show) {
        ctx.strokeStyle = skinCore.hexToRgba(skin.laneSeparators.color, skin.laneSeparators.opacity);
        ctx.strokeRect(x + 0.5, -10, laneW - 1, receptorY + 40);
      }
    }
    const noteH = 22 * s.noteSize; // live preview matches larger notes
    const glow = s.effects !== 'off' && !s.reduceMotion;
    const demo = keys === 7
      ? [[0, 0.14], [2, 0.26], [6, 0.5], [1, 0.62], [4, 0.74], [3, 0.9]]
      : [[0, 0.14], [1, 0.26], [3, 0.58], [0, 0.68], [2, 0.78], [1, 0.92]];
    // One demo hold so head/body/tail styling is visible.
    const holdLane = keys === 7 ? 5 : 2;
    const holdTop = receptorY * 0.30, holdBottom = receptorY * 0.52;
    window.BF.skinRender.drawHoldBody(ctx, skin, {
      x: fieldX + holdLane * laneW + 4, w: laneW - 8,
      topY: holdTop, bottomY: holdBottom, noteSize: s.noteSize,
      color: laneColor(holdLane), lane: holdLane, holding: false
    });
    window.BF.skinRender.drawNote(ctx, skin, {
      x: fieldX + holdLane * laneW + 4, y: holdTop, w: laneW - 8, h: noteH,
      color: laneColor(holdLane), lane: holdLane, slot: 'holdTail', glow
    });
    window.BF.skinRender.drawNote(ctx, skin, {
      x: fieldX + holdLane * laneW + 4, y: holdBottom, w: laneW - 8, h: noteH,
      color: laneColor(holdLane), lane: holdLane, slot: 'holdHead', glow
    });
    for (const [lane, frac] of demo) {
      window.BF.skinRender.drawNote(ctx, skin, {
        x: fieldX + lane * laneW + 4, y: receptorY * frac, w: laneW - 8, h: noteH,
        color: laneColor(lane), lane, slot: 'tap', glow
      });
    }
    if (s.laneCover > 0) {
      const coverH = receptorY * s.laneCover;
      const cg = ctx.createLinearGradient(0, 0, 0, coverH);
      cg.addColorStop(0, 'rgba(8,5,20,0.98)');
      cg.addColorStop(1, 'rgba(8,5,20,0)');
      ctx.fillStyle = cg; ctx.fillRect(fieldX - 4, 0, fieldW + 8, coverH);
    }
    // Hit-effect sample on lane 2's receptor.
    const fxLane = Math.min(1, keys - 1);
    const fxColor = skinCore.hitEffectColor(skin, keys, fxLane);
    if (glow && skin.hitEffect === 'ring') {
      ctx.strokeStyle = skinCore.hexToRgba(fxColor, 0.8); ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(fieldX + fxLane * laneW + laneW / 2, receptorY, laneW * 0.45, 18, 0, 0, Math.PI * 2);
      ctx.stroke(); ctx.lineWidth = 1;
    } else if (glow && skin.hitEffect === 'flash') {
      ctx.fillStyle = skinCore.hexToRgba(fxColor, 0.3);
      ctx.fillRect(fieldX + fxLane * laneW, receptorY - 56, laneW, 88);
    } else if (glow && skin.hitEffect === 'burst') {
      ctx.fillStyle = fxColor;
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(fieldX + fxLane * laneW + laneW / 2 + Math.cos(a) * laneW * 0.42,
          receptorY + Math.sin(a) * 20 - 8, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (skin.judgementLine.show) {
      ctx.save();
      ctx.strokeStyle = skinCore.hexToRgba(skin.judgementLine.color, skin.judgementLine.opacity);
      ctx.lineWidth = 2;
      if (skin.judgementLine.style === 'dashed') ctx.setLineDash([8, 6]);
      if (skin.judgementLine.style === 'glow') {
        ctx.shadowColor = skin.judgementLine.color; ctx.shadowBlur = 10;
      }
      ctx.beginPath(); ctx.moveTo(fieldX, receptorY); ctx.lineTo(fieldX + fieldW, receptorY); ctx.stroke();
      ctx.restore();
    }
    const binds = keys === 7 ? s.keybinds7 : s.keybinds4;
    for (let lane = 0; lane < keys; lane++) {
      const x = fieldX + lane * laneW + 3, w = laneW - 6;
      window.BF.skinRender.drawReceptor(ctx, skin, {
        x, y: receptorY, w, h: noteH,
        color: skinCore.receptorColor(skin, keys, lane), lane,
        down: lane === fxLane, pulse: lane === fxLane ? 0.7 : 0
      });
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = '700 11px "Segoe UI", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(window.BF.game.keyLabel(binds[lane]), x + w / 2, receptorY + 28);
    }
    if (s.showCombo) {
      ctx.fillStyle = skin.comboColor; ctx.textAlign = 'center';
      ctx.font = '900 ' + Math.round(34 * s.comboSize) + 'px "Segoe UI", sans-serif';
      ctx.fillText('128', W / 2, H * s.judgementY - 34);
      ctx.font = '700 10px "Segoe UI", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText('COMBO', W / 2, H * s.judgementY - 20);
    }
    ctx.fillStyle = skin.judgementColors.Perfect; ctx.textAlign = 'center';
    ctx.font = '900 ' + Math.round(22 * s.judgementSize) + 'px "Segoe UI", sans-serif';
    ctx.fillText('PERFECT', W / 2, H * s.judgementY + 14);
    if (s.showEarlyLate) {
      ctx.font = '600 11px "Segoe UI", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText('LATE 32ms', W / 2, H * s.judgementY + 32);
    }
    if (s.showHitError) {
      const errW = 170, errX = (W - errW) / 2, errY = H - 18;
      ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(errX, errY, errW, 3);
      ctx.fillStyle = '#ffd166'; ctx.fillRect(W / 2 - 1, errY - 3, 2, 9);
      ctx.fillStyle = '#2ee6a8'; ctx.fillRect(W / 2 + 14, errY - 2, 2, 7);
    }
    if (s.showFps) {
      ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = '600 11px Consolas, monospace'; ctx.fillText('FPS cap: ' + logic.fpsCapLabel(s.fpsCap).replace(' (vsync)', ''), W - 12, 18);
    }
  }
  window.BF.drawSettingsPreview = drawSettingsPreview;

  function bindKeyButton(btn, getCode, setCode) {
    btn.className = 'keybind';
    btn.textContent = window.BF.game.keyLabel(getCode());
    btn.onclick = () => {
      btn.classList.add('listening');
      btn.textContent = '…';
      const handler = e => {
        e.preventDefault(); e.stopPropagation();
        window.removeEventListener('keydown', handler, true);
        if (e.code !== 'Escape' || getCode() === 'Escape') setCode(e.code);
        saveDataSoon(); updateKeysHint(); renderKeybinds(); drawSettingsPreview();
        const dups = logic.duplicateBinds(state.settings);
        if (dups.length) toast('Heads up: ' + dups.map(window.BF.game.keyLabel).join(', ') +
          ' is bound more than once in the same key set.');
      };
      window.addEventListener('keydown', handler, true);
    };
    return btn;
  }
  function renderKeybinds() {
    const dups = logic.duplicateBinds(state.settings);
    for (const [id, binds] of [['keybinds4', state.settings.keybinds4], ['keybinds7', state.settings.keybinds7]]) {
      const box = $(id);
      box.innerHTML = '';
      binds.forEach((code, lane) => {
        const btn = bindKeyButton(document.createElement('button'),
          () => binds[lane], code2 => { binds[lane] = code2; });
        btn.title = 'Lane ' + (lane + 1) + ' — click, then press a key';
        if (dups.includes(code)) btn.classList.add('dup');
        box.appendChild(btn);
      });
    }
    for (const [id, field] of [['keybind-pause', 'pauseKey'], ['keybind-restart', 'restartKey']]) {
      const box = $(id);
      box.innerHTML = '';
      const btn = bindKeyButton(document.createElement('button'),
        () => state.settings[field], code => { state.settings[field] = code; });
      if (dups.includes(state.settings[field])) btn.classList.add('dup');
      box.appendChild(btn);
    }
    const warn = $('keybind-warning');
    if (warn) warn.textContent = dups.length
      ? '⚠️ Duplicate bind: ' + dups.map(window.BF.game.keyLabel).join(', ') +
        ' — the same key is assigned twice in one key set.'
      : '';
  }

  /* Offset calibration: 16 beats at 120 BPM, tap along, median error. */
  const calibration = { running: false, beats: [], errors: [], timers: [], suggested: null };
  function stopCalibration(message) {
    calibration.timers.forEach(clearTimeout);
    calibration.timers = [];
    calibration.running = false;
    $('cal-tap').disabled = true;
    $('cal-tap').classList.remove('beat');
    $('btn-calibrate').disabled = false;
    if (message) $('cal-status').textContent = message;
  }
  function startCalibration() {
    stopCalibration();
    calibration.errors = [];
    calibration.suggested = null;
    $('btn-cal-apply').hidden = true;
    window.BF.audio.ensureCtx();
    window.BF.audio.setVolumes(state.settings.musicVolume, state.settings.sfxVolume, state.settings.masterVolume);
    const beatMs = 500, count = 16, startAt = performance.now() + 800;
    calibration.beats = Array.from({ length: count }, (_, i) => startAt + i * beatMs);
    calibration.running = true;
    $('btn-calibrate').disabled = true;
    $('cal-tap').disabled = false;
    $('cal-status').textContent = 'Tap on each beat… 0/' + count;
    const latencyMs = window.BF.audio.outputLatencyMs();
    calibration.beats.forEach((t, i) => {
      calibration.timers.push(setTimeout(() => {
        window.BF.audio.click(i % 4 === 0);
        // Flash when the click is heard, not when scheduled, so the
        // visual and audio cues agree.
        setTimeout(() => {
          $('cal-tap').classList.add('beat');
          setTimeout(() => $('cal-tap').classList.remove('beat'), 130);
        }, latencyMs);
      }, Math.max(0, t - performance.now())));
    });
    calibration.timers.push(setTimeout(() => {
      const result = logic.calibrationOffset(calibration.errors, state.settings.offsetMs, latencyMs);
      if (result.taps < 6) {
        stopCalibration('Only ' + result.taps + ' taps registered — run it again and tap every beat.');
        return;
      }
      calibration.suggested = result.suggestedOffsetMs;
      $('btn-cal-apply').hidden = false;
      $('btn-cal-apply').textContent = 'Apply suggested offset (' + result.suggestedOffsetMs + 'ms)';
      stopCalibration('Median tap error ' + (result.medianErrorMs >= 0 ? '+' : '') + result.medianErrorMs +
        'ms over ' + result.taps + ' taps; ' + Math.round(latencyMs) +
        'ms of that is output latency (auto-compensated), residual ' +
        (result.residualMs >= 0 ? '+' : '') + result.residualMs +
        'ms → suggested offset ' + result.suggestedOffsetMs +
        'ms (current ' + state.settings.offsetMs + 'ms).');
    }, startAt + count * beatMs - performance.now() + 350));
  }
  function calibrationTap() {
    if (!calibration.running) return;
    const now = performance.now();
    let nearest = null, best = Infinity;
    for (const t of calibration.beats) {
      if (Math.abs(now - t) < Math.abs(best)) { best = now - t; nearest = t; }
    }
    if (nearest == null || Math.abs(best) > 240) return;
    calibration.errors.push(Math.round(best));
    $('cal-status').textContent = 'Tap on each beat… ' + calibration.errors.length + '/16' +
      ' (last ' + (best >= 0 ? '+' : '') + Math.round(best) + 'ms)';
  }

  function bindSettings() {
    const s = () => state.settings;
    const changed = () => { renderSettingsLabels(); applySettingsGlobal(); saveDataSoon(); };
    const range = (id, field, parse) => {
      $(id).oninput = e => { s()[field] = parse ? parse(e.target.value) : Number(e.target.value); changed(); };
    };
    const check = (id, field, after) => {
      $(id).onchange = e => { s()[field] = e.target.checked; changed(); if (after) after(e.target.checked); };
    };
    const select = (id, field, parse) => {
      $(id).onchange = e => { s()[field] = parse ? parse(e.target.value) : e.target.value; changed(); };
    };
    // Bias picker (settings rail, visible on every tab).
    $('bias-artist-select').onchange = e => setBiasArtist(e.target.value);
    const applyCustomBias = () => {
      const name = logic.sanitizeBiasArtist($('bias-artist-custom').value);
      if (name) setBiasArtist(name);
    };
    $('bias-artist-apply').onclick = applyCustomBias;
    $('bias-artist-custom').addEventListener('keydown', e => {
      if (e.code === 'Enter') { e.preventDefault(); applyCustomBias(); }
    });
    // Tabs
    document.querySelectorAll('.settings-tab').forEach(tab => {
      tab.onclick = () => {
        document.querySelectorAll('.settings-tab').forEach(t => t.classList.toggle('active', t === tab));
        document.querySelectorAll('.settings-panel').forEach(p =>
          p.classList.toggle('active', p.dataset.panel === tab.dataset.tab));
        drawSettingsPreview();
      };
    });
    range('set-scroll', 'scrollSpeed');
    range('set-offset', 'offsetMs', v => Math.round(Number(v)));
    range('set-judgement-y', 'judgementY');
    range('set-combo-size', 'comboSize');
    range('set-judgement-size', 'judgementSize');
    range('set-lane-cover', 'laneCover');
    select('set-countdown', 'countdownMs', Number);
    select('set-countin', 'countInBeats', Number);
    range('set-countin-vol', 'countInVolume');
    check('set-earlylate', 'showEarlyLate');
    check('set-hiterror', 'showHitError');
    check('set-showcombo', 'showCombo');
    check('set-nofail', 'noFail', v => { $('mod-nofail').checked = v; });
    $('btn-calibrate').onclick = startCalibration;
    $('cal-tap').onclick = calibrationTap;
    window.addEventListener('keydown', e => {
      if (calibration.running && e.code === 'Space') { e.preventDefault(); calibrationTap(); }
    });
    $('btn-cal-apply').onclick = () => {
      if (calibration.suggested == null) return;
      s().offsetMs = calibration.suggested;
      $('set-offset').value = s().offsetMs;
      $('btn-cal-apply').hidden = true;
      $('cal-status').textContent = 'Offset set to ' + s().offsetMs + 'ms. Play a stage and fine-tune if needed.';
      changed();
    };
    // Graphics
    $('set-skin').innerHTML = (adminRedesign()
      ? [{ id: 'photocard-binder', name: 'Photocard Binder' }]
      : config.ACCENT_THEMES).map(t =>
      '<option value="' + t.id + '">' + t.name + '</option>').join('');
    $('set-skin').onchange = e => applyPresetSkin(e.target.value);
    $('btn-customize-skin').onclick = () => {
      document.querySelector('[data-tab="skin"]').click();
    };
    bindSkinEditor();
    $('ed-accent').innerHTML = $('set-skin').innerHTML;
    select('set-effects', 'effects');
    range('set-bgdim', 'bgDim');
    range('set-bgblur', 'bgBlur', Number);
    range('set-note-size', 'noteSize');
    range('set-lane-width', 'laneWidthScale');
    range('set-ui-scale', 'uiScale');
    $('set-fps-cap').onchange = e => {
      s().fpsCap = e.target.value;
      changed();
      updateFpsCapUi();
      if (logic.fpsCapNeedsRestart(s().fpsCap, state.appliedFpsCap)) {
        toast('FPS cap saved — restart Bias Beat to apply ' +
          logic.fpsCapLabel(s().fpsCap) + '.');
      }
    };
    $('btn-fps-restart').onclick = async () => {
      await flushSave();
      if (window.biasBeatAPI && window.biasBeatAPI.relaunchApp) {
        await window.biasBeatAPI.relaunchApp();
      }
    };
    check('set-fps', 'showFps');
    check('set-reduce-motion', 'reduceMotion');
    $('set-shorts').onchange = e =>
      setShortsMode(e.target.checked, e.target.checked ? 'shorts' : 'landscape');
    $('btn-shorts-1080').onclick = () => setShortsMode(true, 'shorts');
    $('btn-shorts-fit').onclick = () => setShortsMode(true, 'fit');
    $('btn-shorts-exit').onclick = () => setShortsMode(false, 'landscape');
    $('set-fullscreen').onchange = async e => {
      s().fullscreen = e.target.checked;
      changed();
      if (window.biasBeatAPI && window.biasBeatAPI.setFullscreen) {
        s().fullscreen = await window.biasBeatAPI.setFullscreen(s().fullscreen);
      } else if (s().fullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen().catch(() => {});
      } else if (!s().fullscreen && document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      $('set-fullscreen').checked = s().fullscreen;
      saveDataSoon();
    };
    // Audio
    range('set-master-vol', 'masterVolume');
    range('set-music-vol', 'musicVolume');
    range('set-sfx-vol', 'sfxVolume');
    range('set-preview-vol', 'previewVolume');
    // Two built-ins (Stream Pop default + Creamy Keyboard);
    // picking one previews it. Custom file import overrides both.
    updateHitsoundDesc();
    $('set-hitsound').onchange = e => {
      s().hitsoundStyle = window.BF.hitsound.normalizeHitsoundStyle(e.target.value);
      changed();
      updateHitsoundDesc();
      const test = $('btn-test-hitsound');
      if (test) test.click();
    };
    $('btn-import-hitsound').onclick = () => $('hitsound-file').click();
    $('hitsound-file').onchange = async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const status = $('hitsound-custom-status');
      const fail = msg => { if (status) status.textContent = msg; };
      if (file.size > window.BF.hitsound.CUSTOM_HITSOUND_MAX_BYTES) {
        fail('That file is over 2 MB — hit sounds should be a short clip (30–150 ms).');
        return;
      }
      const dataUrl = await new Promise(resolve => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => resolve('');
        r.readAsDataURL(file);
      });
      // Browsers sometimes report .wav as '' or octet-stream; normalize by extension.
      let normalized = dataUrl;
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const mimeByExt = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4' };
      if (mimeByExt[ext]) {
        normalized = dataUrl.replace(/^data:[^;]*;base64,/, 'data:' + mimeByExt[ext] + ';base64,');
      }
      const clean = window.BF.hitsound.sanitizeCustomHitsound(
        { name: file.name, dataUrl: normalized });
      if (!clean) {
        fail('Could not use that file — use a .wav, .mp3, .ogg or .m4a under 2 MB.');
        return;
      }
      s().customHitsound = clean;
      changed();
      updateHitsoundDesc();
      const test = $('btn-test-hitsound');
      if (test) test.click();
    };
    $('btn-remove-hitsound').onclick = () => {
      s().customHitsound = null;
      changed();
      updateHitsoundDesc();
    };
    $('btn-test-hitsound').onclick = async () => {
      window.BF.audio.ensureCtx();
      if (window.BF.audio.ctx.state === 'suspended') {
        await window.BF.audio.ctx.resume().catch(() => {});
      }
      applySettingsGlobal();
      // Stream + chord, judged at gameplay density
      // (single hits hide muddiness/clipping), not just in isolation.
      const seq = [
        { at: 0, judgement: 'Perfect' }, { at: 160, judgement: 'Perfect' },
        { at: 320, judgement: 'Marvelous' }, { at: 480, judgement: 'Great' },
        { at: 720, judgement: 'Perfect' }, { at: 720, judgement: 'Perfect' },
        { at: 720, judgement: 'Perfect' }, { at: 720, judgement: 'Perfect' }
      ];
      for (const s of seq) {
        setTimeout(() => window.BF.audio.hitSound({ judgement: s.judgement }), s.at);
      }
    };
    check('set-mute-blur', 'muteOnBlur', v => { if (!v) window.BF.audio.setMuted(false); });
    window.addEventListener('blur', () => {
      if (state.settings.muteOnBlur) window.BF.audio.setMuted(true);
    });
    window.addEventListener('focus', () => window.BF.audio.setMuted(false));
    // Controls
    $('btn-reset-keys').onclick = () => {
      s().keybinds4 = logic.DEFAULT_SETTINGS.keybinds4.slice();
      s().keybinds7 = logic.DEFAULT_SETTINGS.keybinds7.slice();
      s().pauseKey = logic.DEFAULT_SETTINGS.pauseKey;
      s().restartKey = logic.DEFAULT_SETTINGS.restartKey;
      renderKeybinds(); updateKeysHint(); changed();
    };
    // General
    check('set-auto-update', 'autoCheckUpdates');
    $('set-admin-channel').onchange = async e => {
      // Public builds never show this toggle; if it is somehow
      // fired anyway (DOM tampering), refuse and stay stable.
      if (config.ADMIN_BUILD !== true) {
        s().adminTestChannel = false;
        e.target.checked = false;
        refreshAdminChannelUi();
        return;
      }
      // Capture before changed()/refresh resets shortsMode.
      const wasShorts = state.settings.shortsMode;
      const on = e.target.checked;
      s().adminTestChannel = on;
      changed();
      // Turning admin off hides Shorts immediately; if it was on,
      // exit portrait and restore the landscape window.
      if (!on && wasShorts) await setShortsMode(false, 'landscape');
      renderSettings();
      // Apply the channel in main first, then check immediately so
      // turning it on fetches the newest test build and turning it
      // off on a test build offers the return to stable.
      if (window.biasBeatAPI && window.biasBeatAPI.setAdminTestChannel) {
        await window.biasBeatAPI.setAdminTestChannel(s().adminTestChannel);
        renderUpdateStatus(await window.biasBeatAPI.checkForUpdates());
      }
    };
    $('btn-open-library').onclick = async () => {
      if (window.biasBeatAPI && window.biasBeatAPI.openLibrary) await window.biasBeatAPI.openLibrary();
      else window.open(config.LIBRARY_URL, '_blank');
    };
    $('btn-open-userdata').onclick = async () => {
      if (window.biasBeatAPI && window.biasBeatAPI.openUserData) {
        const ok = await window.biasBeatAPI.openUserData();
        if (ok !== true) toast('Could not open folder: ' + ok);
      } else toast('User-data folder is only available in the installed app.');
    };
    $('btn-open-maps').onclick = async () => {
      const ok = await window.BF.storage.openMapsFolder();
      if (ok === null) toast('Maps folder is only available in the installed app.');
      else if (ok !== true) toast('Could not open maps folder: ' + ok);
    };
    $('btn-refresh-maps').onclick = async () => {
      const changed = await rescanMaps({ force: true, manual: true });
      toast(changed ? 'Maps refreshed from the maps folder.'
        : 'Maps are already up to date.');
    };
    $('btn-export-settings').onclick = async () => {
      const content = JSON.stringify({ app: config.APP_NAME, version: config.APP_VERSION,
        settings: state.settings }, null, 2);
      if (window.biasBeatAPI && window.biasBeatAPI.exportSettings) {
        const saved = await window.biasBeatAPI.exportSettings(content);
        if (saved) toast('Settings exported to ' + saved);
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
        a.download = 'bias-beat-settings.json'; a.click();
        URL.revokeObjectURL(a.href);
      }
    };
    $('btn-import-settings').onclick = async () => {
      try {
        let text = null;
        if (window.biasBeatAPI && window.biasBeatAPI.importSettings) {
          text = await window.biasBeatAPI.importSettings();
        } else {
          const file = await new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'file'; input.accept = '.json,application/json';
            input.onchange = () => resolve(input.files[0] || null);
            input.click();
          });
          if (file) text = await file.text();
        }
        if (!text) return;
        const parsed = JSON.parse(text);
        state.settings = logic.mergeSettings(parsed.settings || parsed, config.APP_VERSION, config.ADMIN_BUILD);
        renderSettings(); updateKeysHint(); saveDataSoon();
        if (!shortsAllowed() && window.biasBeatAPI &&
            window.biasBeatAPI.setPortraitWindow) {
          window.biasBeatAPI.setPortraitWindow('landscape');
        }
        toast('Settings imported.');
      } catch (e) { toast('Could not import settings: ' + e.message); }
    };
    $('btn-reset-settings').onclick = async () => {
      const ok = await window.BF.confirmModal('Reset all settings?',
        'Scroll speed, offset, volumes, skin, effects, keybinds and everything else ' +
        'go back to defaults. Your maps and scores are untouched.');
      if (!ok) return;
      state.settings = logic.mergeSettings(null, config.APP_VERSION, config.ADMIN_BUILD);
      renderSettings(); updateKeysHint(); saveDataSoon();
      if (window.biasBeatAPI && window.biasBeatAPI.setFullscreen) {
        await window.biasBeatAPI.setFullscreen(false);
      }
      if (window.biasBeatAPI && window.biasBeatAPI.setPortraitWindow) {
        await window.biasBeatAPI.setPortraitWindow('landscape');
      }
      toast('Settings reset to defaults.');
    };
    // Stage mods (stage screen) stay in sync with settings.
    $('mod-rate').onchange = e => { s().rate = window.BF.logic.sanitizeRate(e.target.value); e.target.value = String(s().rate); saveDataSoon(); };
    $('mod-mirror').onchange = e => { s().mirror = e.target.checked; saveDataSoon(); };
    $('mod-random').onchange = e => { s().random = e.target.checked; saveDataSoon(); };
    $('mod-nofail').onchange = e => {
      s().noFail = e.target.checked;
      $('set-nofail').checked = s().noFail;
      saveDataSoon();
    };
  }

  /* Lazy one-time init (v1.7.3): editor/settings bindings are
   * only needed when those screens open; idle preload after the
   * binder paints so first click is still instant. */
  let editorInited = false;
  function ensureEditorInit() {
    if (editorInited) return;
    editorInited = true;
    window.BF.editor.init();
  }
  window.BF.ensureEditorInit = ensureEditorInit;
  let settingsInited = false;
  function ensureSettingsInit() {
    if (settingsInited) return;
    settingsInited = true;
    bindSettings();
    renderSettings();
    initUpdates();
  }
  window.BF.ensureSettingsInit = ensureSettingsInit;

  /* ---------- init ---------- */
  async function init() {
    document.title = config.APP_NAME;
    $('app-name').textContent = config.APP_NAME;
    $('app-tagline').textContent = config.APP_TAGLINE;
    try {
      const saved = await window.BF.storage.loadData();
      if (saved) {
        state.settings = logic.mergeSettings(saved.settings, config.APP_VERSION, config.ADMIN_BUILD);
        state.scores = saved.scores || {};
        state.account = window.BF.leaderboard.sanitizeAccount(saved.account);
        state.scoreQueue = window.BF.leaderboard.sanitizeQueue(saved.scoreQueue);
        state.submittedScores =
          window.BF.leaderboard.sanitizeSubmitted(saved.submittedScores);
        state.favourites = logic.sanitizeFavourites(saved.favourites);
        state.customMaps = Array.isArray(saved.customMaps) ? saved.customMaps : [];
        markMapsClean();
        if (saved.mapFileErrors && saved.mapFileErrors.length) {
          setTimeout(() => reportMapFileErrors(saved.mapFileErrors), 600);
        }
        state.tutorialDone = saved.tutorialDone && typeof saved.tutorialDone === 'object' ? saved.tutorialDone : {};
        state.seenTutorialPrompt = !!saved.seenTutorialPrompt;
      }
    } catch (e) { /* first run */ }

    if (window.biasBeatAPI && window.biasBeatAPI.appInfo) {
      try {
        const info = await window.biasBeatAPI.appInfo();
        if (info && info.appliedFpsCap) state.appliedFpsCap = info.appliedFpsCap;
        // Smoke runs must never hit the real library; the smoke
        // installs a mock fetch before exercising leaderboards.
        if (info && info.smoke) {
          spotlightNetworkOff = true;
          if (window.BF.leaderboardClient) {
            window.BF.leaderboardClient.setNetworkEnabled(false);
          }
        }
      } catch (e) { /* display default */ }
    }
    // v1.7.3 launch: paint the binder first. Editor bindings,
    // settings DOM and update wiring load on first use (or idle),
    // instead of blocking first paint. Global settings that affect
    // the stage (accent, reduce-motion, zoom, volumes) apply now;
    // the hidden settings preview canvas is not painted.
    applySettingsGlobal();
    if (state.settings.shortsMode) {
      /* Persisted Shorts mode: restore the 9:16 window on launch. */
      setShortsMode(true, 'shorts');
    } else if (state.settings.fullscreen && window.biasBeatAPI && window.biasBeatAPI.setFullscreen) {
      window.biasBeatAPI.setFullscreen(true);
    }
    // Account restore + queue flush run in the background; the
    // binder paints first and panels fill in when the library answers.
    if (window.BF.leaderboardClient) window.BF.leaderboardClient.init();
    renderSongList();
    refreshLibrarySpotlight(); // background; tile updates on answer
    const idle = window.requestIdleCallback
      ? cb => requestIdleCallback(cb, { timeout: 2500 })
      : cb => setTimeout(cb, 600);
    idle(() => { ensureEditorInit(); ensureSettingsInit(); });

    $('nav-stage').onclick = () => { showScreen('stage'); renderSongList(); };
    $('nav-editor').onclick = () => {
      ensureEditorInit();
      const map = selectedMap();
      if (map && map.source === 'custom') window.BF.editor.open(window.BF.parsers.cleanMap(map));
      else window.BF.editor.open(newCustomMap());
    };
    $('nav-settings').onclick = () => { ensureSettingsInit(); showScreen('settings'); renderSettings(); };
    $('nav-shorts').onclick = () => {
      const on = !state.settings.shortsMode;
      setShortsMode(on, on ? 'shorts' : 'landscape');
    };
    $('nav-library').onclick = async () => {
      if (window.biasBeatAPI && window.biasBeatAPI.openLibrary) await window.biasBeatAPI.openLibrary();
      else window.open(config.LIBRARY_URL, '_blank');
    };
    $('daily-spotlight').onclick = () => {
      const set = dailySpotlightSet();
      if (!set) {
        // Library pick isn't in the local binder: open its page.
        const pick = librarySpotlight && librarySpotlight.beatmap;
        if (pick && pick.id) {
          const url = config.LIBRARY_URL + '/beatmaps/' + pick.id;
          if (window.biasBeatAPI && window.biasBeatAPI.openExternal) {
            window.biasBeatAPI.openExternal(url);
          } else window.open(url, '_blank');
        }
        return;
      }
      // Spotlight pool ignores filters; clear them if it is hidden.
      if (!state.visibleSets.some(s2 => s2.key === set.key)) {
        $('search').value = '';
        $('filter-source').value = 'all';
        $('filter-keys').value = 'all';
        renderSongList();
      }
      const visible = state.visibleSets.find(s2 => s2.key === set.key);
      if (visible) selectSet(visible, { previewDelay: 0 });
    };
    $('profile-card').onclick = () => {
      ensureSettingsInit(); showScreen('settings'); renderSettings();
    };
    $('btn-map-kpop').onclick = mapKpopFlow;
    const darkToggle = $('set-binder-dark');
    if (darkToggle) darkToggle.onchange = () => {
      state.settings.binderDarkMode = !!darkToggle.checked;
      // Suppress background/box-shadow transitions during the flip:
      // animating every gradient/shadow in the DOM was the lag spike.
      document.body.classList.add('theme-switching');
      refreshPortraitClass();
      requestAnimationFrame(() => requestAnimationFrame(() =>
        document.body.classList.remove('theme-switching')));
      saveDataSoon();
    };
    $('btn-import-map').onclick = importMapFlow;
    const shelfPrev = $('shelf-prev'), shelfNext = $('shelf-next');
    if (shelfPrev) shelfPrev.onclick = () => shelfStep(-1);
    if (shelfNext) shelfNext.onclick = () => shelfStep(1);
    const noteToggle = $('set-binder-note-shape');
    if (noteToggle) noteToggle.onchange = () => {
      const diamond = noteToggle.value === 'diamond';
      state.settings.binderNoteShape = diamond ? 'diamond' : 'bar';
      const skin = state.settings.activeSkin;
      if (skin) {
        skin.noteShape = diamond ? 'diamond' : 'bar';
        skin.receptorStyle = diamond ? 'diamond' : 'bar';
      }
      refreshPortraitClass();
      if (window.BF.game && window.BF.game.invalidateFieldCache) window.BF.game.invalidateFieldCache();
      saveDataSoon();
      toast(diamond ? '◆ Diamond notes + diamond receptors' : '▬ Bar notes + bar receptors');
    };
    for (const id of ['search', 'filter-keys', 'filter-source', 'sort-by']) {
      $(id).addEventListener('input', renderSongList);
      $(id).addEventListener('change', renderSongList);
    }
    $('pause-resume').onclick = () => window.BF.game.resume();
    $('pause-restart').onclick = () => window.BF.game.restart();
    $('pause-quit').onclick = () => window.BF.game.quit();
    $('fail-retry').onclick = () => window.BF.game.restart();
    $('fail-quit').onclick = () => window.BF.game.quit();
    // Pause-menu volume sliders: live-apply + persist (no toast spam).
    for (const [id, kind] of [['pause-music-vol', 'music'],
        ['pause-sfx-vol', 'sfx'], ['pause-master-vol', 'master']]) {
      $(id).addEventListener('input', e => setVolume(kind, Number(e.target.value), { toast: false }));
    }
    syncVolumeUi();
    // Song-select keyboard navigation.
    window.addEventListener('keydown', e => {
      if (!$('screen-stage').classList.contains('active')) return;
      if (!$('modal').hidden || window.BF.game.isRunning()) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const sets = state.visibleSets;
      if (!sets.length) return;
      const setIdx = Math.max(0, sets.findIndex(s2 => s2.key === state.selectedSetKey));
      const set = sets[setIdx];
      if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
        e.preventDefault();
        const next = sets[logic.clamp(setIdx + (e.code === 'ArrowDown' ? 1 : -1), 0, sets.length - 1)];
        if (next && next.key !== set.key) selectSet(next, { previewDelay: 150 });
      } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        e.preventDefault();
        const diffIdx = Math.max(0, set.maps.findIndex(m => m.id === state.selectedId));
        const next = set.maps[logic.clamp(diffIdx + (e.code === 'ArrowRight' ? 1 : -1),
          0, set.maps.length - 1)];
        if (next && next.id !== state.selectedId) selectDifficulty(next);
      } else if (e.code === 'Enter') {
        e.preventDefault();
        const map = selectedMap();
        if (map) startGame(map, {});
      } else if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleFavouriteSet(set);
      } else if (e.code === 'PageDown' || e.code === 'PageUp') {
        e.preventDefault();
        const next = sets[logic.clamp(setIdx + (e.code === 'PageDown' ? 5 : -5), 0, sets.length - 1)];
        if (next && next.key !== set.key) selectSet(next, { previewDelay: 150 });
      }
    });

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
    if (window.biasBeatAPI && window.biasBeatAPI.onOpenFiles) {
      window.biasBeatAPI.onOpenFiles(payload => {
        importFiles((payload && payload.files) || [],
          { preErrors: (payload && payload.errors) || [] });
      });
      // Tell main we can receive queued opened files now.
      window.biasBeatAPI.rendererReady();
    }
    window.BF.ready = true;
    window.BF.startupStats = {
      readyMs: Math.round(performance.now()),
      maps: state.maps.length, sets: state.visibleSets.length };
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
    if (window.biasBeatAPI) {
      state.settings.fullscreen = await window.biasBeatAPI.toggleFullscreen();
    } else if (document.fullscreenElement) {
      await document.exitFullscreen(); state.settings.fullscreen = false;
    } else {
      await document.documentElement.requestFullscreen().catch(() => {});
      state.settings.fullscreen = !!document.fullscreenElement;
    }
    const box = $('set-fullscreen');
    if (box) box.checked = state.settings.fullscreen;
    saveDataSoon();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
