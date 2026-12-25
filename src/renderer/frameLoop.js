/* Frame pacing for gameplay + editor preview (v1.4.5).
 *
 * Plain requestAnimationFrame is vsync-capped at the display refresh
 * rate. When the player picks a higher FPS cap, main.js launches
 * Chromium with --disable-frame-rate-limit + --disable-gpu-vsync
 * (read from the persisted setting before app ready), which lets rAF
 * fire faster than the display. This loop then software-paces frames
 * to the chosen cap so 120/240/360 don't become "as fast as possible":
 * a deadline is advanced by the target interval each frame, we sleep
 * with setTimeout until just before it, then hand off to rAF so the
 * draw still lands on a compositor frame. Missed deadlines are
 * skipped, never burst-caught-up.
 *
 * 'display' cap = plain rAF (vsync), exactly the pre-v1.4.5 behavior.
 * 'unlimited' = a 1ms floor (~1000 FPS ceiling) so the loop always
 * yields to input/audio instead of busy-spinning a core.
 *
 * Timing safety: this only paces *drawing*. Song position, miss
 * timing and judgement all come from the audio clock / event
 * timestamps, so frame rate cannot change accuracy. */
(function () {
  'use strict';

  function createLoop(opts) {
    const onFrame = opts.onFrame;
    const getCap = opts.getCap;
    let running = false;
    let rafId = 0;
    let timerId = 0;
    let deadline = 0;      // performance.now() target for next frame
    let lastFrameAt = 0;
    const stats = { frames: 0, lastIntervalMs: 0, intervals: [] };

    function intervalMs(cap) {
      if (cap === 'unlimited') return 1;
      const n = Number(cap);
      return n > 0 ? 1000 / n : 0; // 0 = display / vsync
    }

    function schedule() {
      if (!running) return;
      const interval = intervalMs(getCap());
      if (!interval) { rafId = requestAnimationFrame(tick); return; }
      const now = performance.now();
      if (!deadline) deadline = now; // first frame immediately
      const delay = deadline - now;
      if (delay <= 0) {
        rafId = requestAnimationFrame(tick);
      } else if (delay > 2) {
        // Sleep most of the way, wake slightly early, re-check.
        timerId = setTimeout(schedule, delay - 1);
      } else {
        timerId = setTimeout(() => { rafId = requestAnimationFrame(tick); }, delay);
      }
    }

    function tick() {
      if (!running) return;
      const now = performance.now();
      if (lastFrameAt) {
        stats.lastIntervalMs = now - lastFrameAt;
        stats.intervals.push(stats.lastIntervalMs);
        if (stats.intervals.length > 600) stats.intervals.shift();
      }
      lastFrameAt = now;
      stats.frames++;
      const interval = intervalMs(getCap());
      if (interval) {
        deadline += interval;
        // Fell behind (long draw / tab jank): skip missed slots
        // instead of bursting frames to catch up.
        if (deadline < now - interval) deadline = now + interval;
      } else {
        deadline = 0;
      }
      onFrame();
      schedule();
    }

    return {
      start() {
        if (running) return;
        running = true;
        deadline = 0;
        lastFrameAt = 0;
        schedule();
      },
      stop() {
        running = false;
        cancelAnimationFrame(rafId);
        clearTimeout(timerId);
        rafId = 0; timerId = 0; deadline = 0;
      },
      isRunning: () => running,
      stats() {
        const iv = stats.intervals;
        const avg = iv.length ? iv.reduce((a, b) => a + b, 0) / iv.length : 0;
        return {
          frames: stats.frames,
          lastIntervalMs: Math.round(stats.lastIntervalMs * 100) / 100,
          avgIntervalMs: Math.round(avg * 100) / 100,
          measuredFps: avg ? Math.round(1000 / avg) : 0
        };
      }
    };
  }

  window.BF = window.BF || {};
  window.BF.frameLoop = { createLoop };
})();
