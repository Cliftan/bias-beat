/* Skin model (v1.4): deep customization of the gameplay "hit
 * screen" — per-lane note/receptor colors (separate 4K and 7K sets),
 * note shapes, receptors, playfield, judgement/combo colors, hit
 * effects and custom PNG images per element (optionally per lane for
 * tap notes and receptors). Pure data + validation only; drawing
 * lives in renderer/skinRender.js. Unit tested in test/skin.test.js.
 *
 * A skin is a plain JSON object so it can live in settings, be saved
 * as a named custom skin, and be exported/imported as a shareable
 * .biasbeat-skin.json file (images embedded as base64 data URLs).
 * sanitizeSkin() never throws: anything invalid falls back to the
 * base preset's value, so old saves and hand-edited files fail soft. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.skin = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SKIN_FORMAT = 'biasbeat-skin';
  const SKIN_FORMAT_VERSION = 1;
  // Custom images: PNG only, capped so settings/exports stay sane.
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;        // per image (decoded)
  const MAX_IMAGE_DATA_URL = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 64;
  const MAX_SKIN_EXPORT_BYTES = 10 * 1024 * 1024; // whole exported file
  const MAX_CUSTOM_SKINS = 50;

  const NOTE_SHAPES = ['rounded', 'bar', 'circle', 'diamond', 'arrow'];
  const RECEPTOR_STYLES = ['outline', 'filled', 'ring', 'bar', 'diamond'];
  const JUDGEMENT_LINE_STYLES = ['solid', 'glow', 'dashed'];
  const HIT_EFFECTS = ['burst', 'ring', 'flash', 'off'];
  const IMAGE_SLOTS = ['tap', 'holdHead', 'holdBody', 'holdTail', 'receptor'];
  const JUDGEMENT_NAMES = ['Marvelous', 'Perfect', 'Great', 'Good', 'Bad', 'Miss'];

  const DEFAULT_JUDGEMENT_COLORS = {
    Marvelous: '#7df9ff', Perfect: '#ffd166', Great: '#2ee6a8',
    Good: '#38b6ff', Bad: '#ff9f43', Miss: '#ff3860'
  };

  /* Built-in presets. laneColors7 is the canonical palette;
   * the 4K set defaults to its first four entries, matching the
   * pre-v1.4 renderer exactly so existing users see no change. */
  const PRESETS = {
    // v1.7 default look (A2 playfield): wide rounded bar notes,
    // glowing outline receptors, dark lane field, pink judgement
    // glow line. Other presets keep their own character; any
    // custom skin overrides this entirely.
    'seoul-neon': { name: 'Seoul Neon',
      laneColors7: ['#ff4fa3', '#7c5cff', '#ffd166', '#38b6ff', '#2ee6a8', '#ff7ab6', '#b388ff'],
      overrides: { noteShape: 'rounded', receptorStyle: 'outline',
        playfield: { color: '#0a0618', opacity: 0.82 },
        laneTint: { alternate: true, color: '#ffffff', opacity: 0.035 },
        laneSeparators: { show: true, color: '#ffffff', opacity: 0.08 },
        judgementLine: { show: true, style: 'glow', color: '#ff4fa3', opacity: 0.55 },
        hitEffect: 'burst' } },
    'lightstick': { name: 'Lightstick Glow',
      laneColors7: ['#ffd166', '#fff3b0', '#ffb347', '#ff7ab6', '#ffe29a', '#ffc46b', '#ffffff'] },
    'comeback-red': { name: 'Comeback Red',
      laneColors7: ['#ff3860', '#ff7b54', '#ffd166', '#ff4fa3', '#ff3860', '#ffb347', '#ff7ab6'] },
    'mint-stage': { name: 'Mint Stage',
      laneColors7: ['#2ee6a8', '#38b6ff', '#a7f3d0', '#22d3ee', '#2ee6a8', '#67e8f9', '#34d399'] },
    'violet-encore': { name: 'Violet Encore',
      laneColors7: ['#b388ff', '#ff8fd1', '#7c5cff', '#e0aaff', '#b388ff', '#ff8fd1', '#9d4edd'] },
    'sky-pop': { name: 'Sky Pop',
      laneColors7: ['#38b6ff', '#7df9ff', '#a5f3fc', '#60a5fa', '#38b6ff', '#67e8f9', '#93c5fd'] },
    'mono-ink': { name: 'Mono Ink',
      laneColors7: ['#f5f0ff', '#cbd5e1', '#94a3b8', '#e2e8f0', '#f5f0ff', '#cbd5e1', '#a5b4fc'] },
    // v1.6.1 mania-inspired presets (original colours/assets):
    // what top osu!mania skins share is readability — high-
    // contrast lane colours on a dark field, bar notes, clear
    // receptors, restrained effects.
    'mania-classic': { name: 'Mania Classic',
      laneColors7: ['#ffffff', '#38b6ff', '#ffffff', '#ffd166', '#ffffff', '#38b6ff', '#ffffff'],
      overrides: { noteShape: 'bar', receptorStyle: 'bar',
        playfield: { color: '#000000', opacity: 0.55 },
        laneTint: { alternate: true, color: '#ffffff', opacity: 0.03 },
        hitEffect: 'ring' } },
    'tournament-dark': { name: 'Tournament Dark',
      laneColors7: ['#e2e8f0', '#64748b', '#e2e8f0', '#ff4fa3', '#e2e8f0', '#64748b', '#e2e8f0'],
      overrides: { noteShape: 'bar', receptorStyle: 'outline',
        playfield: { color: '#000000', opacity: 0.7 },
        laneSeparators: { show: true, color: '#ffffff', opacity: 0.16 },
        hitEffect: 'flash' } },
    // Admin redesign (2026-12-30): Photocard Binder gameplay.
    // Not in ACCENT_THEMES/settings; only forced by game.js when
    // the admin feature gate is on, so public builds never see it.
    'photocard-binder': { name: 'Photocard Binder',
      laneColors7: ['#ff8fb8', '#b79ced', '#7fd1e8', '#ffb7d5', '#c3a6e8', '#8fe3c0', '#ffd166'],
      overrides: { noteShape: 'bar', receptorStyle: 'bar',
        playfield: { color: '#fff0f7', opacity: 0.38 },
        laneTint: { alternate: true, color: '#ffffff', opacity: 0.16 },
        laneSeparators: { show: true, color: '#e8a7c8', opacity: 0.35 },
        judgementLine: { show: true, style: 'glow', color: '#ff8fb8', opacity: 0.7 },
        comboColor: '#7a3b69',
        judgementColors: { Marvelous: '#38b6d8', Perfect: '#ff5fa2',
          Great: '#2fbf9b', Good: '#7c8ce8', Bad: '#f59e4c', Miss: '#e5484d' },
        hitEffect: 'burst' } },
    'pastel-pop': { name: 'Pastel Pop',
      laneColors7: ['#ffb7d5', '#a5d8ff', '#fff3b0', '#b2f2bb', '#d0bfff', '#ffc9c9', '#99e9f2'],
      overrides: { noteShape: 'circle', receptorStyle: 'ring',
        playfield: { color: '#1a1233', opacity: 0.35 },
        hitEffect: 'burst' } }
  };
  const PRESET_IDS = Object.keys(PRESETS);

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function num(v, fallback, lo, hi) {
    const n = Number(v);
    return clamp(Number.isFinite(n) ? n : fallback, lo, hi);
  }
  function bool(v, fallback) { return typeof v === 'boolean' ? v : fallback; }
  function oneOf(v, list, fallback) { return list.includes(v) ? v : fallback; }

  /* Accept #rgb / #rrggbb (any case); normalize to lowercase #rrggbb.
   * Anything else returns null so callers can fall back. */
  function normalizeColor(v) {
    if (typeof v !== 'string') return null;
    const m = v.trim().toLowerCase().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    if (!m) return null;
    const hex = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
    return '#' + hex;
  }
  function color(v, fallback) { return normalizeColor(v) || fallback; }
  function colorList(v, fallback) {
    const src = Array.isArray(v) ? v : [];
    return fallback.map((fb, i) => color(src[i], fb));
  }

  function emptyImages() {
    return {
      tap: null, holdHead: null, holdBody: null, holdTail: null, receptor: null,
      tapByLane: [null, null, null, null, null, null, null],
      receptorByLane: [null, null, null, null, null, null, null]
    };
  }

  /* A fresh skin based on a preset: exactly the pre-v1.4 look. */
  function presetSkin(presetId) {
    const id = PRESETS[presetId] ? presetId : 'seoul-neon';
    const colors7 = PRESETS[id].laneColors7.slice();
    const skin = {
      name: PRESETS[id].name,
      basePreset: id,
      laneColors4: colors7.slice(0, 4),
      laneColors7: colors7,
      receptorFollowLane: true,
      receptorColors4: colors7.slice(0, 4),
      receptorColors7: colors7.slice(),
      noteShape: 'rounded',
      receptorStyle: 'outline',
      receptorSize: 1,
      judgementLine: { show: false, style: 'solid', color: '#ffffff', opacity: 0.5 },
      laneSeparators: { show: true, color: '#ffffff', opacity: 0.10 },
      playfield: { color: '#000000', opacity: 0 },
      laneTint: { alternate: true, color: '#ffffff', opacity: 0.045 },
      judgementColors: Object.assign({}, DEFAULT_JUDGEMENT_COLORS),
      comboColor: '#ffffff',
      hitEffect: 'burst',
      hitEffectColorMode: 'lane', // lane | fixed
      hitEffectColor: '#ffd166',
      images: emptyImages()
    };
    const overrides = PRESETS[id].overrides || {};
    for (const key of Object.keys(overrides)) {
      skin[key] = (overrides[key] && typeof overrides[key] === 'object')
        ? Object.assign({}, skin[key], overrides[key]) : overrides[key];
    }
    return skin;
  }

  /* Validate one image entry: {dataUrl, name} with a PNG data URL
   * under the size cap. Returns a clean copy or null. */
  function sanitizeImage(v) {
    if (!v || typeof v !== 'object') return null;
    const dataUrl = typeof v.dataUrl === 'string' ? v.dataUrl : '';
    if (!dataUrl.startsWith('data:image/png;base64,')) return null;
    if (dataUrl.length > MAX_IMAGE_DATA_URL) return null;
    const b64 = dataUrl.slice('data:image/png;base64,'.length);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
    // PNG signature check on the decoded head (iVBORw0KGgo = \x89PNG...).
    if (!b64.startsWith('iVBORw0KGgo')) return null;
    const name = typeof v.name === 'string' ? v.name.slice(0, 120) : 'image.png';
    return { dataUrl, name };
  }

  function sanitizeImages(v) {
    const out = emptyImages();
    if (!v || typeof v !== 'object') return out;
    for (const slot of IMAGE_SLOTS) out[slot] = sanitizeImage(v[slot]);
    for (const key of ['tapByLane', 'receptorByLane']) {
      const src = Array.isArray(v[key]) ? v[key] : [];
      out[key] = out[key].map((_, i) => sanitizeImage(src[i]));
    }
    return out;
  }

  /* Merge arbitrary input over a preset base, validating every field.
   * Unknown fields are dropped. Never throws. */
  function sanitizeSkin(input, fallbackPresetId) {
    const src = input && typeof input === 'object' ? input : {};
    const baseId = PRESETS[src.basePreset] ? src.basePreset
      : (PRESETS[fallbackPresetId] ? fallbackPresetId : 'seoul-neon');
    const base = presetSkin(baseId);
    const jl = src.judgementLine && typeof src.judgementLine === 'object' ? src.judgementLine : {};
    const sep = src.laneSeparators && typeof src.laneSeparators === 'object' ? src.laneSeparators : {};
    const pf = src.playfield && typeof src.playfield === 'object' ? src.playfield : {};
    const tint = src.laneTint && typeof src.laneTint === 'object' ? src.laneTint : {};
    const jc = src.judgementColors && typeof src.judgementColors === 'object' ? src.judgementColors : {};
    const judgementColors = {};
    for (const name of JUDGEMENT_NAMES) {
      judgementColors[name] = color(jc[name], DEFAULT_JUDGEMENT_COLORS[name]);
    }
    return {
      name: typeof src.name === 'string' && src.name.trim()
        ? src.name.trim().slice(0, 60) : base.name,
      basePreset: baseId,
      laneColors4: colorList(src.laneColors4, base.laneColors4),
      laneColors7: colorList(src.laneColors7, base.laneColors7),
      receptorFollowLane: bool(src.receptorFollowLane, base.receptorFollowLane),
      receptorColors4: colorList(src.receptorColors4, base.receptorColors4),
      receptorColors7: colorList(src.receptorColors7, base.receptorColors7),
      noteShape: oneOf(src.noteShape, NOTE_SHAPES, base.noteShape),
      receptorStyle: oneOf(src.receptorStyle, RECEPTOR_STYLES, base.receptorStyle),
      receptorSize: num(src.receptorSize, base.receptorSize, 0.6, 1.8),
      judgementLine: {
        show: bool(jl.show, base.judgementLine.show),
        style: oneOf(jl.style, JUDGEMENT_LINE_STYLES, base.judgementLine.style),
        color: color(jl.color, base.judgementLine.color),
        opacity: num(jl.opacity, base.judgementLine.opacity, 0, 1)
      },
      laneSeparators: {
        show: bool(sep.show, base.laneSeparators.show),
        color: color(sep.color, base.laneSeparators.color),
        opacity: num(sep.opacity, base.laneSeparators.opacity, 0, 1)
      },
      playfield: {
        color: color(pf.color, base.playfield.color),
        opacity: num(pf.opacity, base.playfield.opacity, 0, 1)
      },
      laneTint: {
        alternate: bool(tint.alternate, base.laneTint.alternate),
        color: color(tint.color, base.laneTint.color),
        opacity: num(tint.opacity, base.laneTint.opacity, 0, 0.6)
      },
      judgementColors,
      comboColor: color(src.comboColor, base.comboColor),
      hitEffect: oneOf(src.hitEffect, HIT_EFFECTS, base.hitEffect),
      hitEffectColorMode: oneOf(src.hitEffectColorMode, ['lane', 'fixed'], base.hitEffectColorMode),
      hitEffectColor: color(src.hitEffectColor, base.hitEffectColor),
      images: sanitizeImages(src.images)
    };
  }

  /* True only for an untouched pre-v1.7 Seoul Neon default skin
   * (explicit old values, Seoul colours, no custom images), so the
   * settings migration can move it to the v1.7 A2 default look
   * once while leaving every customized skin exactly as saved. */
  function isLegacySeoulDefault(input) {
    if (!input || typeof input !== 'object') return false;
    if (input.basePreset && input.basePreset !== 'seoul-neon') return false;
    const s = sanitizeSkin(input, 'seoul-neon');
    const seoul = PRESETS['seoul-neon'].laneColors7;
    const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    return sameList(s.laneColors7, seoul) && sameList(s.laneColors4, seoul.slice(0, 4)) &&
      s.receptorFollowLane === true &&
      s.noteShape === 'rounded' && s.receptorStyle === 'outline' &&
      s.receptorSize === 1 &&
      s.playfield.opacity === 0 &&
      s.judgementLine.show === false &&
      s.laneTint.opacity === 0.045 &&
      s.laneSeparators.opacity === 0.10 &&
      s.hitEffect === 'burst' && s.hitEffectColorMode === 'lane' &&
      skinImageBytes(s) === 0;
  }

  function cloneSkin(skin) {
    return JSON.parse(JSON.stringify(sanitizeSkin(skin)));
  }

  /* Saved custom skins: [{id, skin}] with unique ids, capped count. */
  function sanitizeCustomSkins(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of v) {
      if (out.length >= MAX_CUSTOM_SKINS) break;
      if (!entry || typeof entry !== 'object') continue;
      const id = typeof entry.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(entry.id)
        ? entry.id : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, skin: sanitizeSkin(entry.skin) });
    }
    return out;
  }

  /* Lane color mapping: 4K uses laneColors4[0..3], 7K uses
   * laneColors7[0..6] — by lane index within the active key mode. */
  function laneColor(skin, keys, lane) {
    const list = keys === 7 ? skin.laneColors7 : skin.laneColors4;
    return list[clamp(lane | 0, 0, list.length - 1)];
  }
  function receptorColor(skin, keys, lane) {
    if (skin.receptorFollowLane) return laneColor(skin, keys, lane);
    const list = keys === 7 ? skin.receptorColors7 : skin.receptorColors4;
    return list[clamp(lane | 0, 0, list.length - 1)];
  }
  function judgementColor(skin, name) {
    return (skin.judgementColors && skin.judgementColors[name]) ||
      DEFAULT_JUDGEMENT_COLORS[name] || '#ffffff';
  }
  function hitEffectColor(skin, keys, lane) {
    return skin.hitEffectColorMode === 'fixed'
      ? skin.hitEffectColor : laneColor(skin, keys, lane);
  }

  /* Image for an element in a lane: per-lane override wins for tap
   * notes and receptors, then the all-lanes image, else null. */
  function imageFor(skin, slot, lane) {
    const images = skin.images || emptyImages();
    if (slot === 'tap' && lane != null && images.tapByLane[lane]) return images.tapByLane[lane];
    if (slot === 'receptor' && lane != null && images.receptorByLane[lane]) {
      return images.receptorByLane[lane];
    }
    return images[slot] || null;
  }

  function skinImageBytes(skin) {
    let total = 0;
    const images = (skin && skin.images) || emptyImages();
    const all = IMAGE_SLOTS.map(s => images[s])
      .concat(images.tapByLane, images.receptorByLane);
    for (const img of all) {
      if (img) total += Math.floor(img.dataUrl.length * 3 / 4);
    }
    return total;
  }

  /* Shareable export: JSON text, images embedded base64. Throws with
   * a friendly message if the result would exceed the size cap. */
  function exportSkin(skin) {
    const clean = sanitizeSkin(skin);
    const text = JSON.stringify({
      format: SKIN_FORMAT, version: SKIN_FORMAT_VERSION, skin: clean
    }, null, 2);
    if (text.length > MAX_SKIN_EXPORT_BYTES) {
      throw new Error('Skin is too large to export (' +
        Math.round(text.length / 1048576) + ' MB, limit ' +
        Math.round(MAX_SKIN_EXPORT_BYTES / 1048576) +
        ' MB). Remove or shrink some custom images.');
    }
    return text;
  }

  /* Parse an exported skin file. Accepts the wrapped format or a bare
   * skin object. Throws friendly errors; returns a sanitized skin. */
  function importSkin(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Skin file is empty.');
    if (text.length > MAX_SKIN_EXPORT_BYTES) {
      throw new Error('Skin file is too large (limit ' +
        Math.round(MAX_SKIN_EXPORT_BYTES / 1048576) + ' MB).');
    }
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('Skin file is not valid JSON.'); }
    if (!parsed || typeof parsed !== 'object') throw new Error('Skin file is not a skin.');
    if (parsed.format && parsed.format !== SKIN_FORMAT) {
      throw new Error('That file is not a Bias Beat skin.');
    }
    const raw = parsed.format === SKIN_FORMAT ? parsed.skin : parsed;
    if (!raw || typeof raw !== 'object') throw new Error('Skin file has no skin data.');
    return sanitizeSkin(raw);
  }

  function skinFileName(skin) {
    const base = String((skin && skin.name) || 'skin')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'skin';
    return base + '.biasbeat-skin.json';
  }

  /* #rrggbb + alpha -> rgba() string for canvas fills. */
  const rgbaCache = new Map();
  function hexToRgba(hex, alpha) {
    const key = hex + '|' + alpha;
    const hit = rgbaCache.get(key);
    if (hit) return hit;
    const c = normalizeColor(hex) || '#ffffff';
    const r = parseInt(c.slice(1, 3), 16);
    const g = parseInt(c.slice(3, 5), 16);
    const b = parseInt(c.slice(5, 7), 16);
    const out = 'rgba(' + r + ',' + g + ',' + b + ',' + clamp(Number(alpha) || 0, 0, 1) + ')';
    if (rgbaCache.size > 512) rgbaCache.clear();
    rgbaCache.set(key, out);
    return out;
  }

  return {
    SKIN_FORMAT, SKIN_FORMAT_VERSION,
    MAX_IMAGE_BYTES, MAX_SKIN_EXPORT_BYTES, MAX_CUSTOM_SKINS,
    NOTE_SHAPES, RECEPTOR_STYLES, JUDGEMENT_LINE_STYLES, HIT_EFFECTS,
    IMAGE_SLOTS, JUDGEMENT_NAMES, DEFAULT_JUDGEMENT_COLORS,
    PRESETS, PRESET_IDS,
    normalizeColor, presetSkin, sanitizeSkin, sanitizeCustomSkins, isLegacySeoulDefault,
    sanitizeImage, cloneSkin, emptyImages,
    laneColor, receptorColor, judgementColor, hitEffectColor, imageFor,
    skinImageBytes, exportSkin, importSkin, skinFileName, hexToRgba
  };
});
