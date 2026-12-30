# Changelog

## Unreleased (pending test)

<!-- Batch pending changes here (see RELEASES.md). Clifton tests a
     private build first; this section becomes the next release's
     notes only when he asks to publish. -->

- Leaderboard: sign in with your Beatmap Library account in Settings → General (token stored encrypted via OS safe storage, never in settings/data exports; guests can view boards). Standard plays (1.00x, no Mirror/Random) submit your best score per map+difficulty in the background with a persistent retry queue (cold-start tolerant); results show your rank (#x of y) + top 10 with your row highlighted, and song select shows a compact top-5 board for the selected difficulty. Maps not in the library simply show no board.
- Hit sound simplified to Stream Pop only: all other built-in styles removed (saved picker choices migrate to Stream Pop), and sliders/holds now use the same Stream Pop as tap notes — head full, ticks quiet, tail slightly softer — instead of the old hold-release tick. Optional custom hit-sound file import in Settings → Audio (.wav/.mp3/.ogg/.m4a, max 2 MB) replaces Stream Pop everywhere including editor preview. New docs/SKINS-AND-HITSOUNDS.md covers skin + hit-sound creation requirements, linked from README and Settings.
- Shorts settings layout (admin): portrait Settings no longer clips — bias dropdown/input are full-width with proper ellipsis (shorter "Auto — best stage" label), tabs wrap in minmax(0,1fr) columns, panels/rows/buttons can't overflow, and narrow portrait (fit-to-screen/phone) reflows to 2-column tabs with stacked full-width controls. Landscape unchanged.
- Shorts scrolling (admin): portrait binder/settings/editor/results scroll again — the ≤1020px landscape media query had set the binder overflow:visible inside the overflow:hidden stage; now explicit overflow-y:auto + touch pan-y, wheel over the lobby detail forwards to the binder, and mouse drag scrolls portrait containers (gameplay touch lanes untouched).
- Shorts gameplay centring (admin): portrait playfield is centred on the frame (lane centre = frame centre, was shifted against the action rail) and vertically balanced inside the safe clear zone — field box spans below the header zone to above the caption zone, receptors/labels/hit-error stay clear of platform UI, HUD/health align to the centred field. Lobby, landscape and timing unchanged.
- Shorts / portrait mode (9:16) — **ADMIN-ONLY, never release to public** (Clifton, 2026-12-26): gated by build-time `ADMIN_BUILD` flag (false in public builds, stamped true only by admin workflow) + Admin test channel on; public builds hide the toggle/card, ignore/reset persisted state, and disable portrait layout/touch lanes. Remove this bullet from public release notes when publishing.
- Shorts details (admin): 📱 Shorts nav toggle + Settings → Graphics card resize the window to native 1080×1920 (or tallest 9:16 that fits) with a designed portrait layout for lobby/detail, gameplay, editor, settings and results — large type, thumb-sized touch lanes (multi-touch, holds included), and TikTok/Reels/Shorts safe areas (caption zone + action rail kept clear, receptors above them) so window captures need no crop/letterbox/upscale. Persisted across launches; one tap exits back to the previous landscape window. Portrait layout also auto-applies on any portrait viewport (mobile groundwork).
- Album-open PLAY transition slowed to ~900ms (was 420ms — way too fast): cover lifts, holds readable, cracks open, then flips past the spine; ~600ms gentler flip under Reduce motion. Game/countdown still start underneath, no sync delay.
- Lobby images fix: returning from gameplay no longer shows gradient placeholders — cache-warm covers were dropped while cards were still detached; cached art now applies synchronously at first paint, binder cards use pinned downscaled thumbnails, cover loads dedupe, and gameplay hands its decoded background to the lobby cache.
- Preview speed: the preview cache keeps only the 15s highlight clip (~5MB) instead of full decoded songs (~63MB each, which evicted each other under the old cap), so a dozen sets stay cached; hover preloads a card's clip before the click, neighbors preload sooner/wider, gameplay seeds the clip cache, and the preview bar shows instant loading feedback on a cold decode.
- Album-open PLAY transition actually plays: it was silently gated off by Reduce motion (on in Clifton's settings) — now it always runs, gentler/shorter under Reduce motion, with reliable restart and synchronous cover art.

- Pro Product buttons (Linear/Stripe direction): 10–14px radius, one solid coral-pink primary, quiet bordered secondaries, ghost Delete, optically centred icon+label text at consistent heights, segmented ✓ mod toggles (no checkbox squares), hover lift / press scale 0.98 / focus ring animations across detail, nav, filters, settings, editor and results (transform/opacity only; off with Effects: Off or Reduce motion).
- Album-open PLAY transition: pressing PLAY flips the photocard cover open like an album (~420ms, transform/opacity only) over the playfield while countdown/audio already run underneath; skipped instantly under Reduce motion or Effects: Off.
- Favourites + bias pick: ♥ toggle on song cards/detail (or press F), persisted, with ♥ Favourites / ♥ Bias artist filters and a Favourites-first sort; pick your bias group/artist in the Settings rail (from your binder artists or custom text, Auto = highest-scoring stage as before) or from a song's detail — their songs get the ♥ Bias pick badge, profile shows the pick + favourite count, and Daily Spotlight prefers favourites, then bias songs.
- Admin test channel: Settings → General toggle (default off) auto-updates Clifton's install to prerelease test builds (`<next-patch>-beta.<run>`); players stay on stable, turning it off returns a test install to stable.
- Chart generator: Supersonic calibration (contrast/eighth-groove/motif/onset targets, sparse intro/bridge, bright same-hold-set mode, nested-tier seeding). Tooling only; no game change.

## v1.7.0 — 2026-12-26

- **Photocard Stage redesign (A3 menus).** Stage select is now a
  photocard hero (your map's real background photo in a white
  photocard frame, stacked cards behind, ♥ Bias pick badge) beside
  Now on Stage, with a photocard-binder song list (selected card
  flips white), Daily Spotlight tile, fanchant ticker, lightstick
  ocean, spotlight beams, pill nav with Library, and a profile card
  with your real level / S-rank count / bias artist. The UI tint
  follows the selected song's album colour (extracted from its
  background, smoothly lerped). Settings get a left rail, pill
  hit-sound picker (tap to preview; Stream Pop still default) and
  big volume sliders. Results are an encore screen: grade medallion,
  personal-best pill, judgement bars and a best-stage photocard.
  Photocard slide/flip, ticker scroll and preview EQ bars are fluid
  motion, all disabled by Reduce motion / prefers-reduced-motion.
- **A2 playfield is the default skin.** Wide rounded bar notes,
  glowing outline receptors, dark lane field and a pink judgement
  glow line in Seoul Neon colours. The editor chart area renders
  through the exact same skin pipeline as gameplay (same note
  shapes, colours, receptors and key labels on the playhead), with
  section seek chips and a Timing & flow summary. An untouched
  pre-v1.7 Seoul Neon default migrates once; every customized or
  saved skin is kept exactly as-is and still overrides the default.
- Gameplay HUD stays regular (score/accuracy top-right, title
  top-left, plain health/progress), FPS pacing, judgement/combo
  behaviour and the no-stale-background fix are unchanged. Search,
  filters, sort, mods, preview, keyboard nav, Alt+scroll volume,
  imports and auto-update all work as before.

## v1.6.2 — 2026-12-26

- **Stream Pop is the new default hit sound** (Clifton's pick
  from the v1.6.1 picker). New installs start on it; existing
  saves still on the old Pro Click default move to Stream Pop
  once. Any other style you deliberately picked is kept, and
  re-selecting Pro Click in Settings → Audio sticks.

## v1.6.1 — 2026-12-26

Editor friction fixes from the live XOXZ mapping demo, osu!-style
volume, and a researched hit-sound picker:

- **Auto-detect finds BPM + first beat together** — no typing the
  BPM first. A low-frequency kick envelope now witnesses the
  downbeat: if broadband detection locks half a beat off (the
  XOXZ offbeat-808 bug, 333ms vs true 20ms) the guard flips it,
  and when beat vs offbeat is genuinely ambiguous it warns and
  offers the new **⇋ Flip half beat** button instead of silently
  landing offbeat. Validated on 8 real songs at 44.1kHz: every
  phase within 9ms, every BPM correct (What is Love? reads as
  85 half-time, noted in the toast). Confidence + margin shown.
- **Timeline scrub bar** under the editor canvas (whole song),
  **Go to** seek box (`83`, `83.5`, `1:23.4`), and clicking /
  dragging the waveform strip now seeks (Alt+drag still shifts
  the grid, as does dragging the gold ◆).
- **Test play from the playhead**, from the selection start, or
  from the beginning — quitting returns to the editor at exactly
  that spot. Notes before the start are skipped, not missed.
- **Zoom presets** (1/2/4 bars in view) and a log-scale zoom
  slider that no longer overshoots to minimum.
- **Sticky Test play / Save bar** at the top of the editor
  sidebar — no more scrolling to the bottom.
- **Filename metadata**: `IVE_-_XOXZ__SPOTISAVER.mp3` now parses
  to artist IVE, title XOXZ (downloader junk stripped).
- **osu!-style volume**: Alt+scroll = master on every screen;
  volume popup with Master/Music/Hit-sound rows (hover + scroll
  per channel); Alt+←/→ selects effect/music channel, Alt+↑/↓
  adjusts it in 5% steps. `[ ]` and `; '` unchanged.
- **8 new hit-sound styles** researched from the osu!/mania skin
  families players copy — Sharp Tick (WhiteCat/Phosphor),
  Aesthetic Punch (Redon Aesthetic), Stream Pop, Hand Clap,
  Deep Thock (taiko Don), Rimshot Stick (taiko Kat), Glass
  Chime (HueShift Glow), Argon Polish (osu!lazer Argon) — all
  original synthesis, judgement-brightness variants, hold tick,
  descriptions in Settings → Audio. Pro Click stays default.
- **3 mania-inspired skin presets**: Mania Classic, Tournament
  Dark, Pastel Pop (original colours, readability-first).

## v1.4.10 — 2026-12-25

- **New default hit sound: Pro Click**, modelled on the measured
  character of BTMC's FREEDOM DiVE osu! skin hitsound (hitsounds
  by Kazu; analysed, not copied — original synthesis): a loud,
  narrowband resonant click with ~97% of its energy in 1–3 kHz
  around a ~2.2 kHz fundamental, peak within half a millisecond,
  and a ~120 ms ring, with almost no low end. All the energy sits
  where ears are most sensitive, so it reads clearly over music
  without muddying streams. Brighter on Marvelous/Perfect, soft
  tick on hold releases, shimmer every 100 combo, Bad/Miss thud
  unchanged. Neon Snap, Classic ping, Soft bell, Click and Off
  remain in Settings → Audio; previous defaults move to Pro Click
  once, deliberate choices are kept.

