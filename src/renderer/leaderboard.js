/* Leaderboard client: library account sign-in, background score
 * submission with a persistent retry queue, and the song-select /
 * results leaderboard panels. Pure rules live in core/leaderboard.js.
 *
 * Security: the auth token lives in memory + Electron safeStorage
 * (main-process IPC auth:store/load/clear) — never in state, so it
 * can never land in data.json or a settings export. Browser fallback
 * (smoke/dev only) uses localStorage. state.account persists only
 * {username, isAdmin} beside scores; the submit queue persists too,
 * keyed per account so one user's queued scores never submit under
 * another. Guests can view leaderboards; only signed-in standard
 * plays submit. Nothing here blocks gameplay or results: every
 * network path is background with a long cold-start timeout. */
(function () {
  'use strict';
  const core = window.BF.leaderboard;
  const config = window.BF.config;
  const $ = id => document.getElementById(id);
  const LS_TOKEN_KEY = 'biasbeat-auth-token-v1';
  const REQUEST_TIMEOUT_MS = 60000; // library free tier cold-starts
  const CACHE_TTL_MS = 60000;
  const DETAIL_DEBOUNCE_MS = 350;

  let token = null;            // memory only; see header
  let sessionOnly = false;     // secure storage unavailable this run
  let accountBusy = false;
  let fetchImpl = null;        // test stub override
  let networkEnabled = true;   // smoke disables real network
  let inited = false;
  let flushing = false;
  let flushAgain = false;
  let flushTimer = null;

  const lbCache = new Map();   // mapKey|username -> {at, data}
  const lbInFlight = new Map();
  let lastDetailMap = null;
  let detailTimer = null;
  let detailSeq = 0;
  let resultsCtx = null;

  function state() { return window.BF.state; }
  function ensureState() {
    const s = state();
    s.account = core.sanitizeAccount(s.account);
    s.scoreQueue = core.sanitizeQueue(s.scoreQueue);
    s.submittedScores = core.sanitizeSubmitted(s.submittedScores);
    return s;
  }
  function saveSoon() { if (window.BF.saveDataSoon) window.BF.saveDataSoon(); }
  function toast(msg) { if (window.BF.toast) window.BF.toast(msg); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;',
      '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function username() {
    const s = ensureState();
    return s.account ? s.account.username : null;
  }
  function signedIn() { return !!(token && username()); }

  /* ---------- token storage ---------- */
  async function storeToken(value) {
    const api = window.biasBeatAPI;
    if (api && api.authStore) {
      const res = await api.authStore(value);
      return res && typeof res === 'object' ? res : { ok: !!res };
    }
    try { localStorage.setItem(LS_TOKEN_KEY, value); return { ok: true, browser: true }; }
    catch (e) { return { ok: false, reason: 'unavailable' }; }
  }
  async function loadToken() {
    const api = window.biasBeatAPI;
    if (api && api.authLoad) return api.authLoad();
    try { return localStorage.getItem(LS_TOKEN_KEY); } catch (e) { return null; }
  }
  async function clearStoredToken() {
    const api = window.biasBeatAPI;
    try {
      if (api && api.authClear) await api.authClear();
      else localStorage.removeItem(LS_TOKEN_KEY);
    } catch (e) { /* best effort; memory copy is already gone */ }
  }

  /* ---------- API ---------- */
  function apiError(status, body, message) {
    const err = new Error(message ||
      (body && (body.error || body.message)) ||
      ('Library request failed (' + (status || 'offline') + ').'));
    err.status = status || 0;
    err.body = body || null;
    return err;
  }
  async function api(path, opts) {
    const o = opts || {};
    if (!networkEnabled && !fetchImpl) throw apiError(0, null, 'Offline.');
    const doFetch = fetchImpl || ((url, init) => window.fetch(url, init));
    const headers = {};
    if (o.body != null) headers['Content-Type'] = 'application/json';
    if (token && o.auth !== false) headers.Authorization = 'Bearer ' + token;
    const init = { method: o.method || 'GET', headers };
    if (o.body != null) init.body = JSON.stringify(o.body);
    let controller = null;
    if (typeof AbortController !== 'undefined') {
      controller = new AbortController();
      init.signal = controller.signal;
    }
    const timeoutMs = o.timeoutMs || REQUEST_TIMEOUT_MS;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) { try { controller.abort(); } catch (e) { /* noop */ } }
        reject(apiError(0, null, 'The library took too long to respond.'));
      }, timeoutMs);
    });
    let res;
    try {
      res = await Promise.race([doFetch(config.LIBRARY_URL + path, init), timeout]);
    } catch (e) {
      if (e && e.status != null) throw e;
      throw apiError(0, null, 'Could not reach the library.');
    } finally { clearTimeout(timer); }
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!res.ok) throw apiError(res.status, body);
    return body || {};
  }

  /* ---------- account UI ---------- */
  function pendingCount() {
    const s = ensureState();
    return username() ? core.pendingFor(s.scoreQueue, username()).length
      : s.scoreQueue.length;
  }
  function renderAccount(message) {
    const s = ensureState();
    const status = $('account-status');
    if (!status) return;
    const signedOutBox = $('account-signed-out');
    const signedInBox = $('account-signed-in');
    const queueEl = $('account-queue-status');
    const user = username();
    if (user) {
      status.textContent = 'Signed in as ' + user +
        (s.account.isAdmin ? ' (admin)' : '') +
        (sessionOnly ? ' — this session only (secure storage unavailable)' : '') +
        '. Standard 1.00x plays submit to the leaderboard automatically.';
    } else if (token) {
      status.textContent = 'Checking your saved sign-in with the library…';
    } else {
      status.textContent = 'Not signed in. Leaderboards are viewable as a ' +
        'guest; sign in with your library account to submit scores.';
    }
    if (message) status.textContent = message;
    if (signedOutBox) signedOutBox.hidden = !!user;
    if (signedInBox) signedInBox.hidden = !user;
    const nameEl = $('account-username-label');
    if (nameEl) nameEl.textContent = user || '';
    const userInput = $('account-username');
    if (userInput && user && !userInput.value) userInput.value = user;
    if (queueEl) {
      const n = pendingCount();
      queueEl.textContent = n
        ? '⏳ ' + n + ' score' + (n === 1 ? '' : 's') +
          (user ? ' waiting to submit — retries happen automatically.'
            : ' queued — they submit when that account signs in.')
        : '';
      queueEl.hidden = !n;
    }
    const signInBtn = $('btn-account-signin');
    if (signInBtn) {
      signInBtn.disabled = accountBusy;
      signInBtn.textContent = accountBusy ? 'Signing in…' : 'Sign in';
    }
    const signOutBtn = $('btn-account-signout');
    if (signOutBtn) signOutBtn.disabled = accountBusy;
    if (window.BF.updateProfileCard) window.BF.updateProfileCard();
  }

  async function clearAccount(reason) {
    token = null;
    sessionOnly = false;
    ensureState().account = null;
    lbCache.clear();
    saveSoon();
    await clearStoredToken();
    renderAccount(reason);
    if (lastDetailMap) renderDetail(lastDetailMap, { force: true });
  }

  async function signIn(user, password) {
    if (accountBusy) return false;
    accountBusy = true;
    renderAccount('Signing in… the library may take up to a minute to wake up.');
    try {
      const res = await api('/api/auth/login', {
        method: 'POST', auth: false,
        body: { username: user, password }
      });
      if (!res.token || !res.username) {
        throw apiError(0, null, 'The library did not return a session. Try again.');
      }
      token = String(res.token);
      ensureState().account = core.sanitizeAccount(
        { username: res.username, isAdmin: res.is_admin });
      const stored = await storeToken(token);
      sessionOnly = !stored.ok;
      lbCache.clear();
      saveSoon();
      accountBusy = false;
      renderAccount();
      toast('Signed in as ' + res.username + ' — scores will submit automatically.');
      if (lastDetailMap) renderDetail(lastDetailMap, { force: true });
      flushQueue({ force: true });
      return true;
    } catch (e) {
      accountBusy = false;
      renderAccount(e.status === 401
        ? 'Sign-in failed: wrong username or password.'
        : 'Sign-in failed: ' + e.message);
      return false;
    }
  }

  async function signOut() {
    if (accountBusy) return;
    accountBusy = true;
    renderAccount('Signing out…');
    try {
      if (token) await api('/api/auth/logout', { method: 'POST', timeoutMs: 15000 });
    } catch (e) { /* local sign-out proceeds regardless */ }
    accountBusy = false;
    await clearAccount();
    toast('Signed out. Queued scores stay saved for your next sign-in.');
  }

  function openRegister() {
    const apiBridge = window.biasBeatAPI;
    if (apiBridge && apiBridge.openLibrary) apiBridge.openLibrary('/register');
    else window.open(config.LIBRARY_URL + '/register', '_blank');
  }
  function openAccountSettings() {
    if (window.BF.ensureSettingsInit) window.BF.ensureSettingsInit();
    if (window.BF.showScreen) window.BF.showScreen('settings');
    if (window.BF.renderSettings) window.BF.renderSettings();
    const tab = document.querySelector('.settings-tab[data-tab="general"]');
    if (tab) tab.click();
    renderAccount();
    const input = $('account-username');
    if (input && !username()) setTimeout(() => input.focus(), 50);
  }

  let accountBound = false;
  function bindAccount() {
    if (accountBound) return;
    const signInBtn = $('btn-account-signin');
    if (!signInBtn) return;
    accountBound = true;
    const submit = () => {
      const user = ($('account-username').value || '').trim();
      const password = $('account-password').value || '';
      if (!user || !password) {
        renderAccount('Enter your library username and password to sign in.');
        return;
      }
      $('account-password').value = '';
      signIn(user, password);
    };
    signInBtn.onclick = submit;
    for (const id of ['account-username', 'account-password']) {
      $(id).addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      });
    }
    $('btn-account-signout').onclick = signOut;
    $('btn-account-register').onclick = openRegister;
  }

  /* Validate a restored token in the background. Offline keeps the
   * account (a tunnel should not sign you out); only a 401 clears it. */
  async function validateSession() {
    if (!token) return;
    try {
      const me = await api('/api/me');
      const profile = me.user || me;
      const account = core.sanitizeAccount(
        { username: profile.username, isAdmin: profile.is_admin });
      if (account) {
        ensureState().account = account;
        saveSoon();
      }
      renderAccount();
      if (lastDetailMap) renderDetail(lastDetailMap, { force: true });
    } catch (e) {
      if (e.status === 401) {
        await clearAccount('Your library session expired — sign in again to submit scores.');
      } else {
        renderAccount();
      }
    }
  }

  /* ---------- leaderboard fetch + panel rendering ---------- */
  function cacheKeyFor(identity) {
    return core.mapKey(identity) + '|' + (username() || '').toLowerCase();
  }
  async function fetchLeaderboard(identity, opts) {
    const o = opts || {};
    const key = cacheKeyFor(identity);
    const hit = lbCache.get(key);
    if (!o.force && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
    if (lbInFlight.has(key)) return lbInFlight.get(key);
    const run = (async () => {
      try {
        const data = await api('/api/leaderboard?' + core.leaderboardQuery(identity));
        lbCache.set(key, { at: Date.now(), data });
        return data;
      } catch (e) {
        if (e.status === 404) {
          // Tolerate a 404-shaped unmatched response too.
          const data = { matched: false, entries: [], total: 0, me: null };
          lbCache.set(key, { at: Date.now(), data });
          return data;
        }
        if (e.status === 401 && token) {
          // Stale token: drop the account and retry as guest so the
          // panel still shows the board.
          await clearAccount('Your library session expired — sign in again to submit scores.');
          const data = await api('/api/leaderboard?' +
            core.leaderboardQuery(identity), { auth: false });
          lbCache.set(cacheKeyFor(identity), { at: Date.now(), data });
          return data;
        }
        throw e;
      } finally { lbInFlight.delete(key); }
    })();
    lbInFlight.set(key, run);
    return run;
  }
  function invalidateCache(identity) {
    const prefix = core.mapKey(identity) + '|';
    for (const key of [...lbCache.keys()]) {
      if (key.startsWith(prefix)) lbCache.delete(key);
    }
  }

  function rowsHtml(data, limit) {
    const rows = core.visibleEntries(data.entries, data.me, limit);
    if (!rows.length) return '<p class="lb-empty">No scores yet — be the first.</p>';
    return '<ol class="lb-rows">' + rows.map(row =>
      (row.separated ? '<li class="lb-sep" aria-hidden="true">···</li>' : '') +
      '<li class="lb-row' + (row.isMe ? ' lb-me' : '') + '">' +
      '<span class="lb-rank">#' + row.rank + '</span>' +
      '<span class="lb-name">' + escapeHtml(row.username) +
        (row.isMe ? ' <b class="lb-you">YOU</b>' : '') + '</span>' +
      '<span class="lb-grade grade-' +
        (/^[A-Z]{1,2}$/.test(row.grade) ? row.grade : 'dim') + '">' +
        escapeHtml(row.grade) + '</span>' +
      '<span class="lb-score">' + core.formatScore(row.score) + '</span>' +
      '<span class="lb-acc">' + core.formatAccuracy(row.accuracy) + '</span>' +
      '<span class="lb-combo">' + row.max_combo + '×</span>' +
      '</li>').join('') + '</ol>';
  }

  /* Render one panel. view: {state, data, note, limit, compact}
   * state: loading | ready | unmatched | offline | queued */
  function renderPanel(el, view) {
    if (!el) return;
    const data = view.data || null;
    const total = data ? Number(data.total) || 0 : 0;
    const me = data && data.me ? core.sanitizeEntry(data.me, 0) : null;
    let summary = '';
    if (view.state === 'ready' && data && data.matched !== false) {
      summary = me && me.rank > 0 ? core.formatRank(me.rank, total)
        : total > 0 ? total + ' score' + (total === 1 ? '' : 's') : '';
    }
    let body = '';
    if (view.state === 'loading') {
      body = '<p class="lb-empty">Loading leaderboard…</p>';
    } else if (view.state === 'unmatched') {
      body = '<p class="lb-empty">Not in the library yet — scores submit ' +
        'once this chart is uploaded there.</p>';
    } else if (view.state === 'offline') {
      body = '<p class="lb-empty">Couldn\'t reach the library ' +
        '(it may still be waking up).</p>' +
        '<button class="btn small lb-retry" data-lb-action="retry">Retry</button>';
    } else if (data) {
      body = rowsHtml(data, view.limit || 10);
    }
    const guestHint = !username()
      ? '<p class="lb-note">Viewing as guest. ' +
        '<button class="lb-link" data-lb-action="signin">Sign in</button>' +
        ' to submit your scores.</p>'
      : '';
    el.innerHTML =
      '<div class="lb-head"><h3>🏆 Leaderboard</h3>' +
      (summary ? '<span class="lb-summary">' + escapeHtml(summary) + '</span>' : '') +
      '</div>' + body +
      (view.note ? '<p class="lb-note">' + escapeHtml(view.note) + '</p>' : '') +
      guestHint;
    el.querySelectorAll('[data-lb-action]').forEach(btn => {
      btn.onclick = () => {
        if (btn.dataset.lbAction === 'signin') openAccountSettings();
        else if (view.onRetry) view.onRetry();
      };
    });
  }

  /* ---------- song-select detail panel (top 5) ---------- */
  function renderDetail(map, opts) {
    const el = $('detail-leaderboard');
    if (!el) return;
    const o = opts || {};
    lastDetailMap = map || null;
    if (!map || map.source === 'tutorial' ||
        !Array.isArray(map.notes) || !map.notes.length) {
      el.hidden = true;
      el.innerHTML = '';
      clearTimeout(detailTimer);
      return;
    }
    el.hidden = false;
    const identity = core.identityOf(map);
    const key = cacheKeyFor(identity);
    const seq = ++detailSeq;
    const hit = lbCache.get(key);
    const fresh = hit && Date.now() - hit.at < CACHE_TTL_MS;
    const paint = data => {
      if (seq !== detailSeq || !lastDetailMap ||
          core.mapKey(lastDetailMap) !== core.mapKey(identity)) return;
      renderPanel(el, {
        state: data && data.matched === false ? 'unmatched' : 'ready',
        data, limit: 5, compact: true,
        onRetry: () => renderDetail(map, { force: true })
      });
    };
    if (hit) paint(hit.data);
    else renderPanel(el, { state: 'loading', limit: 5, compact: true });
    if (fresh && !o.force) return;
    clearTimeout(detailTimer);
    const run = () => {
      fetchLeaderboard(identity, { force: !!o.force })
        .then(paint)
        .catch(() => {
          if (seq !== detailSeq) return;
          if (hit) paint(hit.data); // stale beats an error panel
          else renderPanel(el, { state: 'offline', limit: 5, compact: true,
            onRetry: () => renderDetail(map, { force: true }) });
        });
    };
    if (o.force) run();
    else detailTimer = setTimeout(run, DETAIL_DEBOUNCE_MS);
  }

  /* ---------- submit queue ---------- */
  function scheduleFlush(delayMs) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => flushQueue(), Math.max(0, delayMs));
  }
  function noteSubmitOutcome(entry, outcome, response) {
    renderAccount();
    if (!resultsCtx || resultsCtx.key !== entry.key) return;
    if (outcome === 'success') {
      const data = response || {};
      const entries = Array.isArray(data.entries) ? data.entries : [];
      const mine = entries.find(e =>
        String(e.username || '').toLowerCase() === entry.username.toLowerCase());
      resultsCtx.data = {
        matched: data.matched !== false,
        entries,
        total: data.total,
        me: mine || (data.rank ? {
          rank: data.rank, username: entry.username,
          score: entry.payload.score, accuracy: entry.payload.accuracy,
          max_combo: entry.payload.max_combo, grade: entry.payload.grade
        } : null)
      };
      resultsCtx.submitState = 'submitted';
      resultsCtx.note = data.improved === false
        ? 'Score submitted — your earlier best still stands.'
        : 'Score submitted to the leaderboard.';
      paintResults();
    } else if (outcome === 'unmatched') {
      resultsCtx.submitState = 'unmatched';
      resultsCtx.note = null;
      paintResults();
    } else if (outcome === 'invalid') {
      resultsCtx.submitState = 'invalid';
      resultsCtx.note = 'The library rejected this score as invalid; it will not retry.';
      paintResults();
    } else if (outcome === 'auth') {
      resultsCtx.submitState = 'auth';
      resultsCtx.note = 'Session expired — your score is queued and will ' +
        'submit when you sign in again.';
      paintResults();
    } else if (outcome === 'retry') {
      resultsCtx.submitState = 'queued';
      resultsCtx.note = 'Couldn\'t reach the library — score queued, ' +
        'it will retry automatically.';
      paintResults();
    }
  }

  async function flushQueue(opts) {
    const o = opts || {};
    if (flushing) { flushAgain = true; return { skipped: 'busy' }; }
    const s = ensureState();
    if (!signedIn()) return { skipped: 'signed-out' };
    const who = username();
    const now = Date.now();
    const due = core.pendingFor(s.scoreQueue, who)
      .filter(e => o.force || e.nextAttemptAt <= now)
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    if (!due.length) {
      const waiting = core.pendingFor(s.scoreQueue, who);
      if (waiting.length) {
        scheduleFlush(Math.min(...waiting.map(e => e.nextAttemptAt)) - now);
      }
      return { skipped: 'not-due' };
    }
    flushing = true;
    let submitted = 0, dropped = 0;
    try {
      for (const entry of due) {
        if (!signedIn() || username() !== who) break; // signed out mid-flush
        if (resultsCtx && resultsCtx.key === entry.key) {
          resultsCtx.submitState = 'submitting';
          resultsCtx.note = 'Submitting your score…';
          paintResults();
        }
        try {
          const res = await api('/api/scores',
            { method: 'POST', body: entry.payload });
          if (res && res.matched === false) {
            // 200-shaped unmatched: drop like a 404, record nothing.
            const st0 = ensureState();
            st0.scoreQueue = core.removeFromQueue(
              st0.scoreQueue, entry.key, entry.payload.score);
            saveSoon();
            dropped++;
            noteSubmitOutcome(entry, 'unmatched', null);
            continue;
          }
          const st = ensureState();
          st.scoreQueue = core.removeFromQueue(
            st.scoreQueue, entry.key, entry.payload.score);
          st.submittedScores[entry.key] = Math.max(
            st.submittedScores[entry.key] || 0, entry.payload.score);
          invalidateCache(entry.payload);
          saveSoon();
          submitted++;
          noteSubmitOutcome(entry, 'success', res);
        } catch (e) {
          const action = core.classifySubmitStatus(e.status);
          const st = ensureState();
          if (action === 'drop') {
            st.scoreQueue = core.removeFromQueue(
              st.scoreQueue, entry.key, entry.payload.score);
            saveSoon();
            dropped++;
            noteSubmitOutcome(entry,
              e.status === 404 ? 'unmatched' : 'invalid', null);
          } else if (action === 'auth') {
            noteSubmitOutcome(entry, 'auth', null);
            await clearAccount(
              'Your library session expired — sign in again to submit scores.');
            break;
          } else {
            const current = st.scoreQueue.find(q =>
              q.key === entry.key && q.payload.score === entry.payload.score);
            if (current) {
              current.attempts += 1;
              current.nextAttemptAt = Date.now() + core.backoffMs(current.attempts);
              scheduleFlush(core.backoffMs(current.attempts));
            }
            saveSoon();
            noteSubmitOutcome(entry, 'retry', null);
            break; // library unreachable: don't hammer the rest
          }
        }
      }
    } finally {
      flushing = false;
      renderAccount();
      if (flushAgain) { flushAgain = false; flushQueue(); }
      else if (signedIn()) {
        const waiting = core.pendingFor(ensureState().scoreQueue, username());
        if (waiting.length) {
          scheduleFlush(Math.max(0,
            Math.min(...waiting.map(e => e.nextAttemptAt)) - Date.now()));
        }
      }
    }
    return { submitted, dropped };
  }

  /* Enqueue one finished play (when eligible + signed in) and kick a
   * background flush. Returns the enqueue outcome for the UI. */
  function enqueueResult(result, opts) {
    const s = ensureState();
    const payload = core.buildScorePayload(result);
    const outcome = core.enqueueScore(s.scoreQueue, payload, {
      username: username(), submitted: s.submittedScores
    });
    s.scoreQueue = outcome.queue;
    saveSoon();
    renderAccount();
    if (outcome.queued || outcome.reason === 'kept-higher') flushQueue();
    return outcome;
  }

  /* ---------- results panel (top 10) ---------- */
  function paintResults() {
    const el = $('res-leaderboard');
    if (!el || !resultsCtx) return;
    const ctx = resultsCtx;
    if (ctx.submitState === 'unmatched' ||
        (ctx.data && ctx.data.matched === false)) {
      renderPanel(el, { state: 'unmatched', limit: 10 });
      return;
    }
    if (!ctx.data) {
      renderPanel(el, {
        state: ctx.loadFailed ? 'offline' : 'loading',
        note: ctx.note, limit: 10,
        onRetry: () => { flushQueue({ force: true }); loadResultsBoard(); }
      });
      return;
    }
    renderPanel(el, {
      state: 'ready', data: ctx.data, note: ctx.note, limit: 10,
      onRetry: () => { flushQueue({ force: true }); loadResultsBoard(); }
    });
  }
  function loadResultsBoard() {
    if (!resultsCtx) return;
    const ctx = resultsCtx;
    fetchLeaderboard(ctx.identity, { force: true })
      .then(data => {
        if (resultsCtx !== ctx) return;
        // A submit response is fresher than a board fetched while the
        // submission was still in flight.
        if (ctx.submitState !== 'submitted') ctx.data = data;
        ctx.loadFailed = false;
        paintResults();
      })
      .catch(() => {
        if (resultsCtx !== ctx) return;
        ctx.loadFailed = true;
        if (!ctx.note && ctx.submitState !== 'queued') {
          ctx.note = 'Leaderboard unavailable right now.';
        }
        paintResults();
      });
  }

  /* Called by app.js showResults; never blocks the results screen. */
  function handleResults(result, opts) {
    const el = $('res-leaderboard');
    if (!el) return;
    const o = opts || {};
    if (o.tutorial || o.fromEditor || o.testPlay) {
      resultsCtx = null;
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    const identity = core.identityOf(result);
    const reason = core.ineligibilityReason(result, o);
    resultsCtx = {
      identity,
      key: username() ? core.queueKey(username(),
        core.buildScorePayload(result)) : null,
      data: null, loadFailed: false,
      submitState: 'idle', note: null
    };
    if (reason) {
      resultsCtx.submitState = 'ineligible';
      resultsCtx.note = reason;
    } else if (!signedIn()) {
      resultsCtx.submitState = 'guest';
    } else {
      const outcome = enqueueResult(result, o);
      resultsCtx.key = outcome.key;
      if (outcome.reason === 'already-submitted') {
        resultsCtx.submitState = 'submitted';
        resultsCtx.note = 'Your best on this chart is already on the leaderboard.';
      } else if (outcome.reason === 'kept-higher') {
        resultsCtx.submitState = 'queued';
        resultsCtx.note = 'A higher queued score for this chart is waiting to submit.';
      } else {
        resultsCtx.submitState = 'queued';
        resultsCtx.note = 'Submitting your score…';
      }
    }
    paintResults();
    loadResultsBoard();
  }

  /* ---------- init ---------- */
  async function init() {
    ensureState();
    bindAccount();
    renderAccount();
    if (inited) return;
    inited = true;
    window.addEventListener('online', () => flushQueue({ force: true }));
    try { token = await loadToken(); } catch (e) { token = null; }
    if (token) {
      token = String(token);
      renderAccount();
      validateSession();          // background; 401 clears account
      flushQueue({ force: true }); // launch flush, cold-start tolerant
    } else if (username()) {
      // Username persisted but no token (session-only sign-in or
      // cleared storage): don't pretend to be signed in.
      ensureState().account = null;
      saveSoon();
      renderAccount();
    }
    if (lastDetailMap) renderDetail(lastDetailMap, { force: true });
  }

  window.BF.leaderboardClient = {
    init, renderAccount, renderDetail, handleResults,
    signIn, signOut, flushQueue, openAccountSettings,
    signedIn, username,
    setNetworkEnabled(on) { networkEnabled = !!on; },
    _test: {
      setFetch(fn) { fetchImpl = fn || null; },
      clearCache() { lbCache.clear(); },
      state() {
        const s = ensureState();
        return { signedIn: signedIn(), username: username(),
          queueLength: s.scoreQueue.length,
          pending: pendingCount(),
          submitted: Object.assign({}, s.submittedScores) };
      }
    }
  };
})();
