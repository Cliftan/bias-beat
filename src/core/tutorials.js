/* Default TUTORIAL stages: original non-K-pop procedural music, fully
 * bundled (no attach-audio step), hand-authored teaching charts with
 * timed on-screen prompts. {keys4}/{keys7} placeholders in prompt text
 * are replaced with the player's current (possibly remapped) keybinds
 * at play time. */
(function (root, factory) {
  const tracks = (typeof module !== 'undefined' && module.exports)
    ? require('./tracks.js') : root.BF.tracks;
  const api = factory(tracks);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.tutorials = api;
})(typeof window !== 'undefined' ? window : globalThis, function (tracks) {
  'use strict';
  const MAJOR = [0, 2, 4, 5, 7, 9, 11];
  const MINOR = [0, 2, 3, 5, 7, 8, 10];

  const TUTORIAL_TRACKS = [
    { id: 'tutorial-1', title: 'Tutorial 1: First Steps', artist: 'Bias Beat Academy',
      genre: 'Tutorial', style: 'gentle piano-pop lesson', styleKey: 'rnb', profile: 'ballad',
      bpm: 90, keys: 4, difficultyName: 'Tutorial', bars: 18, rootMidi: 60, scale: MAJOR,
      chords: [0, 5, 3, 4], wave: 'sine', hue: 160,
      melody: [7, null, null, 9, null, null, 11, null, 9, null, null, 7, null, 5, null, null],
      sections: ['Welcome', 'Tap the lanes', 'On the beat', 'Half beats', 'You did it'] },
    { id: 'tutorial-2', title: 'Tutorial 2: Holds & Chords', artist: 'Bias Beat Academy',
      genre: 'Tutorial', style: 'bouncy synth lesson', styleKey: 'bubblegum', profile: 'bubblegum',
      bpm: 100, keys: 4, difficultyName: 'Tutorial', bars: 20, rootMidi: 62, scale: MAJOR,
      chords: [0, 4, 5, 3], wave: 'square', hue: 200,
      melody: [7, null, 9, null, 11, null, 9, null, 7, null, 9, null, 12, null, 11, null],
      sections: ['Holds', 'Keep holding', 'Chords', 'Alternating', 'Finale'] },
    { id: 'tutorial-3', title: 'Tutorial 3: Streams & 7K', artist: 'Bias Beat Academy',
      genre: 'Tutorial', style: 'driving electro lesson', styleKey: 'bright', profile: 'standard',
      bpm: 112, keys: 7, difficultyName: 'Tutorial', bars: 24, rootMidi: 57, scale: MINOR,
      chords: [0, 0, 5, 6], wave: 'sawtooth', hue: 265,
      melody: [7, null, 7, null, 10, null, 7, null, 12, null, 10, null, 9, null, 7, null],
      sections: ['Seven lanes', 'Streams', 'Chords + holds', 'Full speed', 'Graduation'] }
  ];

  function builder(bpm) {
    const beat = 60000 / bpm;
    const notes = [];
    return {
      tap(beatPos, lane) { notes.push({ time: Math.round(beatPos * beat), lane }); },
      hold(beatPos, lane, beats) {
        notes.push({ time: Math.round(beatPos * beat), lane, endTime: Math.round((beatPos + beats) * beat) });
      },
      done() { return notes.sort((a, b) => a.time - b.time || a.lane - b.lane); }
    };
  }

  function chart1() {
    const b = builder(90);
    [0, 1, 2, 3, 3, 2, 1, 0].forEach((lane, i) => b.tap(8 + i, lane));        // lane by lane
    [0, 2, 1, 3, 0, 2, 1, 3].forEach((lane, i) => b.tap(16 + i, lane));       // on the beat
    for (let i = 0; i < 16; i++) b.tap(24 + i * 0.5, [0, 1, 2, 3][i % 4]);    // half beats
    [0, 3, 1, 2, 2, 1, 3, 0].forEach((lane, i) => b.tap(34 + i, lane));
    for (let i = 0; i < 16; i++) b.tap(44 + i * 0.5, [3, 2, 1, 0][i % 4]);    // half beats back
    b.tap(54, 0); b.tap(56, 1); b.tap(58, 2); b.tap(60, 3); b.tap(64, 1);
    return b.done();
  }
  function chart2() {
    const b = builder(100);
    b.hold(8, 0, 2); b.hold(12, 3, 2); b.hold(16, 1, 2); b.hold(20, 2, 2);    // holds
    b.hold(24, 0, 3); b.tap(26, 3); b.hold(28, 3, 3); b.tap(30, 0);           // hold + tap
    [[0, 3], [1, 2], [0, 2], [1, 3], [0, 3], [1, 2]].forEach((pair, i) => {   // chords
      pair.forEach(lane => b.tap(34 + i * 2, lane));
    });
    for (let i = 0; i < 16; i++) b.tap(48 + i * 0.5, i % 2 ? 3 : 0);          // alternating
    for (let i = 0; i < 16; i++) b.tap(58 + i * 0.5, [0, 1, 2, 3][i % 4]);    // staircase
    b.hold(68, 1, 2); b.hold(68, 2, 2);                                        // double hold
    b.tap(72, 0); b.tap(72, 3); b.tap(74, 1); b.tap(74, 2); b.tap(76, 0); b.tap(76, 3);
    return b.done();
  }
  function chart3() {
    const b = builder(112);
    [0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0, 3].forEach((lane, i) => b.tap(8 + i, lane)); // 7 lanes
    for (let i = 0; i < 24; i++) b.tap(24 + i * 0.5, [0, 1, 2, 3, 4, 5, 6, 3][i % 8]);    // stream
    b.hold(38, 0, 3); b.hold(38, 6, 3); b.tap(40, 3);                                     // holds + tap
    [[0, 6], [1, 5], [2, 4], [0, 3, 6]].forEach((chord, i) => {
      chord.forEach(lane => b.tap(44 + i * 2, lane));
    });
    for (let i = 0; i < 32; i++) b.tap(54 + i * 0.5, [6, 5, 4, 3, 2, 1, 0, 3][i % 8]);    // faster stream
    for (let i = 0; i < 16; i++) b.tap(72 + i * 0.5, [0, 2, 4, 6, 1, 3, 5, 3][i % 8]);
    b.hold(82, 3, 3); b.tap(82, 0); b.tap(82, 6); b.tap(86, 3); b.tap(88, 0); b.tap(88, 6);
    return b.done();
  }

  const PROMPTS = {
    'tutorial-1': [
      { beat: 0, text: 'Welcome to Bias Beat! Notes fall toward the receptors at the bottom.' },
      { beat: 4, text: 'Your four lanes use these keys: {keys4}' },
      { beat: 6.5, text: 'Press the matching key as each note crosses its receptor.' },
      { beat: 15, text: 'Nice! Closer to the line = better judgement. Marvelous is ±25ms.' },
      { beat: 23, text: 'Now notes land between beats too — keep the rhythm going.' },
      { beat: 33, text: 'Your combo grows with every hit. A miss resets it — no pressure here.' },
      { beat: 43, text: 'Almost there. Watch the EARLY / LATE hint under your judgement.' },
      { beat: 62, text: 'That is the basics! Tutorial 2 teaches holds and chords.' }
    ],
    'tutorial-2': [
      { beat: 0, text: 'Long notes are HOLDS: press as the head crosses, then keep holding.' },
      { beat: 6.5, text: 'Hold until the tail passes the receptor, then let go.' },
      { beat: 22, text: 'You can tap other lanes while holding — try it!' },
      { beat: 32.5, text: 'Two notes at once are CHORDS: press both keys together.' },
      { beat: 46.5, text: 'Alternating patterns: left, right, left, right…' },
      { beat: 57, text: 'Staircase time — walk across all four lanes: {keys4}' },
      { beat: 66.5, text: 'Double hold! Keep both keys down.' },
      { beat: 74, text: 'Holds and chords mastered. Tutorial 3 introduces 7K.' }
    ],
    'tutorial-3': [
      { beat: 0, text: 'Welcome to 7K — seven lanes, thumbs on the middle key: {keys7}' },
      { beat: 6.5, text: 'One note per lane first. Feel where each key lives.' },
      { beat: 22.5, text: 'A STREAM: steady eighth notes. Stay relaxed, keep it even.' },
      { beat: 36.5, text: 'Holds on the outside, tap in the middle.' },
      { beat: 42.5, text: 'Chords in 7K — symmetric pairs feel great.' },
      { beat: 52.5, text: 'Full stream! If it feels fast, lower Scroll speed in Settings.' },
      { beat: 70.5, text: 'Try mods later: Rate, Mirror and Random live on the stage screen.' },
      { beat: 84, text: 'Graduation! Esc/P pauses, ` restarts. Now take a real stage.' }
    ]
  };

  const CHARTS = { 'tutorial-1': chart1, 'tutorial-2': chart2, 'tutorial-3': chart3 };

  function tutorialMaps() {
    return TUTORIAL_TRACKS.map((track, i) => {
      const beat = 60000 / track.bpm;
      return {
        id: track.id, title: track.title, artist: track.artist, creator: 'Bias Beat Academy',
        difficultyName: 'Tutorial', genre: 'Tutorial',
        tags: ['tutorial', 'lesson ' + (i + 1)], keys: track.keys, bpm: track.bpm,
        offsetMs: 0, durationMs: tracks.durationMs(track),
        audio: { type: 'builtin', trackId: track.id },
        background: null, accentTheme: 'seoul-neon', hue: track.hue,
        sections: tracks.sectionMarkers(track), lyrics: [],
        prompts: PROMPTS[track.id].map(p => ({ time: Math.round(p.beat * beat), text: p.text })),
        notes: CHARTS[track.id](), source: 'tutorial', tutorial: true, tutorialOrder: i + 1
      };
    });
  }
  function trackById(id) { return TUTORIAL_TRACKS.find(t => t.id === id) || null; }
  function nextTutorialId(id) {
    const idx = TUTORIAL_TRACKS.findIndex(t => t.id === id);
    return idx >= 0 && idx < TUTORIAL_TRACKS.length - 1 ? TUTORIAL_TRACKS[idx + 1].id : null;
  }
  /* Completion bookkeeping (pure, unit-tested): returns a new done-map. */
  function markComplete(done, id) {
    const next = Object.assign({}, done || {});
    if (TUTORIAL_TRACKS.some(t => t.id === id)) next[id] = true;
    return next;
  }
  function completedCount(done) {
    return TUTORIAL_TRACKS.filter(t => done && done[t.id]).length;
  }

  return { TUTORIAL_TRACKS, tutorialMaps, trackById, nextTutorialId, markComplete, completedCount };
});
