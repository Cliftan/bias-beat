const { test } = require('node:test');
const assert = require('node:assert');
const lb = require('../src/core/leaderboard.js');

const MAP = { title: 'Lit Pop', artist: 'tripleS', creator: 'Cliftan',
  difficultyName: 'Comeback', keys: 4, notes: new Array(812) };
const RESULT = { title: 'Lit Pop', artist: 'tripleS', creator: 'Cliftan',
  difficultyName: 'Comeback', keys: 4, noteCount: 812, score: 987654,
  accuracy: 97.456, maxCombo: 800, grade: 'S', rate: 1,
  counts: { Marvelous: 700, Perfect: 90, Great: 20, Good: 2, Bad: 0, Miss: 0 },
  mods: { mirror: false, random: false, noFail: true } };

test('identity from map, result and API shapes agree', () => {
  const fromMap = lb.identityOf(MAP);
  assert.deepEqual(fromMap, { title: 'Lit Pop', artist: 'tripleS',
    mapper: 'Cliftan', difficulty: 'Comeback', keys: 4, note_count: 812 });
  assert.equal(lb.mapKey(MAP), lb.mapKey(RESULT));
  assert.equal(lb.mapKey({ title: ' lit  pop ', artist: 'TRIPLES',
    mapper: 'cliftan', difficulty: 'comeback', keys: 4, note_count: 812 }),
    lb.mapKey(MAP));
  assert.notEqual(lb.mapKey({ ...RESULT, noteCount: 813 }), lb.mapKey(MAP));
  assert.notEqual(lb.mapKey({ ...RESULT, keys: 7 }), lb.mapKey(MAP));
});

test('leaderboard query carries the full identity', () => {
  const q = new URLSearchParams(lb.leaderboardQuery(MAP));
  assert.equal(q.get('title'), 'Lit Pop');
  assert.equal(q.get('artist'), 'tripleS');
  assert.equal(q.get('mapper'), 'Cliftan');
  assert.equal(q.get('difficulty'), 'Comeback');
  assert.equal(q.get('keys'), '4');
  assert.equal(q.get('note_count'), '812');
});

test('score payload matches the POST /api/scores contract', () => {
  const p = lb.buildScorePayload(RESULT);
  assert.deepEqual(p, { title: 'Lit Pop', artist: 'tripleS',
    mapper: 'Cliftan', difficulty: 'Comeback', keys: 4, note_count: 812,
    score: 987654, accuracy: 97.46, max_combo: 800, grade: 'S',
    counts: RESULT.counts, rate: 1,
    mods: { mirror: false, random: false, noFail: true } });
  // Round-trips through the queue sanitizer unchanged.
  assert.deepEqual(lb.sanitizePayload(p), p);
  assert.equal(lb.sanitizePayload({ title: '', note_count: 5 }), null);
  assert.equal(lb.sanitizePayload(null), null);
});

test('eligibility: standard plays only', () => {
  assert.equal(lb.isEligible(RESULT), true);
  assert.equal(lb.isEligible({ ...RESULT, mods: { noFail: true } }), true);
  assert.match(lb.ineligibilityReason({ ...RESULT, rate: 1.1 }), /1\.00x/);
  assert.match(lb.ineligibilityReason({ ...RESULT, rate: 2 }), /2\.00x plays do not submit/);
  assert.equal(lb.isEligible({ ...RESULT, rate: 2 }), false);
  assert.match(lb.ineligibilityReason(
    { ...RESULT, mods: { mirror: true } }), /Mirror/);
  assert.match(lb.ineligibilityReason(
    { ...RESULT, mods: { random: true } }), /Mirror/);
  assert.match(lb.ineligibilityReason(RESULT, { tutorial: true }), /Tutorial/);
  assert.match(lb.ineligibilityReason(RESULT, { fromEditor: true }), /test-play/);
  assert.match(lb.ineligibilityReason(RESULT, { testPlay: true }), /test-play/);
});

test('queue dedupes per account+chart keeping the highest', () => {
  const p = lb.buildScorePayload(RESULT);
  let r = lb.enqueueScore([], p, { username: 'Cliftan', now: 1000 });
  assert.equal(r.queued, true);
  assert.equal(r.queue.length, 1);
  // Lower replay: existing higher entry stays.
  r = lb.enqueueScore(r.queue, { ...p, score: 500000 },
    { username: 'Cliftan', now: 2000 });
  assert.equal(r.queued, false);
  assert.equal(r.reason, 'kept-higher');
  assert.equal(r.queue[0].payload.score, 987654);
  // Higher replay replaces, attempts reset.
  const attempted = [{ ...r.queue[0], attempts: 3, nextAttemptAt: 99999 }];
  r = lb.enqueueScore(attempted, { ...p, score: 999999 },
    { username: 'cliftan', now: 3000 });
  assert.equal(r.queued, true);
  assert.equal(r.queue.length, 1);
  assert.equal(r.queue[0].payload.score, 999999);
  assert.equal(r.queue[0].attempts, 0);
  assert.equal(r.queue[0].nextAttemptAt, 3000);
  // Another account gets its own slot for the same chart.
  r = lb.enqueueScore(r.queue, p, { username: 'SomeoneElse', now: 4000 });
  assert.equal(r.queue.length, 2);
  assert.equal(lb.pendingFor(r.queue, 'Cliftan').length, 1);
  assert.equal(lb.pendingFor(r.queue, 'someoneelse').length, 1);
});

