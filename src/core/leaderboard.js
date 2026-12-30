/* Leaderboard pure logic: map identity, score payloads, submit
 * eligibility, the persistent offline submit queue (dedupe/prune/
 * backoff) and rank formatting. No DOM, no network — the renderer
 * client (src/renderer/leaderboard.js) owns fetch + UI.
 * Unit tested in test/leaderboard.test.js.
 *
 * Library API contract (bias-beat-library):
 *   POST /api/auth/login {username,password} -> {token,username,is_admin}
 *   POST /api/auth/logout (Bearer) · GET /api/me (Bearer)
 *   GET  /api/leaderboard?title&artist&mapper&difficulty&keys&note_count
 *        (guest ok) -> {matched,beatmap,difficulty,entries,total,me}
 *   POST /api/scores (Bearer) {title,artist,mapper,difficulty,keys,
 *        note_count,score,accuracy,max_combo,grade,counts,rate,mods}
 *        -> {matched,accepted,improved,rank,total,entries}
 *        404 unmatched map · 422 invalid · 401 bad token */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.leaderboard = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const JUDGEMENT_NAMES = ['Marvelous', 'Perfect', 'Great', 'Good', 'Bad', 'Miss'];
  const MAX_QUEUE = 100;              // pending submissions kept
  const QUEUE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // drop after 30d
  /* Retry delays after the 1st, 2nd, ... failed attempt. The library
   * sleeps on a free tier, so a cold start can take ~a minute; the
   * first retry waits long enough for it to wake, later ones space
   * out to hourly so an offline laptop never hammers it. */
  const BACKOFF_MS = [45000, 120000, 300000, 900000, 1800000, 3600000];

  function str(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max || 200);
  }
  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : (fallback || 0);
  }
  function normPart(v) {
    return str(v).toLowerCase().replace(/\s+/g, ' ');
  }

  /* The identity the library matches a local chart by. Accepts a map
   * ({title,artist,creator,difficultyName,keys,notes}), a game result
   * ({title,artist,creator,difficultyName,keys,noteCount}) or an
   * already-normalized identity ({mapper,difficulty,note_count}). */
  function identityOf(src) {
    const s = src || {};
    const noteCount = s.note_count != null ? s.note_count
      : s.noteCount != null ? s.noteCount
      : Array.isArray(s.notes) ? s.notes.length : 0;
    return {
      title: str(s.title),
      artist: str(s.artist),
      mapper: str(s.mapper != null ? s.mapper : s.creator),
      difficulty: str(s.difficulty != null ? s.difficulty : s.difficultyName),
      keys: Math.round(num(s.keys, 4)) === 7 ? 7 : 4,
      note_count: Math.max(0, Math.round(num(noteCount)))
    };
  }
  /* Stable dedupe/cache key for one chart difficulty. Case/space
   * insensitive so a re-imported copy of the same chart shares a
   * queue slot and a last-submitted record. */
  function mapKey(identity) {
    const id = identityOf(identity);
    return [normPart(id.title), normPart(id.artist), normPart(id.mapper),
      normPart(id.difficulty), id.keys, id.note_count].join('|');
  }
  function leaderboardQuery(identity) {
    const id = identityOf(identity);
    const q = new URLSearchParams({
      title: id.title, artist: id.artist, mapper: id.mapper,
      difficulty: id.difficulty, keys: String(id.keys),
      note_count: String(id.note_count)
    });
    return q.toString();
  }

  function sanitizeCounts(counts) {
    const out = {};
    for (const name of JUDGEMENT_NAMES) {
      out[name] = Math.max(0, Math.round(num(counts && counts[name])));
    }
    return out;
  }
  function sanitizeMods(mods) {
    const m = mods || {};
    return { mirror: !!m.mirror, random: !!m.random, noFail: !!m.noFail };
  }

  /* POST /api/scores body from a game result. */
  function buildScorePayload(result) {
    const r = result || {};
    const id = identityOf(r);
    return {
      title: id.title, artist: id.artist, mapper: id.mapper,
      difficulty: id.difficulty, keys: id.keys, note_count: id.note_count,
      score: Math.max(0, Math.round(num(r.score))),
      accuracy: Math.round(Math.min(100, Math.max(0, num(r.accuracy))) * 100) / 100,
      max_combo: Math.max(0, Math.round(num(r.maxCombo != null ? r.maxCombo : r.max_combo))),
      grade: str(r.grade, 4) || 'D',
      counts: sanitizeCounts(r.counts),
      rate: num(r.rate, 1) || 1,
      mods: sanitizeMods(r.mods)
    };
  }
  /* A payload read back from disk (queue) or built above; null when
   * it cannot possibly be a real submission. */
  function sanitizePayload(p) {
    if (!p || typeof p !== 'object') return null;
    const payload = buildScorePayload({
      title: p.title, artist: p.artist, creator: p.mapper,
      difficultyName: p.difficulty, keys: p.keys, noteCount: p.note_count,
      score: p.score, accuracy: p.accuracy, maxCombo: p.max_combo,
      grade: p.grade, counts: p.counts, rate: p.rate, mods: p.mods
    });
    if (!payload.title || payload.note_count <= 0) return null;
    return payload;
  }

  /* Only standard plays count on the leaderboard: 1.00x, no Mirror /
   * Random (they change the chart), and never tutorials or editor
   * test-play. No-fail is allowed — it is reported in mods and only
   * matters if the player would have failed. Returns a reason string
   * for the UI, or null when eligible. */
  function ineligibilityReason(result, opts) {
    const r = result || {};
    const o = opts || {};
    if (o.testPlay || o.fromEditor) return 'Editor test-play does not submit.';
    if (o.tutorial || r.tutorial) return 'Tutorial stages do not submit.';
    if (Math.abs(num(r.rate, 1) - 1) > 0.0001) {
      return 'Rate ' + num(r.rate, 1).toFixed(2) + 'x plays do not submit — leaderboards are 1.00x only.';
    }
    const mods = sanitizeMods(r.mods);
    if (mods.mirror || mods.random) {
      return 'Mirror / Random plays do not submit — leaderboards use the original chart.';
    }
    if (!identityOf(r).title || identityOf(r).note_count <= 0) {
      return 'This chart cannot be matched to the library.';
    }
    return null;
  }
  function isEligible(result, opts) { return ineligibilityReason(result, opts) === null; }

  /* ---------- account (persisted beside scores; never the token) --- */
  function sanitizeAccount(account) {
    if (!account || typeof account !== 'object') return null;
    const username = str(account.username, 64);
    if (!username) return null;
    return { username, isAdmin: !!(account.isAdmin || account.is_admin) };
  }

  /* ---------- persistent submit queue ----------
   * Entry: {key, username, payload, attempts, enqueuedAt,
   * nextAttemptAt}. key = username|mapKey, so scores queued by one
   * account are never submitted under another. */
  function queueKey(username, payload) {
    return normPart(username) + '|' + mapKey(payload);
  }
  function sanitizeQueue(queue, now) {
    const t = now == null ? Date.now() : now;
    if (!Array.isArray(queue)) return [];
    const byKey = new Map();
    for (const raw of queue) {
      if (!raw || typeof raw !== 'object') continue;
      const payload = sanitizePayload(raw.payload);
      const username = str(raw.username, 64);
      if (!payload || !username) continue;
      const enqueuedAt = num(raw.enqueuedAt, t);
      if (t - enqueuedAt > QUEUE_MAX_AGE_MS) continue; // stale
      const entry = {
        key: queueKey(username, payload),
        username,
        payload,
        attempts: Math.max(0, Math.round(num(raw.attempts))),
        enqueuedAt,
        nextAttemptAt: num(raw.nextAttemptAt, enqueuedAt)
      };
      const prev = byKey.get(entry.key);
      if (!prev || entry.payload.score > prev.payload.score) byKey.set(entry.key, entry);
    }
    return pruneQueue([...byKey.values()]);
  }
  /* Cap the queue: oldest entries go first (a month of offline plays
   * on 100+ charts keeps the most recent bests). */
  function pruneQueue(queue) {
    const sorted = (queue || []).slice()
      .sort((a, b) => (a.enqueuedAt || 0) - (b.enqueuedAt || 0));
    return sorted.slice(Math.max(0, sorted.length - MAX_QUEUE));
  }
  /* Last score the server accepted per queue key, so an identical or
   * lower replay is not resubmitted. {queueKey: score} */
  function sanitizeSubmitted(submitted) {
    const out = {};
    if (!submitted || typeof submitted !== 'object') return out;
    for (const [key, score] of Object.entries(submitted)) {
      const n = Math.round(num(score, -1));
      if (key && n >= 0) out[String(key).slice(0, 600)] = n;
    }
    return out;
  }

  /* Add a payload to the queue. Dedupes per account+chart keeping
   * the highest score; skips when the server already has an equal or
   * better score from us. Pure: returns a new queue.
   * -> {queue, queued, reason: 'queued'|'kept-higher'|'already-submitted'} */
  function enqueueScore(queue, payload, opts) {
    const o = opts || {};
    const now = o.now == null ? Date.now() : o.now;
    const clean = sanitizePayload(payload);
    const current = sanitizeQueue(queue, now);
    if (!clean || !str(o.username)) {
      return { queue: current, queued: false, reason: 'invalid' };
    }
    const key = queueKey(o.username, clean);
    const submitted = sanitizeSubmitted(o.submitted);
    if (submitted[key] != null && clean.score <= submitted[key]) {
      return { queue: current, queued: false, reason: 'already-submitted', key };
    }
    const idx = current.findIndex(e => e.key === key);
    if (idx >= 0 && current[idx].payload.score >= clean.score) {
      return { queue: current, queued: false, reason: 'kept-higher', key };
    }
    const entry = {
      key, username: str(o.username, 64), payload: clean,
      attempts: 0, enqueuedAt: now, nextAttemptAt: now
    };
    if (idx >= 0) current.splice(idx, 1);
    current.push(entry);
    return { queue: pruneQueue(current), queued: true, reason: 'queued', key };
  }
  function removeFromQueue(queue, key, maxScore) {
    return (queue || []).filter(e =>
      !(e.key === key && (maxScore == null || e.payload.score <= maxScore)));
  }
  function pendingFor(queue, username) {
    const who = normPart(username);
    return (queue || []).filter(e => normPart(e.username) === who);
  }
  function backoffMs(attempts) {
    const i = Math.min(Math.max(0, Math.round(num(attempts)) - 1), BACKOFF_MS.length - 1);
    return BACKOFF_MS[i];
  }
  /* What to do with a submit response status:
   * success | drop (never retry: unmatched/invalid) |
   * auth (token dead: clear account, keep queue) |
   * retry (network/5xx/429/408: back off) */
  function classifySubmitStatus(status) {
    if (status >= 200 && status < 300) return 'success';
    if (status === 401) return 'auth';
    if (status === 408 || status === 429 || status >= 500 || !status) return 'retry';
    return 'drop'; // 404 unmatched, 422 invalid, other 4xx poison
  }

  /* ---------- display helpers ---------- */
  function formatRank(rank, total) {
    const r = Math.round(num(rank));
    const t = Math.round(num(total));
    if (r <= 0) return t > 0 ? 'Unranked of ' + t : 'Unranked';
    return '#' + r + (t > 0 ? ' of ' + t : '');
  }
  function formatScore(score) {
    return Math.round(num(score)).toLocaleString('en-US');
  }
  function formatAccuracy(acc) {
    return (Math.round(num(acc) * 100) / 100).toFixed(2) + '%';
  }
  function sanitizeEntry(entry, fallbackRank) {
    if (!entry || typeof entry !== 'object') return null;
    const username = str(entry.username, 64);
    if (!username) return null;
    return {
      rank: Math.max(1, Math.round(num(entry.rank, fallbackRank || 1))),
      username,
      score: Math.max(0, Math.round(num(entry.score))),
      accuracy: Math.min(100, Math.max(0, num(entry.accuracy))),
      max_combo: Math.max(0, Math.round(num(
        entry.max_combo != null ? entry.max_combo : entry.maxCombo))),
      grade: str(entry.grade, 4) || '—'
    };
  }
  /* Rows to render: top `limit`, plus my row appended (flagged
   * `separated`) when I rank below the cut. `me` may duplicate a top
   * entry; the top entry is flagged `isMe` instead of duplicated. */
  function visibleEntries(entries, me, limit) {
    const cap = Math.max(1, Math.round(num(limit, 10)));
    const rows = (Array.isArray(entries) ? entries : [])
      .map((e, i) => sanitizeEntry(e, i + 1)).filter(Boolean)
      .sort((a, b) => a.rank - b.rank);
    const mine = sanitizeEntry(me, 0);
    const top = rows.slice(0, cap);
    let meInTop = false;
    for (const row of top) {
      row.isMe = !!mine && normPart(row.username) === normPart(mine.username) &&
        row.rank === mine.rank;
      if (row.isMe) meInTop = true;
    }
    if (mine && mine.rank > 0 && !meInTop) {
      mine.isMe = true;
      mine.separated = true;
      top.push(mine);
    }
    return top;
  }

  return {
    JUDGEMENT_NAMES, MAX_QUEUE, QUEUE_MAX_AGE_MS, BACKOFF_MS,
    identityOf, mapKey, leaderboardQuery,
    sanitizeCounts, sanitizeMods, buildScorePayload, sanitizePayload,
    ineligibilityReason, isEligible,
    sanitizeAccount, queueKey, sanitizeQueue, pruneQueue,
    sanitizeSubmitted, enqueueScore, removeFromQueue, pendingFor,
    backoffMs, classifySubmitStatus,
    formatRank, formatScore, formatAccuracy, sanitizeEntry, visibleEntries
  };
});
