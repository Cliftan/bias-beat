/* Gameplay perf bench: dense chart + blurred group background.
 * Run: xvfb-run -a npx electron tools/perf-bench.js --no-sandbox
 * Prints frameStats JSON after ~5s of gameplay. */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1920, height: 1080, show: false,
    webPreferences: { sandbox: false } });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise(r => setTimeout(r, 3000));
  const out = await win.webContents.executeJavaScript(`(async () => {
    document.body.classList.add('admin-redesign');
    if (window.BF.config) window.BF.config.ADMIN_BUILD = true;
    const s = window.BF.state.settings;
    Object.assign(s, { countdownMs: 0, countInBeats: 0, effects: 'low',
      bgBlur: 8, bgDim: 0.35, noteSize: 1.45, laneWidthScale: 1.3,
      fpsCap: 'unlimited', noFail: true, binderDarkMode: false });
    const cv = document.createElement('canvas'); cv.width = 1920; cv.height = 1080;
    const c = cv.getContext('2d');
    const g = c.createLinearGradient(0, 0, 1920, 1080);
    g.addColorStop(0, '#7a3b69'); g.addColorStop(.5, '#e5488c'); g.addColorStop(1, '#241331');
    c.fillStyle = g; c.fillRect(0, 0, 1920, 1080);
    for (let i = 0; i < 400; i++) { c.fillStyle = 'hsla(' + (i * 37 % 360) + ',80%,70%,.5)';
      c.beginPath(); c.arc(i * 173 % 1920, i * 97 % 1080, 30 + i % 60, 0, 7); c.fill(); }
    const notes = [];
    for (let t = 500; t < 30000; t += 125) {
      notes.push({ time: t, lane: (t / 125) % 4 });
      if (t % 500 === 0) notes.push({ time: t, lane: ((t / 125) + 2) % 4 });
      if (t % 2000 === 500) notes.push({ time: t, lane: ((t / 125) + 1) % 4, endTime: t + 900 });
    }
    notes.sort((a, b) => a.time - b.time);
    const base = window.BF.state.maps.find(m => m.tutorial) || window.BF.state.maps[0];
    const map = Object.assign({}, base, { id: 'bench', title: 'Bench', artist: 'Bench',
      difficultyName: 'Comeback', keys: 4, bpm: 140, offsetMs: 0, notes,
      durationMs: 32000, hue: 320, sections: [], lyrics: [], prompts: [],
      background: { dataUrl: cv.toDataURL('image/jpeg', 0.85) }, audio: null });
    await window.BF.game.start(map, {});
    await new Promise(r => setTimeout(r, 1200));
    // Headless rAF is throttled; time draw() directly, dense window.
    const times = []; const slow = [];
    const cold0 = performance.now(); window.BF.game.drawOnce(6000);
    const coldMs = performance.now() - cold0;
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      window.BF.game.drawOnce(6000 + (i % 120) * 16);
      times.push(performance.now() - t0); if (times[times.length-1] > 20) slow.push([i, Math.round(times[times.length-1])]);
    }
    const times2 = [];
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      window.BF.game.drawOnce(6000 + (i % 120) * 16);
      times2.push(performance.now() - t0);
    }
    times2.sort((a, b) => a - b);
    times.sort((a, b) => a - b);
    const bench = { coldMs, slow, avg: times.reduce((a, b) => a + b, 0) / times.length,
      p50: times[150], p95: times[285], max: times[299],
      avg2: times2.reduce((a, b) => a + b, 0) / times2.length,
      p95_2: times2[285], max2: times2[299] };
    const stats = window.BF.game.frameStats();
    const layout = window.BF.game.layout();
    window.BF.game.quit();
    return { bench, stats, layout, notes: notes.length, dpr: devicePixelRatio };
  })()`);
  console.log(JSON.stringify(out));
  app.exit(0);
});
