/* Audio engine.
 * Timing rule: song position always derives from AudioContext.currentTime
 * (the audio clock), never from performance.now()/rAF, so notes cannot
 * drift from the music. Pause = ctx.suspend(), which freezes the audio
 * clock itself, so resume cannot desync. Custom audio is decoded once
 * (decodeAudioData) and played via BufferSource, so rate + seek + pause
 * all work. Tutorial tracks are scheduled procedurally with lookahead. */
(function () {
  'use strict';
  const tracks = window.BF.tracks;
  const hitsoundCore = window.BF.hitsound;

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.musicGain = null;
      this.sfxGain = null;
      this.masterGain = null;
      this.masterVolume = 1;
      this.muted = false;
      this.hitsoundStyle = hitsoundCore.DEFAULT_HITSOUND_STYLE;
      this.customHitsound = null; // {name, dataUrl} or null
      this.customHitsoundBuffer = null;
      this.customHitsoundKey = null;
      this.builtinHitsoundBuffer = null; // Creamy Keyboard sample
      this.builtinHitsoundLoading = false;
      this.lastHitAt = -1;   // ctx time of last hit voice (chord staging)
      this.hitBurst = 0;     // simultaneous voices in current chord
      this.hitVoiceCount = 0; // monotonic: voices actually started
                              // (smoke/debug; burst resets on timing,
                              // this never does)
      this.noiseBuffer = null;
      this.schedulerTimer = null;
      this.source = null;        // BufferSource for custom audio
      this.playing = false;
      this.paused = false;
      this.rate = 1;
      this.originSongMs = 0;     // song position at originCtxTime
      this.originCtxTime = 0;
      this.scheduledUntilMs = 0;
      this.track = null;         // tutorial track def, or null for buffer
      this.bpm = 120;
      this.offsetMs = 0;
      this.metronome = false;
      this.countInClicks = [];   // [{songMs, count, accent}] before song 0
      this.countInIndex = 0;     // next click to schedule
      this.countInVolume = 0.8;
      this.countInScheduled = 0; // clicks scheduled this run (smoke/debug)
      this.clickNodes = [];      // live click oscillators, stopped on stop()
      this.onEnded = null;
      this.durationMs = 0;
    }

    ensureCtx() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
      // Gentle master compressor so dense drops do not clip.
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 6;
      // Dedicated hit-sound limiter: chords stack several voices at
      // the same instant; this keeps the transient punchy without
      // letting a 4-note chord clip or pump the music.
      const sfxLimiter = this.ctx.createDynamicsCompressor();
      sfxLimiter.threshold.value = -16; sfxLimiter.knee.value = 4;
      sfxLimiter.ratio.value = 12; sfxLimiter.attack.value = 0.001;
      sfxLimiter.release.value = 0.08;
      this.sfxGain.connect(sfxLimiter); sfxLimiter.connect(this.masterGain);
      this.musicGain.connect(this.masterGain);
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this._loadBuiltinHitsound();
      return this.ctx;
    }

    setVolumes(music, sfx, master) {
      this.ensureCtx();
      this.musicGain.gain.value = music;
      this.sfxGain.gain.value = sfx;
      if (master != null) this.masterVolume = master;
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    /* Smooth music-gain ramp (preview fade in/out). */
    fadeMusicTo(value, seconds) {
      this.ensureCtx();
      const t = this.ctx.currentTime;
      const gain = this.musicGain.gain;
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(gain.value, t);
      gain.linearRampToValueAtTime(Math.max(0, Math.min(1, value)), t + Math.max(0.01, seconds || 0.5));
    }
    setMuted(muted) {
      this.muted = !!muted;
      if (this.masterGain) this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
    setHitsoundStyle(style) {
      this.hitsoundStyle = hitsoundCore.normalizeHitsoundStyle(style);
    }
    /* Decode the one built-in Creamy Keyboard keystroke
     * (src/core/hitsoundSample.js data URL) once, as soon as
     * the audio context exists, so the first gameplay hit is
     * never silent. */
    _loadBuiltinHitsound() {
      if (this.builtinHitsoundBuffer || this.builtinHitsoundLoading) return;
      const dataUrl = window.BF.hitsoundSampleDataUrl;
      if (!dataUrl || !this.ctx) return;
      this.builtinHitsoundLoading = true;
      const b64 = dataUrl.split(',')[1] || '';
      let bytes;
      try {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } catch (e) { this.builtinHitsoundLoading = false; return; }
      Promise.resolve(this.ctx.decodeAudioData(bytes.buffer.slice(0)))
        .then(buf => { this.builtinHitsoundBuffer = buf; })
        .catch(() => { /* hits stay silent until a custom file loads */ })
        .then(() => { this.builtinHitsoundLoading = false; });
    }
    /* Resolves when the built-in sample is decoded (smoke/test
     * button); resolves false on timeout instead of hanging. */
    async whenBuiltinHitsoundReady(timeoutMs) {
      this.ensureCtx();
      const deadline = Date.now() + (timeoutMs || 3000);
      while (!this.builtinHitsoundBuffer && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 20));
      }
      return !!this.builtinHitsoundBuffer;
    }
    /* Imported custom hitsound (Settings -> Audio). Decoded once
     * and cached; until it decodes (or if it fails) the selected built-in
     * plays, so gameplay never goes silent. Same file is used
     * for taps, hold heads/tails and editor preview (never hold ticks). */
    setCustomHitsound(custom) {
      const clean = hitsoundCore.sanitizeCustomHitsound(custom);
      const key = clean ? clean.dataUrl : null;
      if (key === this.customHitsoundKey) return;
      this.customHitsoundKey = key;
      this.customHitsound = clean;
      this.customHitsoundBuffer = null;
      if (!clean) return;
      this.ensureCtx();
      const b64 = clean.dataUrl.split(',')[1] || '';
      let bytes;
      try {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } catch (e) { return; }
      const decode = this.ctx.decodeAudioData
        ? this.ctx.decodeAudioData(bytes.buffer.slice(0))
        : Promise.reject(new Error('no decodeAudioData'));
      Promise.resolve(decode).then(buf => {
        if (this.customHitsoundKey === key) this.customHitsoundBuffer = buf;
      }).catch(() => { /* keep built-in fallback */ });
    }
    click(accent) {
      this.ensureCtx();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this._click(this.ctx.currentTime, !!accent);
    }

    ctxTimeFor(songMs) {
      return this.originCtxTime + (songMs - this.originSongMs) / (1000 * this.rate);
    }
    positionMs() {
      if (!this.ctx || !this.playing) return this.originSongMs;
      return this.originSongMs + (this.ctx.currentTime - this.originCtxTime) * 1000 * this.rate;
    }
    /* How far the audio clock runs ahead of what reaches the ears.
     * Prefer getOutputTimestamp() (maps the frame being output now);
     * fall back to outputLatency, then baseLatency. Clamped sane. */
    outputLatencyMs() {
      if (!this.ctx) return 0;
      const nowMs = performance.now();
      if (this._latCacheAt && nowMs - this._latCacheAt < 500) return this._latCache;
      const val = this._outputLatencyMsRaw();
      this._latCacheAt = nowMs; this._latCache = val;
      return val;
    }
    _outputLatencyMsRaw() {
      let sec = NaN;
      if (typeof this.ctx.getOutputTimestamp === 'function') {
        try {
          const ts = this.ctx.getOutputTimestamp();
          if (ts && Number.isFinite(ts.contextTime) && Number.isFinite(ts.outputTimestamp) && ts.outputTimestamp > 0) {
            const audibleCtxTime = ts.contextTime + (performance.now() - ts.outputTimestamp) / 1000;
            sec = this.ctx.currentTime - audibleCtxTime;
          }
        } catch (e) { /* fall through */ }
      }
      if (!Number.isFinite(sec) || sec < 0 || sec > 0.5) {
        sec = this.ctx.outputLatency;
        if (!Number.isFinite(sec) || sec <= 0) sec = this.ctx.baseLatency;
      }
      if (!Number.isFinite(sec) || sec < 0) return 0;
      return Math.min(sec, 0.5) * 1000;
    }
    /* Song position as heard right now (what render/judgement use). */
    audiblePositionMs() {
      return this.positionMs() - this.outputLatencyMs() * this.rate;
    }
    isPlaying() { return this.playing && !this.paused; }

    async decode(bytes) {
      this.ensureCtx();
      // decodeAudioData detaches the buffer; hand it a copy.
      return this.ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }

    _begin(opts) {
      this.ensureCtx();
      this.stop();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.rate = Math.min(2, Math.max(0.25, Number(opts.rate) || 1)); // rate mod max 2.00x; editor preview min 0.5x
      this.bpm = opts.bpm || 120;
      this.offsetMs = opts.offsetMs || 0;
      // Tempo map for the editor metronome (v1.6); falls back to the
      // single bpm/offset section for gameplay/preview.
      this.timingPoints = window.BF.logic.sanitizeTimingPoints(
        opts.timingPoints, this.bpm, this.offsetMs);
      this.metronome = !!opts.metronome;
      this.countInClicks = Array.isArray(opts.countInClicks) ? opts.countInClicks : [];
      this.countInIndex = 0;
      this.countInScheduled = 0;
      this.countInVolume = opts.countInVolume != null ? opts.countInVolume : 0.8;
      this.durationMs = opts.durationMs || 0;
      this.onEnded = opts.onEnded || null;
      const startFromMs = opts.startFromMs || 0;
      this.originSongMs = startFromMs;
      this.originCtxTime = this.ctx.currentTime + 0.08;
      this.scheduledUntilMs = Math.max(0, startFromMs);
      this.playing = true;
      this.paused = false;
    }

    playProcedural(track, opts) {
      this._begin(Object.assign({}, opts, { bpm: track.bpm, durationMs: tracks.durationMs(track) }));
      this.track = track;
      this._startScheduler();
    }

    playBuffer(buffer, opts) {
      this._begin(Object.assign({}, opts, { durationMs: buffer.duration * 1000 }));
      this.track = null;
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = this.rate;
      src.connect(this.musicGain);
      const startFromMs = opts.startFromMs || 0;
      if (startFromMs < 0) {
        // Lead-in/countdown: source starts when song time reaches 0.
        src.start(this.ctxTimeFor(0), 0);
      } else {
        src.start(this.originCtxTime, startFromMs / 1000);
      }
      src.onended = () => { if (this.source === src && this.playing && !this.paused) this._ended(); };
      this.source = src;
      this._startScheduler(); // for metronome clicks
    }

    _startScheduler() {
      this._schedule();
      this.schedulerTimer = setInterval(() => this._schedule(), 25);
    }

    _schedule() {
      if (!this.playing || this.paused) return;
      const horizon = this.positionMs() + 180; // schedule 180ms ahead
      // Count-in clicks (before song time 0) ride the same audio
      // clock as the song, so latency/rate shift them together with
      // the music and they land exactly on the beat grid. Pause
      // suspends the clock, freezing pending clicks in place.
      while (this.countInIndex < this.countInClicks.length &&
             this.countInClicks[this.countInIndex].songMs < horizon) {
        const click = this.countInClicks[this.countInIndex++];
        this._countInClick(this.ctxTimeFor(click.songMs), click.accent);
        this.countInScheduled++;
      }
      if (horizon <= this.scheduledUntilMs) return;
      const from = this.scheduledUntilMs;
      if (this.track) {
        for (const ev of tracks.musicEvents(this.track, from, horizon)) {
          this._playEvent(ev, this.ctxTimeFor(ev.timeMs));
        }
      }
      if (this.metronome) {
        // Piecewise: clicks follow every tempo section, accent on
        // each section's downbeats.
        for (const beat of window.BF.logic.metronomeBeatsInRange(
          this.timingPoints, from, horizon)) {
          this._click(this.ctxTimeFor(beat.time), beat.accent);
        }
      }
      this.scheduledUntilMs = horizon;
      if (this.durationMs && this.positionMs() > this.durationMs + 400 && !this.source) this._ended();
    }

    _ended() {
      const cb = this.onEnded;
      this.stop();
      if (cb) cb();
    }

    async pause() {
      if (!this.playing || this.paused) return;
      this.paused = true;
      await this.ctx.suspend(); // freezes currentTime: zero desync
    }
    async resume() {
      if (!this.playing || !this.paused) return;
      this.paused = false;
      await this.ctx.resume();
    }

    stop() {
      if (this.schedulerTimer) { clearInterval(this.schedulerTimer); this.schedulerTimer = null; }
      for (const node of this.clickNodes) {
        try { node.stop(); } catch (e) { /* already stopped */ }
      }
      this.clickNodes = [];
      this.countInClicks = [];
      this.countInIndex = 0;
      if (this.source) {
        try { this.source.onended = null; this.source.stop(); } catch (e) { /* already stopped */ }
        this.source = null;
      }
      if (this.ctx && this.ctx.state === 'suspended' && !this.playing) this.ctx.resume();
      this.playing = false;
      this.paused = false;
      this.track = null;
    }

    /* ---- synth voices for tutorial music / clicks ---- */
    _env(gainNode, t, peak, durSec) {
      gainNode.gain.setValueAtTime(0, t);
      gainNode.gain.linearRampToValueAtTime(peak, t + 0.005);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, t + durSec);
    }
    _osc(type, freq, t, durSec, peak, dest) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type; osc.frequency.setValueAtTime(freq, t);
      this._env(g, t, peak, durSec);
      osc.connect(g); g.connect(dest || this.musicGain);
      osc.start(t); osc.stop(t + durSec + 0.05);
      return osc;
    }
    _noise(t, durSec, peak, filterType, freq) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = filterType; filter.frequency.value = freq;
      const g = this.ctx.createGain();
      this._env(g, t, peak, durSec);
      src.connect(filter); filter.connect(g); g.connect(this.musicGain);
      src.start(t); src.stop(t + durSec + 0.05);
    }
    _playEvent(ev, t) {
      if (t < this.ctx.currentTime - 0.05) return;
      const v = ev.velocity || 1;
      const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);
      switch (ev.type) {
        case 'kick': {
          const osc = this._osc('sine', 150, t, 0.16, 0.9 * v);
          osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
          break;
        }
        case 'snare': this._noise(t, 0.14, 0.5 * v, 'bandpass', 1800); break;
        case 'clap': this._noise(t, 0.18, 0.45 * v, 'bandpass', 1200); this._noise(t + 0.03, 0.12, 0.3 * v, 'bandpass', 1500); break;
        case 'hat': this._noise(t, 0.05, 0.22 * v, 'highpass', 7500); break;
        case 'bass': this._osc('triangle', midiHz(ev.midi), t, 0.22, 0.55 * v); break;
        case 'pad': this._osc('sawtooth', midiHz(ev.midi), t, (ev.durMs || 1000) / 1000, 0.05 * v); break;
        case 'melody': {
          const wave = this.track ? this.track.wave : 'square';
          this._osc(wave, midiHz(ev.midi), t, 0.28, 0.16 * v);
          this._osc('sine', midiHz(ev.midi) * 2, t, 0.18, 0.05 * v);
          break;
        }
      }
    }
    _click(t, accent) {
      this._osc('sine', accent ? 1560 : 1040, t, 0.06, 0.25, this.sfxGain);
    }
    /* Count-in click: final beat highest, first beat in between.
     * Own volume, routed through the hit-sound gain. Nodes are
     * tracked so stop()/restart cancels clicks not yet heard. */
    _countInClick(t, accent) {
      if (this.countInVolume <= 0) return;
      const freq = accent === 'final' ? 1760 : accent === 'first' ? 1320 : 1040;
      const peak = (accent === 'final' ? 0.34 : 0.26) * this.countInVolume;
      const osc = this._osc('sine', freq, t, 0.07, peak, this.sfxGain);
      this.clickNodes.push(osc);
      if (this.clickNodes.length > 32) this.clickNodes.splice(0, this.clickNodes.length - 32);
    }
    countInState() {
      return { total: this.countInClicks.length, scheduled: this.countInScheduled };
    }
    _hitLayer(l, t, voiceGain) {
      const start = t + (l.delaySec || 0);
      const g = this.ctx.createGain();
      const peak = Math.max(0.0002, l.peak * voiceGain);
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(peak, start + l.attackSec);
      g.gain.exponentialRampToValueAtTime(0.0001, start + l.decaySec);
      let head;
      if (l.kind === 'noise') {
        head = this.ctx.createBufferSource();
        head.buffer = this.noiseBuffer;
        head.loop = true;
        // Random offset so repeated stream hits are not the exact
        // same noise slice (avoids a mechanical loop feel).
        head.loopStart = Math.random() * 0.5;
        head.loopEnd = head.loopStart + 0.5;
      } else {
        head = this.ctx.createOscillator();
        head.type = l.wave || 'sine';
        head.frequency.setValueAtTime(l.freq, start);
        if (l.freqEnd && l.freqEnd !== l.freq) {
          head.frequency.exponentialRampToValueAtTime(
            l.freqEnd, start + l.decaySec);
        }
      }
      let node = head;
      if (l.filter) {
        const filter = this.ctx.createBiquadFilter();
        filter.type = l.filter.type;
        filter.frequency.value = l.filter.freq;
        filter.Q.value = l.filter.q || 0.7;
        node.connect(filter); node = filter;
      }
      node.connect(g); g.connect(this.sfxGain);
      head.start(start);
      head.stop(start + l.decaySec + 0.05);
    }
    /* Hit feedback. Accepts the old boolean form (good/bad) or
     * {judgement, combo, kind} for brightness/milestone/hold
     * variation. Simultaneous chord voices are gain-staged down
     * (see hitsoundCore.chordGain) plus the sfx limiter. */
    hitSound(arg) {
      this.ensureCtx();
      if (this.ctx.state === 'suspended') {
        // Autoplay-policy suspension (e.g. first Settings test
        // click): wake the context so the next hit sounds. Gameplay
        // pause also suspends, but that must stay frozen.
        if (!this.paused) this.ctx.resume();
        return;
      }
      const opts = (arg && typeof arg === 'object')
        ? arg : { judgement: arg ? 'Perfect' : 'Bad' };
      // Holds sound only on initial press and release — tick
      // pulses during a hold are silent for every style/custom.
      if (opts.kind === 'hold-tick') return;
      const t0 = this.ctx.currentTime;
      if ((opts.kind || 'hit') === 'hit' && t0 - this.lastHitAt < 0.006) return;
      if (t0 - this.lastHitAt < 0.018) this.hitBurst++;
      else this.hitBurst = 0;
      this.lastHitAt = t0;
      // Custom file overrides both built-ins. Otherwise selected
      // style: Creamy sample or Stream Pop synth layers. Same
      // sound for taps/hold heads/tails within the style.
      const voice = hitsoundCore.hitsoundVoice(this.hitsoundStyle, opts);
      const buffer = this.customHitsoundBuffer ||
        (voice.sample ? this.builtinHitsoundBuffer : null);
      if (buffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        const g = this.ctx.createGain();
        g.gain.value = (this.customHitsoundBuffer
          ? hitsoundCore.customHitsoundGain(opts) : voice.gain) *
          hitsoundCore.chordGain(this.hitBurst);
        src.connect(g); g.connect(this.sfxGain);
        src.start(t0);
        this.hitVoiceCount++;
        return;
      }
      if (voice.sample) { this._loadBuiltinHitsound(); return; }
      if (!voice.layers.length) return;
      this.hitVoiceCount++;
      const voiceGain = voice.gain * hitsoundCore.chordGain(this.hitBurst);
      for (const l of voice.layers) this._hitLayer(l, t0, voiceGain);
    }
  }

  window.BF = window.BF || {};
  window.BF.audio = new AudioEngine();
})();
