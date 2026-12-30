# Creating skins & custom hit sounds for Bias Beat

Everything you need to make your own gameplay skin or hit sound.
No coding required — skins are made in **Settings → Skin studio**,
and a custom hit sound is imported in **Settings → Audio**.

## Hit sounds

Bias Beat has **two built-in hit sounds** (Settings → Audio):
**Stream Pop** (the default soft rounded pop) and **Creamy
Keyboard** — one real creamy keyboard keystroke (NK Cream linear
switch, originally recorded by Ryan for
[Mechvibes](https://mechvibes.com); MIT License, Copyright (c)
2021 Hai Nguyen — keyboard sounds from Mechvibes). Picking one
previews it; your choice is saved. Within either style the same
sound plays for tap notes and sliders/holds (initial press and
release only — no ticking while held; tail slightly softer). Or import your own:

1. Open **Settings → Audio → Import custom hit sound…**
2. Pick your audio file. It is previewed immediately and replaces
   the selected built-in everywhere: gameplay taps, hold heads/tails,
   and the editor placement preview.
3. **Remove custom** goes back to your selected built-in. Your file is stored
   in your settings, so it survives updates and settings export.

### Custom hit sound requirements

| Requirement | Value |
| --- | --- |
| Formats | `.wav` (recommended), `.mp3`, `.ogg`, `.m4a` |
| Max file size | 2 MB |
| Length | 30–150 ms recommended (longer sounds smear dense streams) |
| Sample rate | 44.1 kHz or 48 kHz, 16-bit WAV is ideal |
| Channels | Mono or stereo |
| Leading silence | **None** — trim the start so the attack is the very first samples; even 10 ms of silence makes hits feel late |
| Loudness | Peak around −6 to −3 dBFS; avoid clipping. Use the in-game hit-sound volume slider to balance it |
| File name | Anything, e.g. `my-pop.wav` |

Tips: a short, bright transient reads best over music. Test with
**▶ Test hit sound** in Settings → Audio — it plays a stream plus a
chord so you can hear how it holds up at gameplay density. Only use
sounds you made or have the rights to share.

## Skins

A skin controls the gameplay "hit screen": lane colours (separate
4K and 7K sets), note shape, receptors, playfield, judgement/combo
colours, hit effects, and optional custom PNG images per element.

### Making and sharing a skin

1. **Settings → Skin studio**: start from a preset, tweak colours /
   shapes / images — the live preview updates instantly.
2. Name it and **💾 Save skin** (up to 50 saved skins).
3. **Export…** writes a shareable `your-skin.biasbeat-skin.json`
   file (images embedded). Send that one file to anyone.
4. To use someone else's skin: **Settings → Skin studio → Import…**
   and pick their `.biasbeat-skin.json`.

### Custom images

Images are optional; any slot you leave empty uses the drawn shape
in your lane colours. Slots: **tap note**, **hold head**, **hold
body**, **hold tail**, **receptor**. Tap notes and receptors can
also be set **per lane** (7 images each) — a per-lane image wins
over the all-lanes one.

| Requirement | Value |
| --- | --- |
| Format | PNG only, transparency strongly recommended |
| Max dimensions | 1024 × 1024 px |
| Max file size | 2 MB per image |
| Whole exported skin | 10 MB max |
| File name | Anything, e.g. `note.png` (the name is kept for display only) |

Images are **stretched to the lane**, so design at the aspect ratio
they will be drawn at, with the artwork filling the frame (no
transparent padding, or notes will look smaller than their hitbox):

| Slot | Drawn as | Recommended source size |
| --- | --- | --- |
| Tap note / hold head / hold tail | Wide bar across the lane | 512 × 128 px (4:1) |
| Receptor | Wide bar across the lane | 512 × 128 px (4:1) |
| Hold body | Vertical bar, 72% of lane width, stretched to the hold's length | 256 × 512 px, seamless vertically (it stretches, it does not tile) |

Because lane width and note size are player settings, exact pixel
sizes vary — the aspect ratios above are what matter. Keep edges
crisp and contrast high: notes must stay readable at speed over a
dimmed background photo.

### Colours and options

- Colours are hex: `#rgb` or `#rrggbb` (e.g. `#ff4fa3`).
- Lane colours: 4 colours for 4K, 7 for 7K, left to right.
  Receptors follow lane colours unless you turn that off.
- Note shapes: `rounded`, `bar`, `circle`, `diamond`, `arrow`.
- Receptor styles: `outline`, `filled`, `ring`, `bar`;
  receptor size 0.6–1.8×.
- Judgement line: `solid`, `glow` or `dashed`, with colour/opacity.
- Playfield colour/opacity, alternating lane tint (opacity ≤ 0.6),
  lane separators.
- Judgement colours for Marvelous/Perfect/Great/Good/Bad/Miss,
  combo colour, hit effect `burst` / `ring` / `flash` / `off`.

### Skin file format (for hand-editing)

An exported skin is JSON. You can hand-edit it; anything invalid
falls back to the base preset instead of breaking the game.

```json
{
  "format": "biasbeat-skin",
  "version": 1,
  "skin": {
    "name": "My Skin",
    "basePreset": "seoul-neon",
    "laneColors4": ["#ff4fa3", "#7c5cff", "#ffd166", "#38b6ff"],
    "laneColors7": ["#ff4fa3", "#7c5cff", "#ffd166", "#38b6ff",
                    "#2ee6a8", "#ff7ab6", "#b388ff"],
    "noteShape": "rounded",
    "receptorStyle": "outline",
    "receptorSize": 1,
    "hitEffect": "burst",
    "images": {
      "tap": { "name": "note.png", "dataUrl": "data:image/png;base64,…" },
      "holdHead": null, "holdBody": null, "holdTail": null,
      "receptor": null,
      "tapByLane": [null, null, null, null, null, null, null],
      "receptorByLane": [null, null, null, null, null, null, null]
    }
  }
}
```

`basePreset` is one of the built-in preset ids (`seoul-neon`,
`lightstick`, `comeback-red`, `mint-stage`, `violet-encore`,
`sky-pop`, `mono-ink`, `mania-classic`, `tournament-dark`,
`pastel-pop`) and supplies defaults for any field you omit.
A bare skin object (without the `format`/`version` wrapper) also
imports. Skin name max 60 characters.

Please only share skins using artwork you made or have permission
to redistribute — don't bundle other games' or skins' assets.
