/* Heuristic UI layout test for the admin Toploader Shelf.
 * Run: xvfb-run -a npx electron tools/ui-layout-test.js --no-sandbox
 * Loads the real renderer, forces the admin redesign, seeds extra
 * cards, then asserts DOM geometry at several window sizes:
 * dots centred, control rows aligned (height/baseline/gaps),
 * selected toploader fully visible (not clipped by header/scene),
 * cards standing on the plank, title/heart non-overlap.
 * Screenshots: UI_SHOT_DIR (default /tmp/biasbeat-ui). Exit 1 on fail. */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZES = [[1920, 1080], [1536, 864], [1440, 900], [1366, 768], [1280, 800], [1280, 720], [1100, 620], [1024, 700]];
const SHOT_DIR = process.env.UI_SHOT_DIR || '/tmp/biasbeat-ui';
fs.mkdirSync(SHOT_DIR, { recursive: true });
// Isolated profile: polish section seeds custom maps/favourites and
// must not leak into later runs (or the dev profile).
app.setPath('userData', fs.mkdtempSync('/tmp/biasbeat-ui-profile-'));

const SEED = `(() => {
  document.body.classList.add('admin-redesign');
  if (!window.__uiPin) { window.__uiPin = new MutationObserver(() => {
    if (!document.body.classList.contains('admin-redesign'))
      document.body.classList.add('admin-redesign');
    if (document.body.dataset.uiDark === '1' &&
        !document.body.classList.contains('admin-dark'))
      document.body.classList.add('admin-dark');
  }); window.__uiPin.observe(document.body, { attributes: true, attributeFilter: ['class'] }); }
  document.body.classList.remove('portrait-layout');
  const modalEl = document.getElementById('modal');
  if (modalEl) modalEl.hidden = true; // first-run tutorial prompt
  for (const id of ['shelf-prev','shelf-next']) {
    const el = document.getElementById(id); if (el) el.hidden = false;
  }
  const head = document.querySelector('.stage-browser-head h1');
  if (head) head.textContent = 'Song select';
  const list = document.getElementById('song-list');
  const titles = ['Sugar Bloom','Paper Hearts','Bloody Paradise','Lemonade Summer',
    'Starlight Parade','Petal Weather','Afterglow','Dear Diary','Neon Bloom'];
  const base = list.querySelector('.song-card');
  if (base) {
    while (list.children.length < titles.length) list.appendChild(base.cloneNode(true));
    [...list.children].forEach((card, i) => {
      card.classList.remove('selected');
      for (let d = 0; d <= 4; d++) card.classList.toggle('dist-' + d, Math.min(Math.abs(i - 4), 4) === d);
      card.style.zIndex = String(30 - Math.abs(i - 4));
      const t = card.querySelector('.sleeve-title, .song-title');
      if (t) t.textContent = titles[i];
      const charm = card.querySelector('.charm-chain'); if (charm) charm.remove();
      if (i === 4) {
        card.classList.add('selected');
        card.insertAdjacentHTML('beforeend', '<span class="charm-chain" aria-hidden="true">' +
          '<i class="charm-link"></i><i class="charm-heart">\\u2661</i>' +
          '<i class="charm-note">\\u266a</i><i class="charm-bunny">\\ud83d\\udc30</i></span>');
      }
    });
  }
  const dots = document.getElementById('shelf-dots');
  if (dots) dots.innerHTML = Array.from({length: 7}, (_, i) =>
    '<i class="' + (i === 3 ? 'on' : '') + '"></i>').join('');
  const sel = list.querySelector('.song-card.selected');
  if (sel) list.scrollLeft = sel.offsetLeft - (list.clientWidth - sel.offsetWidth) / 2;
  window.scrollTo(0, 0);
  return list.children.length;
})()`;

const MEASURE = `(() => {
  const R = el => { if (!el) return null; const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
             cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const vis = el => { const r = R(el); return r && r.w > 0 && r.h > 0 &&
    getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'; };
  const group = sel => [...document.querySelectorAll(sel)].filter(vis).map(R);
  const sel = document.querySelector('.song-card.selected');
  return {
    vw: innerWidth, vh: innerHeight,
    scene: R(document.querySelector('.stage-browser')),
    dots: R(document.getElementById('shelf-dots')),
    hint: R(document.querySelector('.shelf-scroll-hint')),
    hero: group('.hero-actions .btn'),
    filters: group('.filters input, .filters select'),
    nav: group('.topnav .nav-btn:not([hidden])'),
    daily: R(document.getElementById('daily-spotlight')),
    play: R(document.querySelector('.play-btn')),
    diffs: group('.difficulty-row'),
    mods: group('.mod-pill'),
    rate: (() => { const el = document.getElementById('mod-rate');
      if (!el) return null;
      el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true }));
      return { rect: R(el), value: el.value,
        text: el.options[el.selectedIndex] && el.options[el.selectedIndex].text,
        options: [...el.options].map(o => o.value),
        setting: window.BF.state.settings.rate }; })(),
    detail: R(document.querySelector('.detail-card')),
    modsCard: R(document.querySelector('.mods-card')),
    selected: R(sel),
    title: sel ? R(sel.querySelector('.sleeve-title, .song-title')) : null,
    fav: sel ? R(sel.querySelector('.fav-btn')) : null,
    cards: group('.song-card'),
    titles: [...document.querySelectorAll('.song-card')].map((c, i) => {
      const t = c.querySelector('.sleeve-title, .song-title');
      return { i, sel: c.classList.contains('selected'),
        dist: Math.min(...[1,2,3,4].map(d => c.classList.contains('dist-' + d) ? d : 9)),
        card: R(c), title: R(t), ow: c.offsetWidth,
        font: t ? parseFloat(getComputedStyle(t).fontSize) : 0 };
    }),
  };
})()`;