test('queue skips scores the server already has', () => {
  const p = lb.buildScorePayload(RESULT);
  const key = lb.queueKey('Cliftan', p);
  const submitted = { [key]: 987654 };
  const r = lb.enqueueScore([], p,
    { username: 'Cliftan', now: 1000, submitted });
  assert.equal(r.queued, false);
  assert.equal(r.reason, 'already-submitted');
  const better = lb.enqueueScore([], { ...p, score: 987655 },
    { username: 'Cliftan', now: 1000, submitted });
  assert.equal(better.queued, true);
});

test('queue sanitize drops junk, stale and duplicates; prune caps', () => {
  const p = lb.buildScorePayload(RESULT);
  const now = 100000000000;
  const queue = lb.sanitizeQueue([
    null, 'junk', { username: 'A' },
    { username: 'Cliftan', payload: p, enqueuedAt: now - 1000 },
    { username: 'Cliftan', payload: { ...p, score: 1 }, enqueuedAt: now },
    { username: 'Cliftan', payload: { ...p, title: 'Old Song' },
      enqueuedAt: now - lb.QUEUE_MAX_AGE_MS - 1 }
  ], now);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].payload.score, 987654);
  const many = Array.from({ length: lb.MAX_QUEUE + 5 }, (_, i) => ({
    key: 'k' + i, username: 'A', payload: p, enqueuedAt: i }));
  const pruned = lb.pruneQueue(many);
  assert.equal(pruned.length, lb.MAX_QUEUE);
  assert.equal(pruned[0].key, 'k5'); // oldest dropped first
});

test('backoff grows minutes apart and caps at an hour', () => {
  assert.equal(lb.backoffMs(1), 45000);
  assert.equal(lb.backoffMs(2), 120000);
  assert.ok(lb.backoffMs(3) > lb.backoffMs(2));
  assert.equal(lb.backoffMs(99), 3600000);
});

test('submit status classification', () => {
  assert.equal(lb.classifySubmitStatus(200), 'success');
  assert.equal(lb.classifySubmitStatus(404), 'drop');
  assert.equal(lb.classifySubmitStatus(422), 'drop');
  assert.equal(lb.classifySubmitStatus(401), 'auth');
  assert.equal(lb.classifySubmitStatus(429), 'retry');
  assert.equal(lb.classifySubmitStatus(503), 'retry');
  assert.equal(lb.classifySubmitStatus(0), 'retry');
});

test('rank formatting and visible entries with own row', () => {
  assert.equal(lb.formatRank(3, 42), '#3 of 42');
  assert.equal(lb.formatRank(0, 42), 'Unranked of 42');
  assert.equal(lb.formatAccuracy(97.456), '97.46%');
  const entries = Array.from({ length: 10 }, (_, i) => ({
    rank: i + 1, username: 'player' + (i + 1), score: 1000000 - i * 1000,
    accuracy: 99 - i, max_combo: 800, grade: 'S' }));
  // Me inside the cut: flagged, not duplicated.
  let rows = lb.visibleEntries(entries,
    { rank: 2, username: 'Player2', score: 999000, accuracy: 98,
      max_combo: 800, grade: 'S' }, 5);
  assert.equal(rows.length, 5);
  assert.equal(rows[1].isMe, true);
  // Me below the cut: appended as a separated row.
  rows = lb.visibleEntries(entries,
    { rank: 17, username: 'Cliftan', score: 900000, accuracy: 95,
      max_combo: 700, grade: 'S' }, 5);
  assert.equal(rows.length, 6);
  assert.equal(rows[5].rank, 17);
  assert.equal(rows[5].isMe, true);
  assert.equal(rows[5].separated, true);
  // Guest / no me: plain top rows, junk filtered.
  rows = lb.visibleEntries([null, ...entries], null, 3);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => !r.isMe));
});

test('account sanitize keeps username only, never a token', () => {
  assert.deepEqual(lb.sanitizeAccount(
    { username: ' Cliftan ', is_admin: true, token: 'secret' }),
    { username: 'Cliftan', isAdmin: true });
  assert.equal(lb.sanitizeAccount({ token: 'secret' }), null);
  assert.equal(lb.sanitizeAccount(null), null);
});
