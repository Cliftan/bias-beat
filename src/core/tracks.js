/* Built-in ORIGINAL K-pop-style tracks, generated procedurally with
 * WebAudio. Fictional titles/artists only — no real songs, lyrics,
 * idol names or logos. Real K-pop songs enter via the editor/import
 * flow with the user's own audio files.
 *
 * Music is described as 16th-note step patterns so the audio scheduler
 * and the chart generator share the exact same beat grid: chart notes
 * always land on audible beats. */
(function (root, factory) {
  const logic = (typeof module !== 'undefined' && module.exports)
    ? require('./logic.js') : root.BF.logic;
  const api = factory(logic);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.tracks = api;
})(typeof window !== 'undefined' ? window : globalThis, function (logic) {
  'use strict';

  const MAJOR = [0, 2, 4, 5, 7, 9, 11];
  const MINOR = [0, 2, 3, 5, 7, 8, 10];

  // melody: 16 steps per bar, scale degree (0-13, wraps octaves) or null.
  // chords: scale-degree root per bar (4-bar loop). style drives drums.
  // A mix of everything: bright girl-group synth-pop, hard-hitting
  // boy-group hip-hop/EDM drop, cute bubblegum, retro funk/disco-pop,
  // softer R&B/ballad-pop. All fictional titles/artists.
  const TRACKS = [
    {
      id: 'neon-comeback', title: 'Neon Comeback', artist: 'LUMINA', genre: 'K-Pop',
      style: 'bright girl-group synth-pop', styleKey: 'bright', profile: 'standard',
      bpm: 116, keys: 4, difficultyName: 'Debut', density: 0.36,
      bars: 28, rootMidi: 60, scale: MAJOR, chords: [0, 4, 5, 3], wave: 'square', hue: 330,
      melody: [7, null, 9, null, 11, null, 9, 7, 8, null, 7, null, 5, null, 4, null],
      sections: ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Post-Chorus', 'Verse', 'Chorus', 'Bridge', 'Final Chorus', 'Outro']
    },
    {
      id: 'encore-stage', title: 'Encore Stage', artist: 'NOCTURNE', genre: 'K-Pop',
      style: 'hard-hitting boy-group hip-hop / EDM drop', styleKey: 'hard', profile: 'drop',
      bpm: 142, keys: 7, difficultyName: 'Encore', density: 0.72,
      bars: 32, rootMidi: 55, scale: MINOR, chords: [0, 0, 5, 6], wave: 'sawtooth', hue: 350,
      melody: [7, 7, null, 10, 7, null, 12, 10, 9, null, 7, 9, 10, null, 14, 12],
      sections: ['Intro', 'Rap', 'Pre-Chorus', 'Chorus', 'Post-Chorus', 'Rap', 'Chorus', 'Dance Break', 'Final Chorus', 'Outro']
    },
    {
      id: 'bubble-heart', title: 'Bubble Heart', artist: 'PUDDING CLUB', genre: 'K-Pop',
      style: 'cute bubblegum pop', styleKey: 'bubblegum', profile: 'bubblegum',
      bpm: 108, keys: 4, difficultyName: 'Trainee', density: 0.24,
      bars: 26, rootMidi: 64, scale: MAJOR, chords: [0, 5, 3, 4], wave: 'sine', hue: 315,
      melody: [11, null, 9, null, 7, null, 9, null, 11, null, 12, null, 11, 9, 7, null],
      sections: ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Post-Chorus', 'Verse', 'Chorus', 'Bridge', 'Final Chorus', 'Outro']
    },
    {
      id: 'mirrorball-seoul', title: 'Mirrorball Seoul', artist: 'DISCO DAYDREAM', genre: 'K-Pop',
      style: 'retro funk / disco-pop', styleKey: 'funk', profile: 'funk',
      bpm: 122, keys: 7, difficultyName: 'Comeback', density: 0.52,
      bars: 30, rootMidi: 57, scale: MINOR, chords: [0, 3, 5, 4], wave: 'square', hue: 265,
      melody: [7, null, 10, null, 9, 7, null, 5, 7, null, 10, null, 12, 10, 9, null],
      sections: ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Dance Break', 'Verse', 'Chorus', 'Bridge', 'Final Chorus', 'Outro']
    },
    {
      id: 'lightstick-ocean', title: 'Lightstick Ocean', artist: 'AERIS', genre: 'K-Pop',
      style: 'soft R&B / ballad-pop', styleKey: 'rnb', profile: 'ballad',
      bpm: 96, keys: 4, difficultyName: 'Debut', density: 0.32,
      bars: 26, rootMidi: 62, scale: MAJOR, chords: [0, 3, 4, 5], wave: 'sine', hue: 45,
      melody: [7, null, null, 9, null, null, 11, null, 9, null, null, 8, 7, null, 5, null],
      sections: ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Verse', 'Chorus', 'Bridge', 'Final Chorus', 'Outro']
    }
  ];

  function beatMs(track) { return 60000 / track.bpm; }
  function durationMs(track) { return Math.round(track.bars * 4 * beatMs(track) + beatMs(track) * 2); }

  function degreeToMidi(track, degree, chordDegree) {
    const scale = track.scale;
    const idx = ((degree % 7) + 7) % 7;
    const octave = Math.floor(degree / 7);
    return track.rootMidi + scale[idx] + octave * 12 + (chordDegree ? 0 : 0);
  }

  /* Music events in [fromMs, toMs): {timeMs, type, midi, velocity}.
   * Types: kick, snare, hat, clap, bass, melody, pad. */
  function musicEvents(track, fromMs, toMs) {
    const events = [];
    const stepMs = beatMs(track) / 4; // 16th notes
    const firstStep = Math.max(0, Math.floor(fromMs / stepMs));
    const lastStep = Math.ceil(toMs / stepMs);
    const totalSteps = track.bars * 16;
    for (let step = firstStep; step < lastStep && step < totalSteps; step++) {
      const timeMs = step * stepMs;
      if (timeMs < fromMs || timeMs >= toMs) continue;
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const progress = bar / track.bars;
      const chorus = (progress > 0.3 && progress < 0.62) || progress > 0.8;
      const intro = progress < 0.08;
      const chordDegree = track.chords[bar % track.chords.length];
      // Drums/bass shaped per style.
      const sk = track.styleKey || 'bright';
      if (!intro) {
        if (sk === 'hard') {
          // 808-style syncopated kick, snare on 2 & 4, busy hats in the drop.
          if (s === 0 || s === 7 || s === 8 || (chorus && s === 10)) events.push({ timeMs, type: 'kick', velocity: 1 });
          if (s === 4 || s === 12) events.push({ timeMs, type: 'snare', velocity: 1 });
          if (s % 2 === 0 || chorus) events.push({ timeMs, type: 'hat', velocity: s % 4 === 2 ? 0.65 : 0.3 });
          if (s === 0 || s === 3 || s === 6 || s === 8 || s === 11) {
            events.push({ timeMs, type: 'bass', midi: degreeToMidi(track, chordDegree) - 12, velocity: 1 });
          }
        } else if (sk === 'funk') {
          // Disco four-on-floor, offbeat open hats, syncopated funk bass.
          if (s % 4 === 0) events.push({ timeMs, type: 'kick', velocity: 0.95 });
          if (s === 4 || s === 12) events.push({ timeMs, type: 'clap', velocity: 0.8 });
          if (s % 4 === 2) events.push({ timeMs, type: 'hat', velocity: 0.75 });
          else if (s % 2 === 0) events.push({ timeMs, type: 'hat', velocity: 0.3 });
          if ([0, 3, 6, 8, 11, 14].includes(s)) {
            const oct = s === 6 || s === 14 ? 12 : 0;
            events.push({ timeMs, type: 'bass', midi: degreeToMidi(track, chordDegree) - 12 + oct, velocity: 0.9 });
          }
        } else if (sk === 'rnb') {
          // Half-time soft drums, sparse hats, round sub bass.
          if (s === 0 || s === 10) events.push({ timeMs, type: 'kick', velocity: 0.8 });
          if (s === 8) events.push({ timeMs, type: 'snare', velocity: 0.55 });
          if (s % 4 === 0) events.push({ timeMs, type: 'hat', velocity: 0.25 });
          if (s === 0 || s === 8) {
            events.push({ timeMs, type: 'bass', midi: degreeToMidi(track, chordDegree) - 12, velocity: 0.85 });
          }
        } else if (sk === 'bubblegum') {
          // Bouncy kick/clap with sparkly hats.
          if (s === 0 || s === 8 || (chorus && s % 4 === 0)) events.push({ timeMs, type: 'kick', velocity: 0.9 });
          if (s === 4 || s === 12) events.push({ timeMs, type: 'clap', velocity: 0.85 });
          if (s % 2 === 0) events.push({ timeMs, type: 'hat', velocity: 0.4 });
          if (s % 4 === 0) {
            events.push({ timeMs, type: 'bass', midi: degreeToMidi(track, chordDegree) - 12, velocity: 0.8 });
          }
        } else {
          // Bright synth-pop: four-on-the-floor chorus, 8th-note bass.
          if (chorus ? s % 4 === 0 : s === 0 || s === 8) events.push({ timeMs, type: 'kick', velocity: 1 });
          if (s === 4 || s === 12) events.push({ timeMs, type: chorus ? 'clap' : 'snare', velocity: 0.9 });
          if (s % 2 === 0) events.push({ timeMs, type: 'hat', velocity: s % 4 === 2 ? 0.7 : 0.35 });
          if (chorus && s % 2 === 1) events.push({ timeMs, type: 'hat', velocity: 0.25 });
          if (s % 2 === 0) {
            events.push({ timeMs, type: 'bass', midi: degreeToMidi(track, chordDegree) - 12, velocity: s % 4 === 0 ? 1 : 0.7 });
          }
        }
      }
      // Pad chord at bar start.
      if (s === 0) {
        for (const deg of [chordDegree, chordDegree + 2, chordDegree + 4]) {
          events.push({ timeMs, type: 'pad', midi: degreeToMidi(track, deg), velocity: 0.32, durMs: beatMs(track) * 4 });
        }
      }
      // Melody pattern; transpose up a third in the final chorus.
      const deg = track.melody[s];
      if (deg != null && !intro) {
        const lift = progress > 0.8 ? 2 : 0;
        events.push({ timeMs, type: 'melody', midi: degreeToMidi(track, deg + lift) + 12, velocity: chorus ? 1 : 0.8 });
      }
    }
    return events;
  }

  function sectionMarkers(track) {
    const names = track.sections || [];
    const barMs = beatMs(track) * 4;
    return names.map((label, i) => ({
      time: Math.round((i / names.length) * track.bars * barMs),
      label
    }));
  }

  function builtinMaps() {
    return TRACKS.map(track => {
      const dur = durationMs(track);
      const notes = logic.autoChart({
        bpm: track.bpm, offsetMs: 0, durationMs: dur,
        keys: track.keys, density: track.density,
        seed: logic.hashString(track.id), profile: track.profile
      });
      return {
        id: 'builtin-' + track.id,
        title: track.title, artist: track.artist, creator: 'Stage Team',
        difficultyName: track.difficultyName, genre: track.genre,
        tags: ['k-pop', track.style], keys: track.keys, bpm: track.bpm,
        offsetMs: 0, durationMs: dur,
        audio: { type: 'builtin', trackId: track.id },
        background: null, accentTheme: 'seoul-neon', hue: track.hue,
        sections: sectionMarkers(track), lyrics: [],
        notes, source: 'builtin'
      };
    });
  }

  function trackById(id) { return TRACKS.find(t => t.id === id) || TRACKS[0]; }

  return { TRACKS, beatMs, durationMs, musicEvents, sectionMarkers, builtinMaps, trackById };
});