## v1.4.9 — 2026-12-25

- **New default hit sound: Neon Snap.** The old Classic ping was a
  quiet sine blip that got lost under the music. Neon Snap is an
  original layered synth voice built the way osu!/osu!mania
  hitsounds are meant to work — timing feedback first: a
  sub-millisecond noise transient lands exactly with the keypress
  (no leading delay), a band-passed snap and pitch-dropping body
  make it cut through the song, and everything decays inside
  ~90 ms so dense streams stay readable. Brighter on
  Marvelous/Perfect, duller on Good, a low thud on Bad/Miss, a
  soft tick on clean hold releases, and a quiet shimmer every
  100 combo. Chords are gain-staged and run through a dedicated
  limiter so they punch without clipping. Classic ping, Soft
  bell, Click and Off are still in Settings → Audio for A/B
  (the Test button now plays a stream + chord); if you were on
  the old Classic default you move to Neon Snap once, deliberate
  Soft/Click/Off choices are kept, and re-selecting Classic
  sticks. Hit-sound volume slider and ; ' hotkeys unchanged.

## v1.4.8 — 2026-12-24

- **Standardized difficulty ratings.** One shared formula in the game
  and the beatmap library (average + peak density, chords, holds,
  fast streams, jacks), so a chart shows the same star rating in
  both. Sparse vocal-flow charts no longer rate below their tier.

