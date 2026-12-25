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

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.musicGain = null;
      this.sfxGain = null;
      this.masterGain = null;
      this.masterVolume = 1;
      this.muted = false;
      this.hitsoundStyle = 'classic';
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
      this.musicGain.connect(this.masterGain); this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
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
    setHitsoundStyle(style) { this.hitsoundStyle = style || 'classic'; }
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
      this.rate = opts.rate || 1;
      this.bpm = opts.bpm || 120;
      this.offsetMs = opts.offsetMs || 0;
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
        const beatMs = 60000 / this.bpm;
        const firstBeat = Math.ceil((from - this.offsetMs) / beatMs);
        for (let b = firstBeat; ; b++) {
          const t = this.offsetMs + b * beatMs;
          if (t >= horizon) break;
          if (t >= from) this._click(this.ctxTimeFor(t), b % 4 === 0);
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

    /* ---- synth voices (all original, no samples) ---- */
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
    hitSound(good) {
      if (this.hitsoundStyle === 'off') return;
      this.ensureCtx();
      if (this.ctx.state === 'suspended') return;
      const t = this.ctx.currentTime;
      if (!good) { this._osc('sawtooth', 160, t, 0.12, 0.10, this.sfxGain); return; }
      if (this.hitsoundStyle === 'soft') {
        this._osc('sine', 880, t, 0.09, 0.07, this.sfxGain);
      } else if (this.hitsoundStyle === 'click') {
        this._osc('square', 2200, t, 0.025, 0.06, this.sfxGain);
      } else { // classic
        this._osc('sine', 1320, t, 0.05, 0.12, this.sfxGain);
      }
    }
  }

  window.BF = window.BF || {};
  window.BF.audio = new AudioEngine();
})();
