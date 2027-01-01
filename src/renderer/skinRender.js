/* Skin rendering (v1.4, v1.7 A2 default look): shared canvas drawing for notes, hold
 * bodies and receptors, used by gameplay, the settings live preview
 * and the map editor so a custom skin looks the same everywhere.
 * Custom PNG images are decoded once and cached by data URL —
 * never per frame. Shape sprites are drawn directly (cheap paths);
 * glow uses shadowBlur only when effects allow it. */
(function () {
  'use strict';
  const skinCore = window.BF.skin;

  const imageCache = new Map(); // dataUrl -> {img, ready}
  /* Note sprites (v1.7.2): dense charts lagged with on-screen note
   * count — every visible note/hold head/tail was 2-3 canvas paths
   * per frame at 1.45x size. Pre-render each (shape,color,size)
   * once at 2x and blit with drawImage. */
  const spriteCache = new Map();
  function noteSprite(skin, color, w, h, glow, highlight) {
    const key = [skin.noteShape, color, Math.round(w), Math.round(h),
      glow ? 1 : 0, highlight === false ? 0 : 1].join('|');
    let spr = spriteCache.get(key);
    if (spr) return spr;
    const pad = glow ? 4 : 1;
    const scale = 2;
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((w + pad * 2) * scale);
    cv.height = Math.ceil((h + pad * 2) * scale);
    const c = cv.getContext('2d');
    c.setTransform(scale, 0, 0, scale, 0, 0);
    const x = pad, y = pad + h / 2;
    if (glow) {
      c.fillStyle = skinCore.hexToRgba(color, 0.30);
      shapePath(c, skin.noteShape, x - 3, y - h / 2 - 3, w + 6, h + 6);
      c.fill();
    }
    c.fillStyle = color;
    shapePath(c, skin.noteShape, x, y - h / 2, w, h);
    c.fill();
    if (highlight !== false) {
      if (skin.noteShape === 'rounded') {
        c.fillStyle = 'rgba(255,255,255,0.55)';
        roundRectPath(c, x + 6, y - h / 2 + 3, w - 12, Math.max(3, h * 0.22), 3);
        c.fill();
      } else if (skin.noteShape !== 'bar') {
        c.fillStyle = 'rgba(255,255,255,0.35)';
        shapePath(c, skin.noteShape, x + w * 0.18, y - h * 0.34, w * 0.64, h * 0.34);
        c.fill();
      }
    }
    spr = { cv, pad, w: w + pad * 2, h: h + pad * 2 };
    if (spriteCache.size > 256) spriteCache.clear();
    spriteCache.set(key, spr);
    return spr;
  }
  let onImageReady = null;
  function setOnImageReady(cb) { onImageReady = cb; }

  function getImage(entry) {
    if (!entry || !entry.dataUrl) return null;
    let rec = imageCache.get(entry.dataUrl);
    if (!rec) {
      const img = new Image();
      rec = { img, ready: false };
      img.onload = () => { rec.ready = true; if (onImageReady) onImageReady(); };
      img.onerror = () => { rec.ready = false; rec.failed = true; };
      img.src = entry.dataUrl;
      imageCache.set(entry.dataUrl, rec);
      // Bound the cache; skins hold at most a handful of images.
      if (imageCache.size > 64) {
        const first = imageCache.keys().next().value;
        if (first !== entry.dataUrl) imageCache.delete(first);
      }
    }
    return rec.ready ? rec.img : null;
  }
  /* Kick off decoding for every image in a skin (on apply/import). */
  function preloadSkinImages(skin) {
    const images = (skin && skin.images) || {};
    const all = skinCore.IMAGE_SLOTS.map(s => images[s])
      .concat(images.tapByLane || [], images.receptorByLane || []);
    for (const entry of all) if (entry) getImage(entry);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function shapePath(ctx, shape, x, y, w, h) {
    const cx = x + w / 2, cy = y + h / 2;
    if (shape === 'bar') {
      const bh = Math.max(4, h * 0.58); // thicker bar (Clifton: notes larger)
      roundRectPath(ctx, x, cy - bh / 2, w, bh, bh / 2);
    } else if (shape === 'circle') {
      const rx = Math.min(w / 2, h * 1.05);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, h / 2, 0, 0, Math.PI * 2);
    } else if (shape === 'diamond') {
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.lineTo(x + w, cy);
      ctx.lineTo(cx, y + h);
      ctx.lineTo(x, cy);
      ctx.closePath();
    } else if (shape === 'arrow') {
      // Downward chevron/arrowhead pointing at the receptor.
      const notch = h * 0.38;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(cx, y + notch);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h - notch);
      ctx.lineTo(cx, y + h);
      ctx.lineTo(x, y + h - notch);
      ctx.closePath();
    } else { // rounded: v1.7 wide pill bar (A2 playfield default)
      roundRectPath(ctx, x, y, w, h, h / 2);
    }
  }

  /* Draw one note head/tail/tap. opts: {x, y (center), w, h, color,
   * lane, slot: 'tap'|'holdHead'|'holdTail', glow, alpha, highlight}
   * A custom image for the slot (per-lane first) replaces the shape. */
  function drawNote(ctx, skin, opts) {
    const { x, y, w, h, color, lane, slot } = opts;
    const img = getImage(skinCore.imageFor(skin, slot || 'tap', lane));
    if (img || opts.alpha != null) {
      ctx.save();
      if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
      if (img) ctx.drawImage(img, x, y - h / 2, w, h);
      else { ctx.fillStyle = color; shapePath(ctx, skin.noteShape, x, y - h / 2, w, h); ctx.fill(); }
      ctx.restore();
      return;
    }
    const spr = noteSprite(skin, color, w, h, !!opts.glow, opts.highlight);
    ctx.drawImage(spr.cv, x - spr.pad, y - h / 2 - spr.pad, spr.w, spr.h);
  }

  /* Hold body between tailY (top) and headY (bottom), centered in
   * the lane. Custom image stretches; otherwise a translucent bar
   * in the lane color (brighter while holding). */
  function drawHoldBody(ctx, skin, opts) {
    const { x, w, topY, bottomY, color, holding, broken } = opts;
    const height = Math.max(0, bottomY - topY);
    if (height <= 0) return;
    const img = broken ? null : getImage(skinCore.imageFor(skin, 'holdBody', opts.lane));
    if (img) {
      ctx.save();
      ctx.globalAlpha = holding ? 1 : 0.8;
      const bw = Math.min(0.92, 0.5 + 0.2 * (opts.noteSize || 1)); ctx.drawImage(img, x + w * (1 - bw) / 2, topY, w * bw, height);
      ctx.restore();
      return;
    }
    // Plain rect, not a rounded path: bodies are the largest
    // fills on screen in slider-dense charts and their ends sit
    // under the head/tail sprites anyway.
    const bw = Math.min(0.92, 0.5 + 0.2 * (opts.noteSize || 1));
    ctx.fillStyle = skinCore.hexToRgba(color, holding ? 0.85 : 0.52);
    ctx.fillRect(x + w * (1 - bw) / 2, topY, w * bw, height);
    if (holding) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x + w * (1 - bw) / 2 + 4, topY, 5, height);
    }
  }

  /* Receptor at lane x, center y. opts: {x, y, w, h, color, lane,
   * down, pulse (0..1 count-in/hit pulse)} */
  const receptorCache = new Map();
  function drawReceptor(ctx, skin, opts) {
    const { x, y, w, color, lane, down } = opts;
    const h = opts.h * (skin.receptorSize || 1);
    const img = getImage(skinCore.imageFor(skin, 'receptor', lane));
    if (opts.pulse > 0) {
      ctx.save();
      ctx.strokeStyle = skinCore.hexToRgba(color, 0.55 * opts.pulse);
      ctx.lineWidth = 3;
      const grow = (1 - opts.pulse) * 10;
      roundRectPath(ctx, x - grow, y - h / 2 - grow, w + grow * 2, h + grow * 2, 12);
      ctx.stroke();
      ctx.restore();
    }
    if (!img) {
      // Sprite-cached receptor (up/down per style/color/size):
      // 4-7 multi-stroke paths per frame become blits.
      const key = [skin.receptorStyle, skin.noteShape, color,
        Math.round(w), Math.round(h), down ? 1 : 0].join('|');
      let spr = receptorCache.get(key);
      if (!spr) {
        const pad = 6, scale = 2;
        const cv = document.createElement('canvas');
        cv.width = Math.ceil((w + pad * 2) * scale);
        cv.height = Math.ceil((h + pad * 2) * scale);
        const c = cv.getContext('2d');
        c.setTransform(scale, 0, 0, scale, 0, 0);
        drawReceptorShape(c, skin, { x: pad, y: pad + h / 2, w, h, color, down });
        spr = { cv, pad, w: w + pad * 2, h: h + pad * 2 };
        if (receptorCache.size > 128) receptorCache.clear();
        receptorCache.set(key, spr);
      }
      ctx.drawImage(spr.cv, x - spr.pad, y - h / 2 - spr.pad, spr.w, spr.h);
      return;
    }
    ctx.save();
    if (img) {
      if (down) { ctx.fillStyle = skinCore.hexToRgba(color, 0.35); roundRectPath(ctx, x - 3, y - h / 2 - 3, w + 6, h + 6, 12); ctx.fill(); }
      ctx.drawImage(img, x, y - h / 2, w, h);
      ctx.restore();
      return;
    }
    ctx.restore();
  }
  function drawReceptorShape(ctx, skin, opts) {
    const { x, y, w, h, color, down } = opts;
    ctx.save();
    const style = skin.receptorStyle;
    if (style === 'ring') {
      ctx.strokeStyle = color;
      ctx.lineWidth = down ? 5 : 3;
      ctx.fillStyle = down ? skinCore.hexToRgba(color, 0.4) : 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y, Math.min(w / 2, h * 1.05), h / 2, 0, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    } else if (style === 'bar') {
      // Bar Receptor: same rounded-bar silhouette as a single
      // note (noteShape 'bar' is h*0.58 tall), outline + soft
      // inner glow, fills on press. No oval, no outer box.
      const bh = Math.max(6, h * 0.58); // match thicker bar note
      ctx.fillStyle = down ? color : skinCore.hexToRgba(color, 0.16);
      roundRectPath(ctx, x, y - bh / 2, w, bh, bh / 2);
      ctx.fill();
      ctx.strokeStyle = skinCore.hexToRgba(color, down ? 0.45 : 0.28);
      ctx.lineWidth = down ? 7 : 5;
      roundRectPath(ctx, x, y - bh / 2, w, bh, bh / 2);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = down ? 3.5 : 2.5;
      roundRectPath(ctx, x, y - bh / 2, w, bh, bh / 2);
      ctx.stroke();
      if (down) {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        roundRectPath(ctx, x + 5, y - bh / 2 + 2.5, w - 10, 3, 1.5);
        ctx.fill();
      }
    } else if (style === 'diamond') {
      // Diamond Gate: holo diamond outline matching diamond
      // singles / diamond hold heads; fills on press.
      const dw = Math.min(w * 0.62, h * 1.7), dh = h * 1.05;
      const cx = x + w / 2;
      const path = () => {
        ctx.beginPath();
        ctx.moveTo(cx, y - dh / 2);
        ctx.lineTo(cx + dw / 2, y);
        ctx.lineTo(cx, y + dh / 2);
        ctx.lineTo(cx - dw / 2, y);
        ctx.closePath();
      };
      ctx.fillStyle = down ? color : skinCore.hexToRgba(color, 0.16);
      path(); ctx.fill();
      ctx.strokeStyle = skinCore.hexToRgba(color, down ? 0.45 : 0.28);
      ctx.lineWidth = down ? 7 : 5;
      path(); ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = down ? 3.5 : 2.5;
      path(); ctx.stroke();
      ctx.fillStyle = down ? 'rgba(255,255,255,0.9)' : skinCore.hexToRgba(color, 0.8);
      ctx.beginPath(); ctx.arc(cx, y, 2.4, 0, Math.PI * 2); ctx.fill();
    } else if (style === 'filled') {
      ctx.fillStyle = down ? color : skinCore.hexToRgba(color, 0.45);
      shapePath(ctx, skin.noteShape, x, y - h / 2, w, h);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = down ? 3 : 1.5;
      shapePath(ctx, skin.noteShape, x, y - h / 2, w, h);
      ctx.stroke();
    } else { // outline: v1.7 glowing pill receptor (A2 default).
      // Glow is a wide translucent under-stroke, not shadowBlur,
      // so 240-360 FPS gameplay pays no blur cost per receptor.
      const r = h / 2;
      ctx.fillStyle = down ? skinCore.hexToRgba(color, 0.42) : 'rgba(5,3,16,0.55)';
      roundRectPath(ctx, x, y - h / 2, w, h, r);
      ctx.fill();
      ctx.strokeStyle = skinCore.hexToRgba(color, down ? 0.55 : 0.32);
      ctx.lineWidth = down ? 8 : 6;
      roundRectPath(ctx, x, y - h / 2, w, h, r);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = down ? 3.5 : 2.5;
      roundRectPath(ctx, x, y - h / 2, w, h, r);
      ctx.stroke();
      if (down) {
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.2;
        roundRectPath(ctx, x + 3, y - h / 2 + 3, w - 6, h - 6, Math.max(2, r - 3));
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  window.BF = window.BF || {};
  window.BF.skinRender = {
    drawNote, drawHoldBody, drawReceptor,
    getImage, preloadSkinImages, setOnImageReady, roundRectPath
  };
})();
