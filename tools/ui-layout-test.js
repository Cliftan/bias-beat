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

const SIZES = [[1920, 1080], [1440, 900], [1280, 800], [1024, 700]];
const SHOT_DIR = process.env.UI_SHOT_DIR || '/tmp/biasbeat-ui';
fs.mkdirSync(SHOT_DIR, { recursive: true });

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
  for (const id of ['binder-dark-toggle','binder-note-toggle','shelf-prev','shelf-next']) {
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
    detail: R(document.querySelector('.detail-card')),
    modsCard: R(document.querySelector('.mods-card')),
    selected: R(sel),
    title: sel ? R(sel.querySelector('.sleeve-title, .song-title')) : null,
    fav: sel ? R(sel.querySelector('.fav-btn')) : null,
    cards: group('.song-card'),
  };
})()`;

function check(m, label, fails) {
  const near = (a, b, tol, msg) => {
    if (Math.abs(a - b) > tol) fails.push(`${label}: ${msg} (${a.toFixed(1)} vs ${b.toFixed(1)}, tol ${tol})`);
  };
  const row = (rects, name) => {
    if (rects.length < 2) return;
    rects.forEach(r => {
      near(r.h, rects[0].h, 1, `${name} heights differ`);
      near(r.y, rects[0].y, 1, `${name} baselines differ`);
    });
    const gaps = rects.slice(1).map((r, i) => r.x - rects[i].right);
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
    if (m.vw >= 1280) near(m.hero[0].y, m.filters[0].y, 1, 'hero row vs filters row baseline');
    near(m.hero[0].h, m.filters[0].h, 1, 'hero vs filters height');
  }
  if (m.daily) near(m.daily.h, 40, 1, 'daily pill height');
  // bottom bar: play/difficulty/mod pills one height, cards aligned
  const bottom = [m.play, ...m.diffs].filter(Boolean);
  bottom.forEach(r => near(r.h, 40, 1, 'bottom-bar control height'));
  m.mods.forEach(r => near(r.h, 40, 1, 'mod pill height'));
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
  // title vs favourite heart: no overlap
  if (m.title && m.fav) {
    const overlap = m.title.x < m.fav.right && m.fav.x < m.title.right &&
                    m.title.y < m.fav.bottom && m.fav.y < m.title.bottom;
    if (overlap) fails.push(`${label}: sleeve title overlaps favourite heart`);
  }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 900, show: false,
    webPreferences: { sandbox: false } });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise(r => setTimeout(r, 3000));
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
      await win.webContents.executeJavaScript(SEED + `;document.body.dataset.uiDark='1';document.body.classList.add('admin-dark')`);
      await new Promise(r => setTimeout(r, 250));
      const md = await win.webContents.executeJavaScript(MEASURE);
      check(md, '1440x900 dark', fails);
      fs.writeFileSync(path.join(SHOT_DIR, 'ui-dark.png'),
        (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`document.body.dataset.uiDark='';document.body.classList.remove('admin-dark')`);
    }
  }
  if (fails.length) {
    console.log('UI LAYOUT FAILURES:\n' + fails.map(f => ' - ' + f).join('\n'));
    app.exit(1);
  } else {
    console.log('UI layout test: all assertions passed at ' +
      SIZES.map(s => s.join('x')).join(', ') + ' (light+dark)');
    app.exit(0);
  }
});