function check(m, label, fails) {
  const near = (a, b, tol, msg) => {
    if (Math.abs(a - b) > tol) fails.push(`${label}: ${msg} (${a.toFixed(1)} vs ${b.toFixed(1)}, tol ${tol})`);
  };
  const row = (rects, name) => {
    if (rects.length < 2) return;
    rects.forEach(r => near(r.h, rects[0].h, 1, `${name} heights differ`));
    const sameRow = rects.filter(r => Math.abs(r.y - rects[0].y) <= 1);
    const gaps = sameRow.slice(1).map((r, i) => r.x - sameRow[i].right);
    gaps.forEach(g => near(g, gaps[0], 1, `${name} gaps differ`));
  };
  if (!m.scene || !m.selected) { fails.push(`${label}: scene/selected missing`); return; }
  // dots centred in the scene, hint clear of them
  near(m.dots.cx, m.scene.cx, 2, 'dots not centred in scene');
  near(m.scene.cx, m.vw / 2, 30, 'scene not centred in viewport');
  if (m.hint && m.hint.x < m.dots.right + 8) fails.push(`${label}: scroll hint overlaps dots`);
  // aligned control rows
  row(m.hero, 'hero buttons');
  row(m.filters, 'search/filters');
  row(m.nav, 'nav buttons');
  if (m.hero.length && m.filters.length) {
    near(m.hero[0].h, m.filters[0].h, 1, 'hero vs filters height');
    // NO control overlaps another (search vs Bar-notes toggle bug)
    const all = [...m.hero, ...m.filters, ...(m.daily ? [m.daily] : [])];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1)
        fails.push(`${label}: controls overlap (${a.x.toFixed(0)},${a.y.toFixed(0)} ${a.w.toFixed(0)}x${a.h.toFixed(0)} vs ${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
    }
    all.forEach(r => { if (r.x < m.scene.x - 1 || r.right > m.scene.right + 1)
      fails.push(`${label}: control outside scene x=${r.x.toFixed(0)} right=${r.right.toFixed(0)} sceneRight=${m.scene.right.toFixed(0)}`); });
  }
  if (m.daily) near(m.daily.h, 40, 1, 'daily pill height');
  // bottom bar: play/difficulty/mod pills one height, cards aligned
  const bottom = [m.play, ...m.diffs].filter(Boolean);
  bottom.forEach(r => near(r.h, 40, 1, 'bottom-bar control height'));
  m.mods.forEach(r => near(r.h, 40, 1, 'mod pill height'));
  // rate mod max 2.00x: full step list, exact label, unclipped
  if (!m.rate || m.rate.value !== '2' || m.rate.text !== '2.00x' ||
      m.rate.setting !== 2 ||
      m.rate.options.join(',') !== '0.8,0.9,1,1.1,1.25,1.3,1.4,1.5,1.6,1.7,1.8,1.9,2')
    fails.push(`${label}: rate mod wrong ` + JSON.stringify(m.rate));
  if (m.rate && (m.rate.rect.x < 0 || m.rate.rect.right > m.vw || m.rate.rect.w < 52))
    fails.push(`${label}: rate select clipped ` + JSON.stringify(m.rate.rect));

  if (m.detail && m.modsCard) {
    near(m.detail.y, m.modsCard.y, 1, 'detail vs mods card top');
    near(m.detail.h, m.modsCard.h, 1, 'detail vs mods card height');
  }
  // selected toploader fully visible: below header controls, inside scene
  const controlsBottom = Math.max(
    ...[...m.hero, ...m.filters].map(r => r.bottom), m.scene.y);
  if (m.selected.y < controlsBottom + 4)
    fails.push(`${label}: selected top ${m.selected.y.toFixed(1)} clipped/overlapped by controls (bottom ${controlsBottom.toFixed(1)})`);
  if (m.selected.y < m.scene.y + 4)
    fails.push(`${label}: selected top above scene`);
  if (m.selected.bottom > m.scene.bottom - 100)
    fails.push(`${label}: selected bottom overlaps bottom bar zone`);
  // cards stand on the plank (plank top = scene bottom - 180)
  const plankTop = m.scene.bottom - 180;
  near(m.selected.bottom, plankTop + 2, 6, 'selected card not on plank');
  // card titles fully visible (selected + neighbours), windowed too:
  // inside own card, inside scene, below header controls, full height
  const controlsB = Math.max(...[...m.hero, ...m.filters].map(r => r.bottom), m.scene.y);
  (m.titles || []).filter(t => t.sel || t.dist <= 2).forEach(t => {
    if (!t.title || !t.card) { fails.push(`${label}: card ${t.i} title missing`); return; }
    if (t.title.y < t.card.y + 2) fails.push(`${label}: card ${t.i} title top clipped by card (${t.title.y.toFixed(1)} vs card ${t.card.y.toFixed(1)})`);
    if (t.title.bottom > t.card.bottom - 2) fails.push(`${label}: card ${t.i} title bottom outside card`);
    if (t.title.y < m.scene.y + 2) fails.push(`${label}: card ${t.i} title above scene`);
    if (t.title.y < controlsB + 2) fails.push(`${label}: card ${t.i} title under header controls (${t.title.y.toFixed(1)} vs ${controlsB.toFixed(1)})`);
    const tScale = t.ow ? Math.min(1, t.card.w / t.ow) : 1;
    if (t.title.h < t.font * tScale * 1.1) fails.push(`${label}: card ${t.i} title height clipped (${t.title.h.toFixed(1)} < font ${t.font} x scale ${tScale.toFixed(2)})`);
  });
  // title vs favourite heart: no overlap
  if (m.title && m.fav) {
    const overlap = m.title.x < m.fav.right && m.fav.x < m.title.right &&
                    m.title.y < m.fav.bottom && m.fav.y < m.title.bottom;
    if (overlap) fails.push(`${label}: sleeve title overlaps favourite heart title=${JSON.stringify(m.title)} fav=${JSON.stringify(m.fav)}`);
  }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 900, show: false,
    webPreferences: { sandbox: false } });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('renderer console:', message);
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise(r => setTimeout(r, 3000));
  // Real admin render (sleeve cards), not public cards recoloured.
  await win.webContents.executeJavaScript(`(() => {
    window.BF.config.ADMIN_BUILD = true;
    window.BF.state.settings.adminTestChannel = true;
    const m = document.getElementById('modal'); if (m) m.hidden = true;
    window.BF.renderSongList();
  })()`);
  await new Promise(r => setTimeout(r, 400));
  await win.webContents.executeJavaScript(SEED);
  const fails = [];
  for (const [w, h] of SIZES) {
    win.setContentSize(w, h);
    for (let i = 0; i < 40; i++) {
      const iw = await win.webContents.executeJavaScript('innerWidth');
      if (Math.abs(iw - w) <= 2) break;
      await new Promise(r => setTimeout(r, 100));
    }
    await new Promise(r => setTimeout(r, 200));
    await win.webContents.executeJavaScript(SEED);
    await new Promise(r => setTimeout(r, 150));
    await win.webContents.executeJavaScript(`(() => { const l = document.getElementById('song-list');
      const s = l.querySelector('.song-card.selected');
      if (s) l.scrollLeft = s.offsetLeft - (l.clientWidth - s.offsetWidth) / 2;
      window.scrollTo(0, 0); })()`);
    await new Promise(r => setTimeout(r, 250));
    const m = await win.webContents.executeJavaScript(MEASURE);
    check(m, `${w}x${h} light`, fails);
    console.log(`${w}x${h}: dots cx=${m.dots?.cx.toFixed(0)} scene cx=${m.scene?.cx.toFixed(0)} ` +
      `selTop=${m.selected?.y.toFixed(0)} heroY=${m.hero[0]?.y.toFixed(0)} filtY=${m.filters[0]?.y.toFixed(0)}`);
    if (w === 1440) {
      fs.writeFileSync(path.join(SHOT_DIR, 'ui-light.png'),
        (await win.webContents.capturePage()).toPNG());
      fs.writeFileSync(path.join(SHOT_DIR, 'rate-2x-mods.png'),
        (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(SEED + `;document.body.dataset.uiDark='1';document.body.classList.add('admin-dark')`);
      await new Promise(r => setTimeout(r, 250));
      const md = await win.webContents.executeJavaScript(MEASURE);
      check(md, '1440x900 dark', fails);
      fs.writeFileSync(path.join(SHOT_DIR, 'ui-dark.png'),
        (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`document.body.dataset.uiDark='';document.body.classList.remove('admin-dark')`);
    }
  }
  // ---- v5: pause menu, album-open bg, wheel-anywhere, gameplay ----
  win.setContentSize(1440, 900);
  await new Promise(r => setTimeout(r, 650));
  await win.webContents.capturePage(); // warm up resized surface
  await win.webContents.executeJavaScript(SEED);
  await win.webContents.executeJavaScript(
    `document.body.dataset.uiDark='';document.body.classList.remove('admin-dark');document.body.style.zoom=1;window.BF.state.settings.binderDarkMode=false;`);
  const v5 = await win.webContents.executeJavaScript(`(async () => {
    if (window.BF.config) window.BF.config.ADMIN_BUILD = true;
    const out = {};
    const stage = document.getElementById('screen-stage');
    out.stageActive = stage.classList.contains('active');
    out.debugWheel = { modal: !!document.querySelector('#modal:not([hidden]), #drop-overlay:not([hidden])'),
      visible: window.BF.state.visibleSets.length,
      sel: window.BF.state.selectedSetKey,
      admin: document.body.classList.contains('admin-redesign'),
      portrait: document.body.classList.contains('portrait-layout') };
    // Start from the first set so two +1 notches have room.
    window.BF.state.selectedId =
      window.BF.state.visibleSets[0].maps[0].id;
    window.BF.renderSongList();
    const before = window.BF.state.selectedSetKey;
    out.trace = [];
    const traceTimer = setInterval(() => {
      const m = window.BF.shelfMotion();
      out.trace.push(window.BF.state.visibleSets.findIndex(
        x => x.key === window.BF.state.selectedSetKey) + '/' +
        m.pos.toFixed(2) + '/' + m.target + '/' +
        Math.round(document.getElementById('song-list').scrollLeft));
    }, 20);
    // wheel over header (not shelf) changes song
    document.querySelector('.stage-browser-head').dispatchEvent(
      new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 120));
    out.wheelHeaderChanged = window.BF.state.selectedSetKey !== before;
    out.wheelSteps = Math.abs(window.BF.state.visibleSets.findIndex(
      x => x.key === window.BF.state.selectedSetKey) -
      window.BF.state.visibleSets.findIndex(x => x.key === before));
    // second notch: exactly one more
    const idx1 = window.BF.state.visibleSets.findIndex(
      x => x.key === window.BF.state.selectedSetKey);
    document.body.dispatchEvent(new WheelEvent('wheel',
      { deltaY: 120, bubbles: true, cancelable: true }));
    out.wheelSyncIdx = window.BF.state.visibleSets.findIndex(
      x => x.key === window.BF.state.selectedSetKey);
    out.wheelSyncMotion = window.BF.shelfMotion().pos;
    await new Promise(r => setTimeout(r, 120));
    out.wheelSteps2 = Math.abs(window.BF.state.visibleSets.findIndex(
      x => x.key === window.BF.state.selectedSetKey) - idx1);
    clearInterval(traceTimer);
    out.wheelDebug = { idx1, sel: window.BF.state.selectedSetKey,
      modal: !!document.querySelector(
        '#modal:not([hidden]), #drop-overlay:not([hidden])'),
      admin: document.body.classList.contains('admin-redesign'),
      key: window.BF.state.selectedSetKey,
      stage: stage.classList.contains('active'),
      sets: window.BF.state.visibleSets.length };
    // difficulty selected state is unmistakable
    const act = document.querySelector('.difficulty-row.active');
    const inact = document.querySelector('.difficulty-row:not(.active)');
    out.diffActiveBg = act ? getComputedStyle(act).backgroundImage : '';
    out.diffCheck = act ? getComputedStyle(
      act.querySelector('.diff-name'), '::before').content : '';
    out.diffOpacity = inact ? getComputedStyle(inact).opacity : '';
    out.coverStats = window.BF.coverStats ? window.BF.coverStats() : null;
    // rapid scroll: 10 notches fast — preview must debounce, not
    // load audio for every intermediate song
    const p0 = window.BF.previewStats().scheduled;
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) document.body.dispatchEvent(
      new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    out.rapidScrollMs = performance.now() - t0;
    out.rapidPreviewScheduled = window.BF.previewStats().scheduled - p0;
    await new Promise(r => setTimeout(r, 450));
    const mid = window.BF.state.selectedSetKey;
    // Alt+wheel = volume, must not change song
    document.body.dispatchEvent(new WheelEvent('wheel',
      { deltaY: 120, altKey: true, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    out.altWheelKept = window.BF.state.selectedSetKey === mid;
    // wheel inside search input = native, no song change
    const search = document.getElementById('search');
    search.dispatchEvent(new WheelEvent('wheel',
      { deltaY: 120, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    out.searchWheelKept = window.BF.state.selectedSetKey === mid;
    // album-open background is binder, not old dark
    const map = window.BF.state.maps.find(m => m.tutorial) || window.BF.state.maps[0];
    window.BF.startGame(map, {});
    await new Promise(r => setTimeout(r, 250));
    const ao = document.getElementById('album-open');
    out.albumBg = getComputedStyle(ao).backgroundImage;
    out.albumVisible = !ao.hidden;
    await new Promise(r => setTimeout(r, 2600));
    out.layout = window.BF.game.layout();
    window.BF.game.drawOnce(3000);
    return out;
  })()`);
  console.log('v5:', JSON.stringify(v5));
  if (!v5.wheelHeaderChanged) fails.push('v5: wheel over header did not change song');
  if (v5.wheelSteps !== 1) fails.push('v5: one notch moved ' + v5.wheelSteps + ' songs (must be 1)');
  if (v5.wheelSteps2 !== 1) fails.push('v5: second notch moved ' + v5.wheelSteps2 + ' songs (must be 1)');
  if (!/229, 72, 140|255, 92, 158/.test(v5.diffActiveBg || ''))
    fails.push('v5: selected difficulty not solid pink: ' + v5.diffActiveBg);
  if (/✓/.test(v5.diffCheck || '')) fails.push('v5: selected difficulty must have no check mark, highlight only: ' + v5.diffCheck);
  console.log('rapid scroll 10 notches: ' + (v5.rapidScrollMs||0).toFixed(1) + 'ms, preview scheduled x' + v5.rapidPreviewScheduled);
  if (v5.rapidScrollMs > 500) fails.push('v5: rapid scroll slow ' + v5.rapidScrollMs + 'ms');
  if (!v5.altWheelKept) fails.push('v5: Alt+wheel changed song (must stay volume)');
  if (!v5.searchWheelKept) fails.push('v5: wheel in search changed song');
  if (!v5.albumVisible) fails.push('v5: album-open not visible during flip');
  if (/9, 6, 20|20, 12, 42/.test(v5.albumBg || ''))
    fails.push('v5: album-open still old dark background: ' + v5.albumBg);
  if (!v5.layout || v5.layout.laneW < 130)
    fails.push('v5: admin playfield not larger, laneW=' + (v5.layout && v5.layout.laneW));
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-loading-flip.png'),
    (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`(() => {
    const ao = document.getElementById('album-open');
    ao.hidden = true; ao.classList.remove('play');
    window.BF.game.drawOnce(3000);
  })()`);
  await new Promise(r => setTimeout(r, 400));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 300));
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-gameplay.png'),
    (await win.webContents.capturePage()).toPNG());
  // pause menu light + dark screenshots + geometry
  for (const dark of [false, true]) {
    await win.webContents.executeJavaScript(`(() => {
      document.body.dataset.uiDark = '${dark ? 1 : ''}';
      window.BF.state.settings.binderDarkMode = ${dark};
      document.body.classList.toggle('admin-dark', ${dark});
      document.body.style.zoom = 1; document.querySelector('#pause-overlay .overlay-card').style.animation = 'none'; document.getElementById('pause-overlay').hidden = false;
    })()`);
    await new Promise(r => setTimeout(r, 600));
    const pm = await win.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('#pause-overlay .overlay-card');
      const r = card.getBoundingClientRect();
      const btns = [...card.querySelectorAll('.btn.big')].map(b => {
        const br = b.getBoundingClientRect();
        return { y: br.y, h: br.height, w: br.width, radius: getComputedStyle(b).borderRadius };
      });
      return { zoom: parseFloat(document.body.style.zoom) || 1, cx: r.x + r.width / 2, cy: r.y + r.height / 2,
        bg: getComputedStyle(card).backgroundImage,
        backdrop: getComputedStyle(document.getElementById('pause-overlay')).backdropFilter,
        btns };
    })()`);
    const label = dark ? 'pause dark' : 'pause light';
    if (Math.abs(pm.cx - 720 * pm.zoom) > 6) fails.push(label + ': card not centred x=' + pm.cx);
    pm.btns.forEach(b => {
      if (Math.abs(b.h / pm.zoom - 48) > 1) fails.push(label + ': button height ' + b.h + ' zoom ' + pm.zoom);
      if (parseFloat(b.radius) < 20) fails.push(label + ': button not pill radius ' + b.radius);
    });
    if (pm.backdrop && pm.backdrop !== 'none')
      fails.push(label + ': backdrop-filter still on (perf): ' + pm.backdrop);
    await win.webContents.capturePage();
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(path.join(SHOT_DIR, dark ? 'ui-pause-dark.png' : 'ui-pause-light.png'),
      (await win.webContents.capturePage()).toPNG());
  }
  // note-size cap raised: slider max, saved old-max preserved, screenshots
  const ns = await win.webContents.executeJavaScript(`(() => {
    const el = document.getElementById('set-note-size');
    return { max: el && el.max, val: window.BF.state.settings.noteSize };
  })()`);
  if (!ns || ns.max !== '2.6') fails.push('note-size slider max not 2.6: ' + JSON.stringify(ns));
  for (const [shape, size, file] of [['bar',1.45,'ui-notes-bar-145.png'],['bar',2.6,'ui-notes-bar-260.png'],['diamond',2.6,'ui-notes-diamond-260.png']]) {
    await win.webContents.executeJavaScript(`(() => {
      document.getElementById('pause-overlay').hidden = true;
      const st = window.BF.state.settings;
      st.noteSize = ${size}; st.binderNoteShape = '${shape}'; st.binderDarkMode = false; document.body.classList.remove('admin-dark');
      if (st.activeSkin) { st.activeSkin.noteShape = '${shape}'; st.activeSkin.receptorStyle = '${shape}'; }
      window.BF.game.restart();
    })()`);
    await new Promise(r => setTimeout(r, 900));
    await win.webContents.executeJavaScript(`(() => { const ao=document.getElementById('album-open'); ao.hidden=true; ao.classList.remove('play'); window.BF.game.pause(); const po=document.getElementById('pause-overlay'); po.hidden=true; po.style.display='none'; window.BF.game.drawOnce(9000); })()`);
    await new Promise(r => setTimeout(r, 60));
    await win.webContents.capturePage();
    await new Promise(r => setTimeout(r, 200));
    fs.writeFileSync(path.join(SHOT_DIR, file), (await win.webContents.capturePage()).toPNG());
  }
  await win.webContents.executeJavaScript(
    `document.getElementById('pause-overlay').hidden = true; window.BF.game.quit();`);
  // binder toggles in Settings, not shelf header
  const tog = await win.webContents.executeJavaScript(`(async () => {
    const out = { shelfNote: !!document.getElementById('binder-note-toggle'),
      shelfDark: !!document.getElementById('binder-dark-toggle') };
    document.body.classList.add('admin-redesign'); window.BF.game.quit(); document.getElementById('screen-game').style.display='none'; window.BF.showScreen('settings'); window.BF.renderSettings();
    await new Promise(r => setTimeout(r, 300));
    document.querySelector('[data-tab="graphics"]')?.click();
    await new Promise(r => setTimeout(r, 300));
    const shape = document.getElementById('set-binder-note-shape');
    const dark = document.getElementById('set-binder-dark');
    out.shapeRowHidden = document.getElementById('row-binder-note-shape')?.hidden;
    out.darkRowHidden = document.getElementById('row-binder-dark')?.hidden;
    if (shape) { shape.value = 'diamond'; shape.dispatchEvent(new Event('change', {bubbles:true})); }
    await new Promise(r => setTimeout(r, 100));
    out.shapeSaved = window.BF.state.settings.binderNoteShape;
    if (dark) { dark.checked = true; dark.dispatchEvent(new Event('change', {bubbles:true})); }
    await new Promise(r => setTimeout(r, 100));
    out.darkSaved = window.BF.state.settings.binderDarkMode;
    out.darkClass = document.body.classList.contains('admin-dark');
    if (shape) shape.scrollIntoView({block:'center'});
    return out;
  })()`);
  console.log('settings toggles:', JSON.stringify(tog));
  if (tog.shelfNote || tog.shelfDark) fails.push('binder toggles still in shelf header');
  if (tog.shapeRowHidden || tog.darkRowHidden) fails.push('binder settings rows hidden in admin');
  if (tog.shapeSaved !== 'diamond') fails.push('note shape not persisted from Settings: ' + tog.shapeSaved);
  if (!tog.darkSaved || !tog.darkClass) fails.push('dark binder not persisted/applied from Settings');
  await new Promise(r => setTimeout(r, 400));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 300));
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-settings-binder.png'),
    (await win.webContents.capturePage()).toPNG());

  // ---- SV sections + swing/triplet snap (admin editor) ----
  win.setContentSize(1440, 900);
  await new Promise(r => setTimeout(r, 650));
  await win.webContents.capturePage(); // warm up resized surface
  const svSetup = await win.webContents.executeJavaScript(`(async () => {
    window.BF.config.ADMIN_BUILD = true;
    const st = window.BF.state.settings;
    st.adminTestChannel = true; st.binderDarkMode = false;
    st.editorSnapMode = 'straight'; st.editorSwing = 0.66;
    document.body.classList.add('admin-redesign');
    document.body.classList.remove('admin-dark');
    document.body.dataset.uiDark = '';
    const base = window.BF.state.maps.find(m => m.tutorial) || window.BF.state.maps[0];
    const notes = [];
    for (let t = 500; t < 16000; t += 250) notes.push({ time: t, lane: (t / 250) % 4 });
    const map = Object.assign({}, base, { id: 'sv-ui-test', title: 'SV Test',
      artist: 'Test', difficultyName: 'Comeback', keys: 4, bpm: 120, offsetMs: 0,
      timingPoints: [{ timeMs: 0, bpm: 120 }],
      svPoints: [{ timeMs: 4000, multiplier: 2 }, { timeMs: 8000, multiplier: 0.5 }],
      notes, durationMs: 18000, sections: [{ time: 4000, label: 'Chorus' }], lyrics: [] });
    window.__svMap = map;
    await window.BF.editor.open(map);
    window.BF.editor._test.seek(4000);
    return { sv: window.BF.editor._test.svPoints(),
      admin: window.BF.editor._test.adminEditorFeatures() };
  })()`);
  console.log('sv setup:', JSON.stringify(svSetup));
  if (!svSetup.admin) fails.push('sv: admin editor features gate off in admin mode');
  if (!svSetup.sv || svSetup.sv.length !== 2) fails.push('sv: seeded SV points missing ' + JSON.stringify(svSetup.sv));
  for (const [w, h] of SIZES) {
    for (const dark of [false, true]) {
      win.setContentSize(w, h);
      await new Promise(r => setTimeout(r, 220));
      const m = await win.webContents.executeJavaScript(`(() => {
        document.body.dataset.uiDark = '${dark ? 1 : ''}';
        window.BF.state.settings.binderDarkMode = ${dark};
        document.body.classList.toggle('admin-dark', ${dark});
        window.BF.editor._test.applySnapUi();
        window.BF.editor.draw();
        const R = el => { if (!el) return null; const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
            hidden: el.hidden, display: getComputedStyle(el).display }; };
        const toolbar = [...document.querySelectorAll(
          '.editor-toolbar .btn, .editor-toolbar select, .editor-toolbar input')]
          .filter(el => { const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'; })
          .map(R);
        return { vw: innerWidth, vh: innerHeight, toolbar,
          snapMode: R(document.getElementById('ed-snap-mode-wrap')),
          svPanel: R(document.getElementById('ed-sv-panel')),
          svList: R(document.getElementById('ed-sv-list')),
          addSv: R(document.getElementById('ed-add-sv')),
          canvas: R(document.getElementById('editor-canvas')) };
      })()`);
      const label = `sv-editor ${w}x${h} ${dark ? 'dark' : 'light'}`;
      if (!m.snapMode || m.snapMode.hidden || m.snapMode.display === 'none' || m.snapMode.w === 0)
        fails.push(label + ': snap mode controls not visible');
      if (!m.svPanel || m.svPanel.hidden || m.svPanel.display === 'none' || m.svPanel.w === 0)
        fails.push(label + ': SV panel not visible');
      if (m.svPanel && (m.svPanel.x < 0 || m.svPanel.right > m.vw + 1))
        fails.push(label + ': SV panel outside viewport x=' + m.svPanel.x + ' right=' + m.svPanel.right + ' vw=' + m.vw);
      for (let i = 0; i < m.toolbar.length; i++) for (let j = i + 1; j < m.toolbar.length; j++) {
        const a = m.toolbar[i], b = m.toolbar[j];
        if (a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1)
          fails.push(label + ': toolbar controls overlap');
      }
      m.toolbar.forEach(r => { if (r.x < -1 || r.right > m.vw + 1)
        fails.push(label + ': toolbar control outside viewport right=' + r.right + ' vw=' + m.vw); });
    }
  }
  // interactions: add SV, edit multiplier, swing snap, quantize
  win.setContentSize(1440, 900);
  await new Promise(r => setTimeout(r, 250));
  const svAct = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    document.body.dataset.uiDark = '';
    window.BF.state.settings.binderDarkMode = false;
    document.body.classList.remove('admin-dark');
    const ed = window.BF.editor._test;
    ed.seek(12000);
    document.getElementById('ed-sv-mult').value = '1.5';
    document.getElementById('ed-add-sv').click();
    await new Promise(r => setTimeout(r, 120));
    out.afterAdd = ed.svPoints();
    const rows = document.querySelectorAll('#ed-sv-list li');
    out.svRows = rows.length;
    const multInput = rows[rows.length - 1].querySelectorAll('input')[1];
    multInput.value = '0.75';
    multInput.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    out.afterEdit = ed.svPoints();
    // swing snap: 120 BPM, divisor 1/2, swing 66% -> offbeat at 330
    const mode = document.getElementById('ed-snap-mode');
    mode.value = 'swing'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('ed-snap').value = '2';
    out.swingSnap = ed.snap(260);
    out.swingWrapHidden = document.getElementById('ed-swing-wrap').hidden;
    out.modeSaved = window.BF.state.settings.editorSnapMode;
    // quantize a selected note onto the swung position
    ed.setSelectionNotes([{ time: 260, lane: 0 }]);
    // place a real note at 260 first via state, then quantize it
    ed.state().addNote({ time: 260, lane: 3 });
    ed.setSelectionNotes([{ time: 260, lane: 3 }]);
    window.BF.editor._test.quantizeSelection();
    out.quantized = ed.state().notes.filter(n => n.lane === 3).map(n => n.time);
    // triplet mode forces 1/3 divisor
    mode.value = 'triplet'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    out.tripletDivisor = document.getElementById('ed-snap').value;
    out.tripletSnap = ed.snap(260);
    mode.value = 'swing'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('ed-snap').value = '2';
    ed.seek(4000);
    window.BF.editor.draw();
    return out;
  })()`);
  console.log('sv interactions:', JSON.stringify(svAct));
  if (!svAct.afterAdd.some(p => p.timeMs === 12000 && p.multiplier === 1.5))
    fails.push('sv: add SV point at playhead failed ' + JSON.stringify(svAct.afterAdd));
  if (!svAct.afterEdit.some(p => p.timeMs === 12000 && p.multiplier === 0.75))
    fails.push('sv: edit multiplier failed ' + JSON.stringify(svAct.afterEdit));
  if (svAct.swingSnap !== 330) fails.push('swing: snap(260)=' + svAct.swingSnap + ' expected 330');
  if (svAct.swingWrapHidden) fails.push('swing: amount slider hidden in swing mode');
  if (svAct.modeSaved !== 'swing') fails.push('swing: mode not persisted ' + svAct.modeSaved);
  if (!svAct.quantized.includes(330)) fails.push('swing: quantize did not land on 330 ' + JSON.stringify(svAct.quantized));
  if (svAct.tripletDivisor !== '3') fails.push('triplet: divisor not forced to 3: ' + svAct.tripletDivisor);
  if (svAct.tripletSnap !== 333) fails.push('triplet: snap(260)=' + svAct.tripletSnap + ' expected 333');
  await new Promise(r => setTimeout(r, 400));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 250));
  fs.writeFileSync(path.join(SHOT_DIR, 'sv-editor.png'),
    (await win.webContents.capturePage()).toPNG());
  // public mode (2.0): SV/swing controls visible to everyone
  const pub = await win.webContents.executeJavaScript(`(() => {
    window.BF.config.ADMIN_BUILD = false;
    window.BF.editor._test.applySnapUi();
    const out = { snapHidden: document.getElementById('ed-snap-mode-wrap').hidden,
      svHidden: document.getElementById('ed-sv-panel').hidden,
      gate: window.BF.editor._test.adminEditorFeatures() };
    window.BF.config.ADMIN_BUILD = true;
    window.BF.editor._test.applySnapUi();
    return out;
  })()`);
  console.log('sv public gate:', JSON.stringify(pub));
  if (pub.snapHidden || pub.svHidden || !pub.gate)
    fails.push('sv: controls hidden in public mode ' + JSON.stringify(pub));
  // gameplay with SV change screenshot
  const svGame = await win.webContents.executeJavaScript(`(async () => {
    try {
      const st = window.BF.state.settings;
      st.countdownMs = 0; st.countInBeats = 0; st.noFail = true;
      window.BF.editor.stopPreview();
      const gmap = Object.assign({}, window.__svMap, { audio: null });
      await window.BF.game.start(gmap, { startAtMs: 4000 });
      await new Promise(r => setTimeout(r, 800));
      const ao = document.getElementById('album-open');
      if (ao) { ao.hidden = true; ao.classList.remove('play'); }
      window.BF.game.drawOnce(4300);
      window.__svShot = document.querySelector('#screen-game canvas')
        .toDataURL('image/png');
      return 'ok';
    } catch (e) { return 'error: ' + (e && e.message || e); }
  })()`);
  console.log('sv gameplay:', svGame);
  if (svGame !== 'ok') fails.push('sv gameplay screenshot: ' + svGame);
  await new Promise(r => setTimeout(r, 350));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 250));
  const svShot = await win.webContents.executeJavaScript('window.__svShot || ""');
  if (svShot) fs.writeFileSync(path.join(SHOT_DIR, 'sv-gameplay.png'),
    Buffer.from(svShot.split(',')[1], 'base64'));
  await win.webContents.executeJavaScript(`window.BF.game.quit();`);

  // ---- polish pass: 3 held bugs (flip cover, spotlight, popup) ----
  win.setContentSize(1440, 900);
  await new Promise(r => setTimeout(r, 650));
  await win.webContents.capturePage(); // warm up resized surface
  const polish = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    window.BF.config.ADMIN_BUILD = true;
    const st = window.BF.state;
    st.settings.adminTestChannel = true;
    st.settings.binderDarkMode = false;
    document.body.classList.add('admin-redesign');
    document.body.classList.remove('admin-dark');
    document.body.dataset.uiDark = '';
    // Seed two custom sets (detail popup actions need custom source).
    const mk = (id, title, artist, bg) => ({ id, title, artist,
      creator: 'Cliftan', difficultyName: 'Comeback', keys: 4, bpm: 120,
      offsetMs: 0, durationMs: 60000, source: 'custom', genre: 'K-Pop',
      notes: [{ time: 500, lane: 0 }, { time: 1000, lane: 1 }],
      audio: { storedName: id + '.mp3' }, background: bg });
    const pink = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    st.customMaps = [
      mk('polish-a', 'Polish Alpha', 'Alpha', { storedName: 'alpha.jpg' }),
      mk('polish-b', 'Polish Beta', 'Beta', { storedName: 'beta.jpg' }),
      mk('polish-c', 'Polish Cold', 'Cold', { storedName: 'cold.jpg' }),
      mk('polish-d', 'Polish Bare', 'Bare', null),
    ];
    st.favourites = [];
    window.BF.showScreen('stage');
    st.selectedId = 'polish-a';
    window.BF.renderSongList();
    await new Promise(r => setTimeout(r, 200));

    // Bug 2: library pick = Alpha; favouriting Beta + bias must not move it.
    window.BF.setLibrarySpotlightForTest({ date: '2027-01-01', beatmap: {
      id: 42, title: 'Polish Alpha', artist: 'Alpha', mapper_name: 'Cliftan' } });
    out.spotBefore = document.getElementById('daily-title').textContent;
    const betaSet = st.visibleSets.find(x => x.rep.id === 'polish-b');
    window.BF.toggleFavouriteSet(betaSet);
    window.BF.setBiasArtist('Beta');
    await new Promise(r => setTimeout(r, 150));
    out.spotAfterFavBias = document.getElementById('daily-title').textContent;
    window.BF.toggleFavouriteSet(betaSet); // unfavourite again
    await new Promise(r => setTimeout(r, 100));
    out.spotAfterUnfav = document.getElementById('daily-title').textContent;

    // Bug 1a: thumb-only cached art -> flip shows cover synchronously.
    window.BF.seedCoverThumbForTest('alpha.jpg', pink);
    const alpha = st.maps.find(m => m.id === 'polish-a') ||
      st.customMaps.find(m => m.id === 'polish-a');
    window.BF.albumOpenTransition(alpha);
    out.flipThumbHasBg = window.BF.albumOpenState().coverHasBg;
    await new Promise(r => setTimeout(r, 1000));
    // Bug 1b: cold cover, slow storage -> swaps in during flip.
    const origRead = window.BF.storage.readFileBytes;
    const pngBytes = Uint8Array.from(atob(pink.split(',')[1]), c => c.charCodeAt(0));
    window.BF.storage.readFileBytes = async () => {
      await new Promise(r => setTimeout(r, 250)); return pngBytes; };
    const cold = st.customMaps.find(m => m.id === 'polish-c');
    window.BF.albumOpenTransition(cold);
    out.flipColdImmediate = window.BF.albumOpenState().coverHasBg;
    await new Promise(r => setTimeout(r, 600));
    out.flipColdAfterLoad = window.BF.albumOpenState().coverHasBg;
    window.BF.storage.readFileBytes = origRead;
    await new Promise(r => setTimeout(r, 500));
    // Bug 1c: genuinely no cover -> letter fallback, no has-bg.
    const bare = st.customMaps.find(m => m.id === 'polish-d');
    window.BF.albumOpenTransition(bare);
    const bareState = window.BF.albumOpenState();
    out.flipBareHasBg = bareState.coverHasBg;
    out.flipBareLetter = document.querySelector(
      '.album-open-cover span').textContent;
    await new Promise(r => setTimeout(r, 1000));

    // Bug 3 setup: quit-to-select state, custom set selected.
    window.BF.game.quit();
    document.querySelectorAll('.overlay').forEach(el => {
      el.hidden = true; el.style.display = 'none'; });
    const ao2 = document.getElementById('album-open');
    if (ao2) { ao2.hidden = true; ao2.style.display = 'none'; }
    window.BF.showScreen('stage');
    st.selectedId = 'polish-a';
    window.BF.renderSongList();
    await new Promise(r => setTimeout(r, 250));
    const card = document.getElementById('detail-card');
    const actions = card.querySelector('.detail-actions');
    const favRow = card.querySelector('.detail-fav-row');
    const R = el => { const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height,
        cx: r.x + r.width / 2, cy: r.y + r.height / 2,
        bottom: r.bottom, top: r.top }; };
    out.popupGeom = { card: R(card), actions: R(actions), fav: R(favRow),
      actionsBtns: actions.querySelectorAll('button').length };
    return out;
  })()`);
  console.log('polish bugs:', JSON.stringify(polish));
  if (polish.spotBefore !== 'Polish Alpha')
    fails.push('spotlight: library pick not shown: ' + polish.spotBefore);
  if (polish.spotAfterFavBias !== polish.spotBefore)
    fails.push('spotlight: favourite/bias moved pick ' +
      polish.spotBefore + ' -> ' + polish.spotAfterFavBias);
  if (polish.spotAfterUnfav !== polish.spotBefore)
    fails.push('spotlight: unfavourite moved pick -> ' + polish.spotAfterUnfav);
  if (!polish.flipThumbHasBg)
    fails.push('flip: thumb-only cached cover flipped as letter');
  if (!polish.flipColdAfterLoad)
    fails.push('flip: cold cover never swapped in during flip');
  if (polish.flipBareHasBg || !polish.flipBareLetter)
    fails.push('flip: no-cover song must keep letter fallback ' +
      JSON.stringify(polish));
  // Bug 3: real mouse path card -> gap -> actions -> fav row,
  // after quit (above) and again after blur/focus (alt-tab).
  win.focus();
  const mouseTo = async (x, y) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    await new Promise(r => setTimeout(r, 90));
  };
  const popupState = () => win.webContents.executeJavaScript(`(() => {
    const a = document.querySelector('.detail-actions');
    const f = document.querySelector('.detail-fav-row');
    const cs = el => { const s = getComputedStyle(el);
      return { opacity: Number(s.opacity), pe: s.pointerEvents }; };
    return { actions: cs(a), fav: cs(f),
      hoverCard: document.getElementById('detail-card').matches(':hover'),
      atPoint: (() => { const r = document.getElementById('detail-card').getBoundingClientRect();
        const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return el ? (el.id + '.' + el.className) : null; })() };
  })()`);
  for (const round of ['after-quit', 'after-alt-tab']) {
    if (round === 'after-alt-tab') {
      win.blur();
      await new Promise(r => setTimeout(r, 250));
      win.focus();
      await new Promise(r => setTimeout(r, 250));
      await mouseTo(60, 60); // re-enter from elsewhere, like alt-tab return
    }
    const g = polish.popupGeom;
    await mouseTo(g.card.cx, g.card.cy);
    let ps = await popupState();
    for (let i = 0; i < 12 && ps.actions.opacity < 0.9; i++) {
      await new Promise(r => setTimeout(r, 250));
      await win.webContents.capturePage();
      ps = await popupState();
    }
    if (ps.actions.opacity < 0.9 || ps.actions.pe !== 'auto')
      fails.push('popup ' + round + ': not visible on card hover ' + JSON.stringify(ps));
    // Step up across the 6px gap into the actions row.
    for (let y = g.card.top - 2; y > g.actions.cy; y -= 3) await mouseTo(g.actions.cx, y);
    await mouseTo(g.actions.cx, g.actions.cy);
    await new Promise(r => setTimeout(r, 900));
    await win.webContents.capturePage();
    ps = await popupState();
    if (ps.actions.opacity < 0.9 || ps.actions.pe !== 'auto')
      fails.push('popup ' + round + ': disappeared crossing gap to actions ' + JSON.stringify(ps));
    // Continue up into the favourite row.
    for (let y = g.actions.top - 2; y > g.fav.cy; y -= 3) await mouseTo(g.fav.cx, y);
    await mouseTo(g.fav.cx, g.fav.cy);
    await new Promise(r => setTimeout(r, 900));
    await win.webContents.capturePage();
    ps = await popupState();
    if (ps.fav.opacity < 0.9 || ps.fav.pe !== 'auto')
      fails.push('popup ' + round + ': disappeared reaching fav row ' + JSON.stringify(ps));
    console.log('popup ' + round + ':', JSON.stringify(ps));
    if (round === 'after-quit') {
      await win.webContents.capturePage();
      await new Promise(r => setTimeout(r, 200));
      fs.writeFileSync(path.join(SHOT_DIR, 'polish-popup-hover.png'),
        (await win.webContents.capturePage()).toPNG());
    }
    await mouseTo(60, 300);
    await new Promise(r => setTimeout(r, 600));
  }
  // Polish screenshots: shelf light/dark + gameplay bar/diamond.
  for (const [dark, file] of [[false, 'polish-shelf-light.png'], [true, 'polish-shelf-dark.png']]) {
    await win.webContents.executeJavaScript(`(() => {
      document.body.dataset.uiDark = '${dark ? 1 : ''}';
      window.BF.state.settings.binderDarkMode = ${dark};
      document.body.classList.toggle('admin-dark', ${dark});
      window.BF.showScreen('stage'); window.BF.renderSongList();
    })()`);
    await new Promise(r => setTimeout(r, 500));
    await win.webContents.capturePage();
    await new Promise(r => setTimeout(r, 200));
    fs.writeFileSync(path.join(SHOT_DIR, file),
      (await win.webContents.capturePage()).toPNG());
  }
  await win.webContents.executeJavaScript(`(() => {
    document.body.dataset.uiDark = '';
    window.BF.state.settings.binderDarkMode = false;
    document.body.classList.remove('admin-dark');
  })()`);
  // ---- best stage: Auto bias follows performance, not raw score ----
  const bestStage = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    const st = window.BF.state;
    const notes = (step, n) => Array.from({ length: n },
      (_, i) => ({ time: 500 + i * step, lane: i % 4 }));
    const mk = (id, title, artist, step, n) => ({ id, title, artist,
      creator: 'Cliftan', difficultyName: 'Comeback', keys: 4, bpm: 120,
      offsetMs: 0, durationMs: 70000, source: 'custom', genre: 'K-Pop',
      notes: notes(step, n), audio: { storedName: id + '.mp3' },
      background: null });
    st.customMaps = [
      mk('bs-easy', 'Long Easy', 'EasyArtist', 500, 120),
      mk('bs-hard', 'Hard Stage', 'HardArtist', 100, 600),
    ];
    const score = (mapId, title, artist, raw, acc, grade) => ({
      mapId, title, artist, creator: 'Cliftan', difficultyName: 'Comeback',
      keys: 4, noteCount: 100, score: raw, accuracy: acc, grade,
      maxCombo: 100, counts: { Marvelous: 90, Perfect: 5, Great: 3,
        Good: 1, Bad: 0, Miss: 1 }, errors: [], rate: 1,
      mods: { mirror: false, random: false, noFail: false },
      date: '2026-12-30T00:00:00.000Z' });
    st.scores = {
      'bs-easy': score('bs-easy', 'Long Easy', 'EasyArtist', 2400000, 88, 'B'),
      'bs-hard': score('bs-hard', 'Hard Stage', 'HardArtist', 900000, 96.2, 'S'),
    };
    st.settings.biasArtist = '';
    st.favourites = [];
    window.BF.showScreen('stage');
    st.selectedId = 'bs-hard';
    window.BF.renderSongList();
    await new Promise(r => setTimeout(r, 250));
    out.effectiveBias = window.BF.effectiveBias();
    out.autoTitle = window.BF.autoBestStage().score.title;
    out.pickTitle = document.getElementById('bias-pick-title').textContent;
    out.autoFrom = document.getElementById('bias-auto-from').textContent;
    out.autoFromHidden = document.getElementById('bias-auto-from').hidden;
    // Results card shows the actual best, not the just-finished run.
    window.BF.setLibrarySpotlightForTest({ date: '2027-01-01', beatmap: {
      id: 7, title: 'Hard Stage', artist: 'HardArtist', mapper_name: 'Cliftan' } });
    window.BF.showResults(score('bs-easy', 'Long Easy', 'EasyArtist',
      100000, 80, 'B'), false);
    await new Promise(r => setTimeout(r, 200));
    out.resBest = document.getElementById('res-best-card').textContent;
    out.resDailyBtn = !!document.getElementById('res-next-daily');
    window.BF.showScreen('settings');
    await new Promise(r => setTimeout(r, 200));
    return out;
  })()`);
  console.log('best stage:', JSON.stringify(bestStage));
  if (bestStage.effectiveBias !== 'HardArtist' || bestStage.autoTitle !== 'Hard Stage')
    fails.push('best stage: auto bias not from best performance ' + JSON.stringify(bestStage));
  if (!/Hard Stage/.test(bestStage.autoFrom) || !/96\.20%/.test(bestStage.autoFrom) ||
      bestStage.autoFromHidden)
    fails.push('best stage: settings rail auto-from line wrong: ' + bestStage.autoFrom);
  if (!/Your best stage/.test(bestStage.resBest) ||
      !/Hard Stage/.test(bestStage.resBest) || /today/.test(bestStage.resBest) ||
      !bestStage.resDailyBtn)
    fails.push('best stage: results card wrong: ' + bestStage.resBest);
  // Settings bias rail geometry at every size, light+dark.
  for (const [w, h] of SIZES) {
    for (const dark of [false, true]) {
      win.setContentSize(w, h);
      await new Promise(r => setTimeout(r, 180));
      const rail = await win.webContents.executeJavaScript(`(() => {
        document.body.dataset.uiDark = '${dark ? 1 : ''}';
        window.BF.state.settings.binderDarkMode = ${dark};
        document.body.classList.toggle('admin-dark', ${dark});
        window.BF.showScreen('settings');
        window.BF.updateProfileCard();
        const R = el => { const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height,
            right: r.right, bottom: r.bottom }; };
        const card = document.querySelector('.bias-pick-card');
        const kids = [...card.children].filter(el => !el.hidden)
          .map(el => ({ id: el.id || el.className, r: R(el) }));
        return { vw: innerWidth, vh: innerHeight, card: R(card), kids,
          autoFrom: document.getElementById('bias-auto-from').textContent };
      })()`);
      const tag = 'bias rail ' + w + 'x' + h + (dark ? ' dark' : ' light');
      if (rail.card.x < 0 || rail.card.right > rail.vw + 1)
        fails.push(tag + ': card outside viewport ' + JSON.stringify(rail.card));
      for (const k of rail.kids) {
        if (k.r.x < rail.card.x - 1 || k.r.right > rail.card.right + 1)
          fails.push(tag + ': ' + k.id + ' overflows card ' + JSON.stringify(k.r));
      }
      for (let i = 0; i < rail.kids.length; i++) {
        for (let j = i + 1; j < rail.kids.length; j++) {
          const a = rail.kids[i].r, b = rail.kids[j].r;
          const overlap = a.x < b.right - 2 && b.x < a.right - 2 &&
            a.y < b.bottom - 2 && b.y < a.bottom - 2;
          // Custom row contains input+button as one flex child; direct
          // children of the card must never overlap each other.
          if (overlap) fails.push(tag + ': ' + rail.kids[i].id +
            ' overlaps ' + rail.kids[j].id);
        }
      }
      if (!/Hard Stage/.test(rail.autoFrom))
        fails.push(tag + ': auto-from missing: ' + rail.autoFrom);
    }
  }
  win.setContentSize(1440, 900);
  await win.webContents.executeJavaScript(`(() => {
    document.body.dataset.uiDark = '';
    window.BF.state.settings.binderDarkMode = false;
    document.body.classList.remove('admin-dark');
    window.BF.showScreen('settings'); window.BF.updateProfileCard();
  })()`);
  await new Promise(r => setTimeout(r, 500));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 200));
  fs.writeFileSync(path.join(SHOT_DIR, 'polish-beststage-settings.png'),
    (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`(() => {
    window.BF.showScreen('stage'); window.BF.renderSongList();
  })()`);
  await new Promise(r => setTimeout(r, 500));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 200));
  fs.writeFileSync(path.join(SHOT_DIR, 'polish-beststage-select.png'),
    (await win.webContents.capturePage()).toPNG());

  // ---- portrait shelf (9:16): designed layout, safe areas ----
  const portraitSeed = `(() => {
    const BF = window.BF, st = BF.state;
    BF.config.ADMIN_BUILD = true;
    st.settings.adminTestChannel = true; st.settings.shortsMode = true;
    st.settings.biasArtist = 'tripleS';
    const titles = [['Lit Pop','tripleS'],['Bloody Paradise','ENHYPEN'],
      ['XOXZ','IVE'],['Supersonic','fromis_9'],['MAESTRO','SEVENTEEN'],
      ['Gnarly','KATSEYE'],['Drunk-Dazed','ENHYPEN'],['LEMONADE','aespa'],
      ['LOVE ATTACK','RESCENE'],['Catch Catch','YENA'],['Golden','HUNTR/X'],
      ['REVEAL','THE BOYZ'],['Back Down','P1Harmony'],['Sugar Bloom','STAYC'],
      ['Paper Hearts','NMIXX'],['Starlight Parade','LE SSERAFIM'],
      ['Petal Weather','ILLIT'],['Afterglow','IVE'],['Dear Diary','tripleS'],
      ['Neon Bloom','aespa'],['Velvet Sky','Red Velvet'],['Bubble Gum','NewJeans'],
      ['Magnetic','ILLIT'],['Smart','LE SSERAFIM'],['EASY','LE SSERAFIM'],
      ['Fate','(G)I-DLE'],['Queencard','(G)I-DLE'],['Super Shy','NewJeans'],
      ['ETA','NewJeans'],['I AM','IVE'],['Kitsch','IVE'],['Spicy','aespa'],
      ['Drama','aespa'],['Baddie','IVE'],['Perfect Night','LE SSERAFIM'],
      ['Chill Kill','Red Velvet'],['Baggy Jeans','NCT U'],['Fact Check','NCT 127'],
      ['Get A Guitar','RIIZE'],['Talk Saxy','RIIZE'],['Love 119','RIIZE'],
      ['How You Like That','BLACKPINK']];
    st.customMaps = [];
    titles.forEach(([title, artist], i) => {
      ['Debut','Spotlight','Comeback'].forEach((dn, d) => {
        const notes = [];
        for (let k = 0; k < 240; k++)
          notes.push({ time: 500 + k * 220, lane: (k * 7 + d) % 4 });
        st.customMaps.push({ id: 'pseed-' + i + '-' + d, title, artist,
          creator: 'Cliftan', difficultyName: dn, keys: 4,
          bpm: 118 + (i % 9) * 4, offsetMs: 0, durationMs: 60000,
          source: 'custom', genre: 'K-Pop', notes,
          audio: { storedName: 'pseed' + i + '.mp3' }, background: null });
      });
    });
    st.scores = {}; st.favourites = ['pseed-0-0'];
    const m = document.getElementById('modal'); if (m) m.hidden = true;
    BF.refreshPortraitClass();
    st.selectedId = 'pseed-0-2';
    BF.showScreen('stage'); BF.renderSongList();
    if (BF.setLibrarySpotlightForTest) BF.setLibrarySpotlightForTest(
      { date: '2027-01-01', beatmap: { id: 1, title: 'Lit Pop',
        artist: 'tripleS', mapper_name: 'Cliftan' } });
    return st.visibleSets.length;
  })()`;
  const portraitMeasure = `(() => {
    const R = el => { if (!el) return null; const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right,
        bottom: r.bottom, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
    const vis = el => { const r = R(el); return r && r.w > 0 && r.h > 0 &&
      getComputedStyle(el).display !== 'none' &&
      getComputedStyle(el).visibility !== 'hidden'; };
    const group = sel => [...document.querySelectorAll(sel)].filter(vis).map(R);
    const sel = document.querySelector('.song-card.selected');
    const cards = [...document.querySelectorAll('.song-card')];
    const selIdx = cards.indexOf(sel);
    const title = sel && sel.querySelector('.sleeve-title');
    return {
      vw: innerWidth, vh: innerHeight,
      body: document.body.className,
      scrollW: document.documentElement.scrollWidth,
      browser: R(document.querySelector('.stage-browser')),
      selected: R(sel), selIdx, cardCount: cards.length,
      title: R(title),
      titleFont: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
      fav: sel ? R(sel.querySelector('.fav-btn')) : null,
      prevCard: R(cards[selIdx - 1]), nextCard: R(cards[selIdx + 1]),
      daily: R(document.getElementById('daily-spotlight')),
      search: R(document.getElementById('search')),
      selects: group('.filters select'),
      nav: group('.topnav .nav-btn:not([hidden])'),
      play: R(document.querySelector('.play-btn')),
      diffs: group('.difficulty-row'),
      mods: group('.mod-pill'),
    rate: (() => { const el = document.getElementById('mod-rate');
        if (!el) return null;
        el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true }));
        return { rect: R(el), value: el.value,
          text: el.options[el.selectedIndex] && el.options[el.selectedIndex].text,
          options: [...el.options].map(o => o.value),
          setting: window.BF.state.settings.rate }; })(),
        detail: R(document.querySelector('.detail-card')),
      modsCard: R(document.querySelector('.mods-card')),
      detailColumn: R(document.querySelector('.stage-detail-column')),
      addedFooterEls: document.querySelectorAll(
        '#portrait-footer, .portrait-mini, .portrait-footer-stats').length,
      dots: R(document.getElementById('shelf-dots')),
      hint: R(document.querySelector('.shelf-scroll-hint')),
      faves: R(document.querySelector('.shelf-faves')),
      prevArrow: R(document.getElementById('shelf-prev')),
      nextArrow: R(document.getElementById('shelf-next')),
    };
  })()`;
  const checkPortrait = (m, label) => {
    const u = m.vw / 1080;
    const near = (a, b, tol, msg) => {
      if (Math.abs(a - b) > tol)
        fails.push(`${label}: ${msg} (${a.toFixed(1)} vs ${b.toFixed(1)}, tol ${tol})`);
    };
    if (!/portrait-layout/.test(m.body) || !/shorts-mode/.test(m.body) ||
        !/admin-redesign/.test(m.body))
      fails.push(label + ': portrait classes missing: ' + m.body);
    if (m.cardCount < 42) fails.push(label + ': seeded sets missing: ' + m.cardCount);
    if (m.scrollW > m.vw + 1)
      fails.push(label + ': horizontal page scroll ' + m.scrollW + ' > ' + m.vw);
    if (!m.selected || !m.browser) { fails.push(label + ': shelf missing'); return; }
    // hero toploader: centred, fully on screen, standing on the plank
    near(m.selected.cx, m.vw / 2, 3, 'selected card not centred in frame');
    if (m.selected.x < 0 || m.selected.right > m.vw)
      fails.push(label + ': selected card clipped by frame edge');
    if (m.selected.h < 480 * u)
      fails.push(label + ': selected card too short (void returns): ' + m.selected.h);
    near(m.selected.bottom, m.browser.bottom - 112 * u, 4,
      'selected card not standing on the plank');
    // neighbours peek in from both sides
    if (!m.prevCard || m.prevCard.right <= m.selected.x ||
        m.prevCard.right <= 0 || m.prevCard.x >= m.selected.x)
      fails.push(label + ': left neighbour does not peek in');
    if (!m.nextCard || m.nextCard.x >= m.selected.right ||
        m.nextCard.x >= m.vw || m.nextCard.right <= m.selected.right)
      fails.push(label + ': right neighbour does not peek in');
    // title fully inside its card, clear of the favourite heart
    if (!m.title || m.title.x < m.selected.x || m.title.right > m.selected.right ||
        m.title.y < m.selected.y || m.title.bottom > m.selected.bottom)
      fails.push(label + ': sleeve title outside selected card');
    if (m.title && m.title.h < m.titleFont * 1.15)
      fails.push(label + ': sleeve title height clipped');
    if (m.title && m.fav && m.title.x < m.fav.right && m.fav.x < m.title.right &&
        m.title.y < m.fav.bottom && m.fav.y < m.title.bottom)
      fails.push(label + ': sleeve title overlaps favourite heart');
    // search stacked above three aligned filters
    if (!m.search || m.selects.length !== 3)
      fails.push(label + ': search/filters missing');
    else {
      if (m.search.bottom > m.selects[0].y + 1)
        fails.push(label + ': search not stacked above filters');
      if (m.search.w < m.selects[0].w * 2)
        fails.push(label + ': search not full width');
      m.selects.forEach(r => {
        near(r.y, m.selects[0].y, 1, 'filter selects not aligned');
        near(r.h, m.selects[0].h, 1, 'filter select heights differ');
        near(r.w, m.selects[0].w, 2, 'filter select widths differ');
      });
      near(m.search.x, m.selects[0].x, 1, 'search/filter left edges differ');
      near(m.search.right, m.selects[2].right, 1, 'search/filter right edges differ');
    }
    // no control overlaps another
    const controls = [m.daily, m.search, ...m.selects, ...m.nav,
      m.play, ...m.diffs, ...m.mods].filter(Boolean);
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i], b = controls[j];
        if (a.x < b.right - 1 && b.x < a.right - 1 &&
            a.y < b.bottom - 1 && b.y < a.bottom - 1)
          fails.push(`${label}: controls overlap (${a.x.toFixed(0)},${a.y.toFixed(0)} ` +
            `${a.w.toFixed(0)}x${a.h.toFixed(0)} vs ${b.x.toFixed(0)},${b.y.toFixed(0)} ` +
            `${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
      }
  // rate mod max 2.00x: full step list, exact label, unclipped
  if (!m.rate || m.rate.value !== '2' || m.rate.text !== '2.00x' ||
      m.rate.setting !== 2 ||
      m.rate.options.join(',') !== '0.8,0.9,1,1.1,1.25,1.3,1.4,1.5,1.6,1.7,1.8,1.9,2')
    fails.push(`${label}: rate mod wrong ` + JSON.stringify(m.rate));
  if (m.rate && (m.rate.rect.x < 0 || m.rate.rect.right > m.vw || m.rate.rect.w < 52))
    fails.push(`${label}: rate select clipped ` + JSON.stringify(m.rate.rect));
    // dots centred in the scene, hint/faves flanking, arrows at card height
    near(m.dots.cx, m.browser.cx, 2, 'dots not centred in scene');
    if (m.hint && m.hint.x < m.dots.right + 8)
      fails.push(label + ': scroll hint overlaps dots');
    if (m.faves && m.faves.right > m.dots.x - 8)
      fails.push(label + ': faves sticker overlaps dots');
    if (m.prevArrow && Math.abs(m.prevArrow.cy - m.selected.cy) > 140 * u)
      fails.push(label + ': prev arrow not at card height');
    if (m.nextArrow && Math.abs(m.nextArrow.cy - m.selected.cy) > 140 * u)
      fails.push(label + ': next arrow not at card height');
    // Full-page composition, existing elements only: no added
    // footer content, bottom bar anchored near the bottom above a
    // slim brand strip, no dead void down the column.
    if (m.addedFooterEls !== 0)
      fails.push(label + ': added footer elements present: ' + m.addedFooterEls);
    if (!m.play || m.play.h < 92 * u)
      fails.push(label + ': PLAY not thumb-sized: ' + (m.play && m.play.h));
    if (m.play && m.play.y > m.vh * 0.82)
      fails.push(label + ': PLAY too deep in caption zone y=' + m.play.y.toFixed(0));
    m.diffs.forEach(r => { if (r.h < 76 * u)
      fails.push(label + ': difficulty pill not thumb-sized: ' + r.h); });
    if (!m.detailColumn || Math.abs(m.detailColumn.bottom - m.vh) > 2)
      fails.push(label + ': detail column does not reach frame bottom ' +
        (m.detailColumn && m.detailColumn.bottom.toFixed(0)) + '/' + m.vh);
    const gaps = [
      ['browser->detail', m.detail.y - m.browser.bottom],
      ['detail->mods', m.modsCard.y - m.detail.bottom],
      ['mods->frame(brand strip)', m.vh - m.modsCard.bottom],
    ];
    gaps.forEach(([name, gap]) => {
      if (gap > 92 * u || gap < -2)
        fails.push(label + ': dead void ' + name + ' gap=' + gap.toFixed(0));
    });
    if (m.selected.h < 820 * u)
      fails.push(label + ': hero does not fill page: ' + m.selected.h);
    if (m.browser.h < m.vh * 0.62)
      fails.push(label + ': shelf scene too short: ' + m.browser.h.toFixed(0));
    if (m.daily && (m.daily.x < m.browser.x || m.daily.right > m.browser.right + 1))
      fails.push(label + ': Daily Spotlight outside scene');
    console.log(`${label}: sel ${m.selected.w.toFixed(0)}x${m.selected.h.toFixed(0)} ` +
      `cx=${m.selected.cx.toFixed(0)} plankGap=${(m.browser.bottom - 112 * u - m.selected.bottom).toFixed(1)} ` +
      `modsBottom=${m.modsCard.bottom.toFixed(0)}/${m.vh}`);
  };
  for (const [w, h] of [[1080, 1920], [720, 1280]]) {
    for (const dark of [false, true]) {
      win.setContentSize(w, h);
      await new Promise(r => setTimeout(r, 300));
      await win.webContents.executeJavaScript(`(() => {
        document.body.dataset.uiDark = '${dark ? 1 : ''}';
        window.BF.state.settings.binderDarkMode = ${dark};
      })()`);
      await win.webContents.executeJavaScript(portraitSeed);
      await new Promise(r => setTimeout(r, 350));
      const m = await win.webContents.executeJavaScript(portraitMeasure);
      checkPortrait(m, `portrait ${w}x${h} ${dark ? 'dark' : 'light'}`);
      if (w === 1080) {
        await win.webContents.capturePage();
        await new Promise(r => setTimeout(r, 200));
        fs.writeFileSync(path.join(SHOT_DIR,
          dark ? 'shorts-portrait3-select-dark.png' : 'shorts-portrait3-select-light.png'),
          (await win.webContents.capturePage()).toPNG());
      }
    }
  }
  // portrait interactions: wheel steps one song, arrow + tap select
  win.setContentSize(1080, 1920);
  await new Promise(r => setTimeout(r, 300));
  await win.webContents.executeJavaScript(
    `window.BF.state.settings.binderDarkMode = false; document.body.dataset.uiDark = '';`);
  await win.webContents.executeJavaScript(portraitSeed);
  await new Promise(r => setTimeout(r, 350));
  const pAct = await win.webContents.executeJavaScript(`(async () => {
    const BF = window.BF, out = {};
    const idx = () => BF.state.visibleSets.findIndex(
      x => x.key === BF.state.selectedSetKey);
    out.start = idx();
    document.querySelector('.stage-browser-head').dispatchEvent(
      new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 650));
    out.afterWheel = idx();
    document.getElementById('shelf-next').click();
    await new Promise(r => setTimeout(r, 650));
    out.afterArrow = idx();
    const cards = document.querySelectorAll('.song-card');
    cards[out.afterArrow + 1].click();
    await new Promise(r => setTimeout(r, 650));
    out.afterTap = idx();
    const sel = document.querySelector('.song-card.selected');
    const r = sel.getBoundingClientRect();
    out.selCx = r.x + r.width / 2;
    // gameplay geometry stays in the clear zone
    const map = BF.state.customMaps.find(x => x.id === 'pseed-0-2');
    BF.state.settings.countdownMs = 0; BF.state.settings.countInBeats = 0;
    BF.state.settings.noFail = true;
    document.getElementById('screen-game').style.display = '';
    BF.startGame(map, {});
    await new Promise(r => setTimeout(r, 1600));
    const ao = document.getElementById('album-open');
    if (ao) { ao.hidden = true; ao.classList.remove('play'); }
    out.layout = BF.game.layout();
    document.getElementById('pause-overlay').style.display = '';
    BF.game.pause();
    await new Promise(r => setTimeout(r, 900));
    // pause() awaits the audio clock, which can hang headless;
    // geometry is what is under test here.
    document.getElementById('pause-overlay').hidden = false;
    await new Promise(r => setTimeout(r, 200));
    const card = document.querySelector('#pause-overlay .overlay-card');
    const cr = card.getBoundingClientRect();
    out.pause = { x: cr.x, right: cr.right, bottom: cr.bottom,
      btnH: [...card.querySelectorAll('.btn.big')]
        .map(b => b.getBoundingClientRect().height) };
    return out;
  })()`);
  console.log('portrait interactions:', JSON.stringify(pAct));
  if (pAct.afterWheel !== pAct.start + 1)
    fails.push('portrait: wheel did not step exactly one song ' + JSON.stringify(pAct));
  if (pAct.afterArrow !== pAct.afterWheel + 1)
    fails.push('portrait: next arrow did not step one song');
  if (pAct.afterTap !== pAct.afterArrow + 1)
    fails.push('portrait: tapping neighbour card did not select it');
  if (Math.abs(pAct.selCx - 540) > 3)
    fails.push('portrait: selected card not re-centred after tap, cx=' + pAct.selCx);
  if (!pAct.layout || pAct.layout.receptorY > 1920 - 192 ||
      pAct.layout.fieldX < 0 ||
      pAct.layout.fieldX + pAct.layout.fieldW > 1080 - 100)
    fails.push('portrait: gameplay field outside clear zone ' +
      JSON.stringify(pAct.layout));
  if (!pAct.pause || pAct.pause.x < 0 || pAct.pause.right > 1080 ||
      pAct.pause.bottom > 1920 - 192 + 40 ||
      pAct.pause.btnH.some(x => x < 80))
    fails.push('portrait: pause card/buttons wrong ' + JSON.stringify(pAct.pause));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 200));
  fs.writeFileSync(path.join(SHOT_DIR, 'shorts-portrait3-pause.png'),
    (await win.webContents.capturePage()).toPNG());
  // portrait gameplay + results screenshots (full frame)
  await win.webContents.executeJavaScript(`(async () => {
    const BF = window.BF;
    document.querySelectorAll('.overlay').forEach(el => {
      el.hidden = true; el.style.display = 'none'; });
    const map = BF.state.customMaps.find(x => x.id === 'pseed-0-2');
    BF.startGame(map, {});
    await new Promise(r => setTimeout(r, 1600));
    const ao = document.getElementById('album-open');
    if (ao) { ao.hidden = true; ao.classList.remove('play'); }
  })()`);
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 250));
  fs.writeFileSync(path.join(SHOT_DIR, 'shorts-portrait3-gameplay.png'),
    (await win.webContents.capturePage()).toPNG());
  // portrait results / settings / editor: no overlap, inside frame
  const pScreens = await win.webContents.executeJavaScript(`(async () => {
    const BF = window.BF, out = {};
    BF.game.quit();
    document.querySelectorAll('.overlay').forEach(el => {
      el.hidden = true; el.style.display = 'none'; });
    BF.showResults({ mapId: 'pseed-0-2', title: 'Lit Pop', artist: 'tripleS',
      creator: 'Cliftan', difficultyName: 'Comeback', keys: 4, noteCount: 240,
      score: 900000, accuracy: 96.5, grade: 'S', maxCombo: 240,
      counts: { Marvelous: 180, Perfect: 40, Great: 15, Good: 3, Bad: 1, Miss: 1 },
      errors: [], rate: 1, mods: {}, date: '2027-01-01T00:00:00Z' }, true);
    await new Promise(r => setTimeout(r, 400));
    const grade = document.querySelector('.res-grade').getBoundingClientRect();
    const btns = [...document.querySelectorAll('.results-card .btn-row .btn')]
      .map(b => { const r = b.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, h: r.height }; });
    out.results = { grade: { x: grade.x, right: grade.right, y: grade.y }, btns };
    BF.showScreen('settings'); BF.renderSettings();
    await new Promise(r => setTimeout(r, 400));
    out.settingsTabs = [...document.querySelectorAll('.settings-tab')]
      .filter(el => el.getBoundingClientRect().width > 0)
      .map(el => { const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; });
    const map = BF.state.customMaps.find(x => x.id === 'pseed-0-1');
    await BF.editor.open(map);
    await new Promise(r => setTimeout(r, 500));
    out.editorToolbar = [...document.querySelectorAll(
      '.editor-toolbar .btn, .editor-toolbar select, .editor-toolbar input')]
      .filter(el => { const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 &&
          getComputedStyle(el).display !== 'none'; })
      .map(el => { const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; });
    return out;
  })()`);
  console.log('portrait screens:', JSON.stringify(pScreens).slice(0, 400));
  const overlapPairs = (rects, label) => {
    rects.forEach(r => { if (r.x < -1 || r.right > 1081)
      fails.push(label + ': control outside frame right=' + r.right.toFixed(0)); });
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        if (a.x < b.right - 1 && b.x < a.right - 1 &&
            a.y < b.bottom - 1 && b.y < a.bottom - 1)
          fails.push(label + ': controls overlap');
      }
  };
  if (pScreens.results.grade.x < 0 || pScreens.results.grade.right > 1080)
    fails.push('portrait results: grade outside frame');
  overlapPairs(pScreens.results.btns, 'portrait results');
  pScreens.results.btns.forEach(b => { if (b.h < 72)
    fails.push('portrait results: action button not thumb-sized ' + b.h); });
  overlapPairs(pScreens.settingsTabs, 'portrait settings tabs');
  overlapPairs(pScreens.editorToolbar, 'portrait editor toolbar');
  await win.webContents.executeJavaScript(`(() => {
    const BF = window.BF;
    BF.showResults({ mapId: 'pseed-0-2', title: 'Lit Pop', artist: 'tripleS',
      creator: 'Cliftan', difficultyName: 'Comeback', keys: 4, noteCount: 240,
      score: 900000, accuracy: 96.5, grade: 'S', maxCombo: 240,
      counts: { Marvelous: 180, Perfect: 40, Great: 15, Good: 3, Bad: 1, Miss: 1 },
      errors: [], rate: 1, mods: {}, date: '2027-01-01T00:00:00Z' }, true);
  })()`);
  await new Promise(r => setTimeout(r, 2600));
  await win.webContents.capturePage();
  await new Promise(r => setTimeout(r, 200));
  fs.writeFileSync(path.join(SHOT_DIR, 'shorts-portrait3-results.png'),
    (await win.webContents.capturePage()).toPNG());

  // ---- shelf flip motion: continuous carousel, rapid input ----
  const flipRun = async (label) => {
    const out = await win.webContents.executeJavaScript(`(async () => {
      const BF = window.BF, out = {};
      const idx = () => BF.state.visibleSets.findIndex(
        x => x.key === BF.state.selectedSetKey);
      const settle = async () => {
        for (let i = 0; i < 80 && BF.shelfMotion().animating; i++)
          await new Promise(r => setTimeout(r, 25));
        await new Promise(r => setTimeout(r, 60));
      };
      const wheel = () => document.querySelector('.stage-browser-head')
        .dispatchEvent(new WheelEvent('wheel',
          { deltaY: 120, bubbles: true, cancelable: true }));
      await settle();
      out.start = idx();
      // Sample fractional position every frame through one step.
      const samples = [];
      BF.shelfResetApplySamples();
      const sampler = setInterval(() => {
        samples.push(BF.shelfMotion().pos);
      }, 8);
      wheel();
      await settle();
      clearInterval(sampler);
      out.afterOne = idx();
      out.samples = samples;
      const frameTimes = BF.shelfMotion().applySamples.slice()
        .sort((a, b) => a - b);
      out.frameP50 = frameTimes[Math.floor(frameTimes.length / 2)] || 0;
      out.frameP95 = frameTimes[Math.floor(frameTimes.length * 0.95)] || 0;
      out.settledPos = BF.shelfMotion().pos;
      const sel = document.querySelector('.song-card.selected');
      const r = sel.getBoundingClientRect();
      out.selCx = r.x + r.width / 2;
      out.vw = innerWidth;
      // Rapid 5-tick burst: retargets, lands exactly +5.
      for (let i = 0; i < 5; i++) {
        wheel();
        await new Promise(r2 => setTimeout(r2, 40));
      }
      await settle();
      out.afterBurst = idx();
      out.burstPos = BF.shelfMotion().pos;
      // Reversal mid-flight lands back where it started.
      wheel();
      await new Promise(r2 => setTimeout(r2, 80));
      out.midReversalPos = BF.shelfMotion().pos;
      document.getElementById('shelf-prev').click();
      await settle();
      out.afterReversal = idx();
      out.reversalPos = BF.shelfMotion().pos;
      // Keyboard ArrowDown steps one song.
      document.body.dispatchEvent(new KeyboardEvent('keydown',
        { code: 'ArrowDown', bubbles: true, cancelable: true }));
      await settle();
      out.afterKey = idx();
      await new Promise(r => setTimeout(r, 250));
      const selTitle = document.querySelector(
        '.song-card.selected .sleeve-title');
      const detailTitle = document.querySelector('.now-title');
      out.snapType = getComputedStyle(
        document.getElementById('song-list')).scrollSnapType;
      out.selTitle = selTitle ? selTitle.textContent : null;
      out.detailTitle = detailTitle ? detailTitle.textContent : null;
      return out;
    })()`);
    console.log('flip ' + label + ':', JSON.stringify({
      start: out.start, afterOne: out.afterOne,
      samples: out.samples.length,
      frameP50: +out.frameP50.toFixed(2), frameP95: +out.frameP95.toFixed(2),
      settledPos: out.settledPos, selCx: +out.selCx.toFixed(1),
      afterBurst: out.afterBurst, afterReversal: out.afterReversal,
      afterKey: out.afterKey }));
    const mid = out.samples.filter(v =>
      v > out.start + 0.03 && v < out.start + 0.97);
    if (out.afterOne !== out.start + 1)
      fails.push('flip ' + label + ': one tick did not step one song');
    if (mid.length < 4)
      fails.push('flip ' + label + ': no intermediate positions ' +
        JSON.stringify(out.samples));
    const approach = out.samples.filter(v => v < out.start + 0.99);
    for (let i = 1; i < approach.length; i++) {
      if (approach[i] < approach[i - 1] - 0.002) {
        fails.push('flip ' + label + ': position not monotonic ' +
          JSON.stringify(out.samples));
        break;
      }
    }
    if (Math.abs(out.settledPos - out.afterOne) > 0.001)
      fails.push('flip ' + label + ': did not settle on target ' +
        out.settledPos);
    if (Math.abs(out.selCx - out.vw / 2) > 4)
      fails.push('flip ' + label + ': settled card not centred cx=' +
        out.selCx + ' vw=' + out.vw);
    if (out.afterBurst !== out.afterOne + 5 ||
        Math.abs(out.burstPos - out.afterBurst) > 0.001)
      fails.push('flip ' + label + ': 5-tick burst landed ' +
        out.afterBurst + ' pos ' + out.burstPos);
    if (!(out.midReversalPos > out.afterBurst &&
          out.midReversalPos < out.afterBurst + 1))
      fails.push('flip ' + label + ': reversal did not start mid-flight ' +
        out.midReversalPos);
    if (out.afterReversal !== out.afterBurst ||
        Math.abs(out.reversalPos - out.afterReversal) > 0.001)
      fails.push('flip ' + label + ': reversal landed ' +
        out.afterReversal + ' pos ' + out.reversalPos);
    if (out.afterKey !== out.afterReversal + 1)
      fails.push('flip ' + label + ': ArrowDown did not step one song');
    if (out.snapType !== 'none')
      fails.push('flip ' + label + ': scroll-snap fights carousel: ' +
        out.snapType);
    if (!out.detailTitle || out.detailTitle !== out.selTitle)
      fails.push('flip ' + label + ': bottom bar detail "' +
        out.detailTitle + '" != selected "' + out.selTitle + '"');
    // Headless p95 spikes (capture/GC) are reported, not gated;
    // median apply cost is the 60fps budget check.
    if (out.frameP50 > 4)
      fails.push('flip ' + label + ': apply p50 too slow ' + out.frameP50);
    return out;
  };
  // Portrait flip (1080x1920, seeded 42 sets) + mid/settled shots.
  win.setContentSize(1080, 1920);
  await new Promise(r => setTimeout(r, 300));
  await win.webContents.executeJavaScript(
    `window.BF.state.settings.binderDarkMode = false; document.body.dataset.uiDark = '';`);
  await win.webContents.executeJavaScript(portraitSeed);
  await new Promise(r => setTimeout(r, 500));
  await win.webContents.executeJavaScript(`(() => {
    document.querySelector('.stage-browser-head').dispatchEvent(
      new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
  })()`);
  await new Promise(r => setTimeout(r, 130));
  fs.writeFileSync(path.join(SHOT_DIR, 'flip-mid-portrait.png'),
    (await win.webContents.capturePage()).toPNG());
  await new Promise(r => setTimeout(r, 700));
  fs.writeFileSync(path.join(SHOT_DIR, 'flip-settled-portrait.png'),
    (await win.webContents.capturePage()).toPNG());
  await flipRun('portrait');
  // Landscape flip (1440x900) + mid/settled shots.
  win.setContentSize(1440, 900);
  await new Promise(r => setTimeout(r, 650));
  await win.webContents.capturePage(); // warm up resized surface
  await win.webContents.executeJavaScript(`(() => {
    const BF = window.BF;
    BF.state.settings.shortsMode = false;
    BF.refreshPortraitClass();
    BF.showScreen('stage'); BF.renderSongList();
    // Mid-shelf by sorted index, room both ways for the flip test.
    BF.state.selectedId = BF.state.visibleSets[20].maps[0].id;
    BF.renderSongList();
  })()`);
  await new Promise(r => setTimeout(r, 500));
    await win.webContents.executeJavaScript(`(() => {
    document.querySelector('.stage-browser-head').dispatchEvent(
      new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
  })()`);
  await new Promise(r => setTimeout(r, 130));
  fs.writeFileSync(path.join(SHOT_DIR, 'flip-mid-landscape.png'),
    (await win.webContents.capturePage()).toPNG());
  await new Promise(r => setTimeout(r, 700));
  fs.writeFileSync(path.join(SHOT_DIR, 'flip-settled-landscape.png'),
    (await win.webContents.capturePage()).toPNG());
    await flipRun('landscape');

  if (fails.length) {
    console.log('UI LAYOUT FAILURES:\n' + fails.map(f => ' - ' + f).join('\n'));
    app.exit(1);
  } else {
    console.log('UI layout test: all assertions passed at ' +
      SIZES.map(s => s.join('x')).join(', ') + ' (light+dark)');
    app.exit(0);
  }
});
