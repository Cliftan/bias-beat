/* Procedural music engine for the 3 tutorial stages (original,
 * non-K-pop lesson tracks defined in tutorials.js), generated with
 * WebAudio. There are no other built-in stages: real songs enter via
 * the editor/import flow with the user's own audio files.
 *
 * Music is described as 16th-note step patterns so the audio scheduler
 * and the charts share the exact same beat grid: chart notes always
 * land on audible beats. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.tracks = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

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

  /* Legacy custom maps may reference removed built-in track ids;
   * they resolve to null here and callers fall back to a tutorial
   * track so old remixes still play instead of crashing. */
  function trackById() { return null; }

  return { beatMs, durationMs, musicEvents, sectionMarkers, trackById };
});