## v1.4.3 — 2026-12-24

- **Settings always save before the game closes.** Every setting —
  volumes (master/music/hit sound/preview/count-in, including pause
  sliders and the [ ] ; ' hotkeys), scroll speed, offset, skin and
  saved skins with custom images, effects, keybinds, fullscreen,
  auto-update preference and the rest — is written to disk on change
  and flushed when you close the window, so changing something and
  quitting immediately no longer loses it. Saves are serialized and
  atomic with a last-known-good backup (`data.json.bak`): if the
  save file is ever corrupted, Bias Beat restores the backup and
  keeps the corrupt copy aside instead of resetting everything.
  Save failures now show a clear error instead of failing silently.

## v1.4.2 — 2026-12-24

- **Updates are fully silent now.** The installer is one-click and
  per-user, so auto-updates no longer show the NSIS
  "Choose Installation Options" (Anyone / Only for me) or directory
  screens — click **Restart to update** and Bias Beat installs the
  new version and relaunches on its own. Fresh manual installs are
  one-click too (installs for your user, desktop + Start Menu
  shortcuts, file associations unchanged). Maps, scores, settings
  and attached songs are kept across updates as before.
- **Stage-select previews start faster.** Decoded preview audio is
  cached (recent sets kept in memory), the sets above/below the
  selected one preload while you browse, clicking a stage starts
  its preview immediately (arrow-key browsing waits a beat so it
  doesn't decode every stage you pass), switching difficulty no
  longer restarts the same song's preview, and selection no longer
  re-renders the whole list. Highlight point, progress bar and
  preview volume behave as before.

## v1.4.1 — 2026-12-24

- **Only the 3 tutorial songs are default stages now.** The 5
  original built-in stages (Bubble Heart, Lightstick Ocean, Neon
  Comeback, Mirrorball Seoul, Encore Stage) are removed — a fresh
  profile's stage select shows just the tutorials, plus any maps
  you import or create. Your custom maps, remixes, scores and
  settings are untouched; remixes of the removed stages still play
  (over Tutorial 1's music). The editor's backing-track picker now
  offers the tutorial tracks.

## v1.4.0 — 2026-12-24

- **Skin editor** (Settings → 🎨 Skin): customize the whole hit
  screen with a live preview — per-lane note colors (separate 4K and
  7K sets), receptor colors (follow lanes or custom), note shapes
  (rounded bar / thin bar / circle / diamond / arrow), receptor
  styles (outline / filled / ring / bar) and size, playfield
  background + opacity, alternating lane tint, lane separators,
  judgement line (solid / glow / dashed), per-judgement colors,
  combo color, and hit effects (burst / ring / lane flash / off,
  lane-colored or fixed). The 7 existing skins are starting presets;
  your current look is unchanged until you tweak something.
- **Custom images**: import PNGs (file picker or drag & drop) for
  tap notes, hold head/body/tail and receptors — all lanes, or per
  lane for tap notes and receptors. Images are stored with your
  settings in the app's user-data folder.
- **Save & share skins**: named saved skins (save / duplicate /
  delete) and export/import as `.biasbeat-skin.json` files with
  images embedded, so skins can be shared like beatmaps.
- **Metronome count-in**: clicks on the chart's beat grid before the
  song starts (default 4 beats; Off / 2 / 4 / 8 + volume in
  Settings → Gameplay). The last click flows straight into the first
  downbeat at the song's tempo — aligned with BPM, chart offset,
  rate mods and output-latency compensation. The READY card counts
  down in sync (4·3·2·1) with a pulse on the receptors, first notes
  stay visible approaching, and pause/restart behave sanely.

## v1.3.0 — 2026-12-24

- **Modernized song select** (osu!-inspired, original Bias Beat styling):
  difficulties of the same song group into one beatmap set in a
  scrollable list on the right, with a large detail panel on the left —
  background art, title/artist/mapper/BPM/length, selectable difficulty
  rows with stars, note counts and best score/grade/accuracy per
  difficulty, mods, and Play/Edit actions. Search, 4K/7K + source
  filters, sorting, tutorial pinning/checkmarks and custom maps all
  carry over. Keyboard: ↑ ↓ sets, ← → difficulty, Enter plays;
  double-click plays too.
- **Highlight previews**: selecting a set previews from its chorus /
  drop / dance-break section (scored by section label + note density;
  otherwise ~25% in), with fade in/out and a progress bar showing the
  section and timestamp.
- **Clearer stage start**: the first notes are already visible during
  the countdown/lead-in — even with countdown set to Skip, the stage
  starts early enough for the first note to be readable, with a READY
  title card and first-note timer.
- **In-game volume controls**: music / hit-sound / master sliders in
  the pause menu, plus hotkeys during gameplay — `[` `]` music,
  `;` `'` hit sound (a lane/pause/restart bind on those keys wins).
  Changes apply live and persist to Settings.

## v1.2.1 — 2026-12-24

- **Timing fix: beatmaps felt off-beat.** The game now compensates
  audio output latency automatically (via `getOutputTimestamp()` /
  `outputLatency`): notes, miss timing and judgement all use the
  position you actually hear, not the raw audio clock that runs
  50–150ms ahead on Windows. The Settings offset is now a fine trim
  on top (raise it if hits register consistently EARLY, lower it if
  LATE), and the calibration tool no longer double-counts latency.
  If you calibrated an offset in v1.2.0, reset it to 0 and re-run
  calibration. Editor playhead is latency-compensated too, and chart
  offsets larger than a beat (or negative) are normalized by whole
  beats on import without moving notes.

## v1.2.0 — 2026-12-24

- **Tabbed Settings** (Gameplay / Graphics & Effects / Audio / Controls /
  General) with a live highway preview, instant apply and persistence.
  Existing v1.1 settings carry over unchanged.
- **Gameplay**: scroll speed, audio offset with a tap-along
  **calibration tool** (16 beats, median-error suggestion), judgement
  height, combo/judgement text size, lane cover (hidden+), countdown
  length, early/late + hit-error + combo toggles, no-fail default.
- **Graphics & Effects**: 7 accent skins (2 new: Sky Pop, Mono Ink)
  with swatches, effects intensity Off/Low/High (hit particles, lane
  glow, judgement pop, miss screen-shake), background dim/blur, note
  size, lane width, UI scale, FPS counter, fullscreen, reduce motion.
  The old top-bar fullscreen button is gone — fullscreen lives in
  Settings (F11 still works).
- **Audio**: master/music/hit-sound/preview volumes, hit-sound styles
  (Classic/Soft/Click/Off) with a test button, mute on focus loss.
- **Controls**: remap 4K/7K lanes plus pause and quick-restart keys,
  duplicate-bind warnings, reset keybinds.
- **General**: version + update check with auto-check toggle, Beatmap
  Library link, open user-data folder, export/import settings JSON,
  reset all settings.

## v1.1.0 — 2026-12-24

- **Tutorial stages**: 3 guided lessons pinned first in stage select —
  "First Steps" (4K taps/timing), "Holds & Chords" (4K), "Streams &
  7K" — with original bundled music, timed on-screen prompts, forced
  no-fail, completion checkmarks and a first-launch offer. The 5
  original built-in tracks follow. The 6-song K-pop starter pack is an
  optional separate download (charts only; attach your own audio).
- **Open files with Bias Beat**: double-clicking a `.biasbeat` / `.osu` /
  `.qua` beatmap (or a song file) launches/focuses the game and
  auto-imports it. A map + song opened together pair up automatically;
  a song on its own opens in the editor.
- **Drag & drop**: drop beatmaps/songs/packages anywhere on the game
  window to import (queued safely if a stage is playing).
- **Packaged mapsets, osu!-style**: export/import `.biasbeatset`
  packages (charts + song audio + background in one zip), and import
  osu! `.osz` and Quaver `.qp` packages with their audio attached
  automatically. Only share packages with music you have rights to
  share; the optional starter pack still ships charts-only.
- **New `.biasbeat` map extension** (same JSON content; legacy
  `.biasbeat.json` files still import).
- **Automatic updates**: installed builds check GitHub Releases shortly
  after launch and from Settings, download in the background, and offer
  "Restart to update". Maps, scores, settings and attached audio are
  kept across updates.
- Windows NSIS installer (per-user, desktop shortcut, file
  associations) alongside the portable zip.

## v1.0.0 — 2026-12-24

- Initial release: Quaver-style 4K/7K gameplay (holds, judgements,
  combo/accuracy/health, results, best scores), 5 original built-in
  K-pop-style stages, osu!-style map editor (sections, fanchants,
  auto-chart, test play), `.biasbeat.json` / `.osu` / `.qua` import and
  export, remappable keys, scroll speed and offset settings.
