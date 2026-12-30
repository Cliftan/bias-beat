# Bias Beat — K-Pop Rhythm & Map Editor

A Windows PC rhythm game (Electron) in the style of Quaver / osu!mania,
focused on K-pop: learn with 3 guided tutorial stages, then import
and play your own beatmaps or map real songs yourself with the
built-in beatmap editor. Latest public release: **v1.8.3**.

**[⬇ Download](https://github.com/Cliftan/bias-beat/releases/latest)** ·
**[🎮 itch.io](https://cliftan.itch.io/bias-beat)** ·
**[🎵 Beatmap Library](https://bias-beat-library.onrender.com)** ·
**[👤 Clifton's portfolio](https://cliftan.github.io/)**

![Bias Beat stage select — the 3 tutorial stages](docs/stage-select.jpg)

## Download

**[⬇ Download the latest Windows installer](https://github.com/Cliftan/bias-beat/releases/latest)**
(`BiasBeat-Setup-x.y.z.exe`), run it, and you're on stage. The installer
is one-click and per-user (no admin needed, no setup screens), adds a
desktop + Start Menu shortcuts, and registers Bias Beat for beatmap
and package files (`.biasbeat`, `.biasbeatset`, `.osu`, `.osz`,
`.qua`, `.qp`) and song files (`.mp3`, `.ogg`, `.wav`, `.m4a`) —
double-clicking one launches the game and imports it.

> Windows SmartScreen may warn because the app isn't code-signed yet:
> **More info → Run anyway**.
>
> **Prefer no SmartScreen prompt? Install via the itch.io app:**
> 1. Install the free [itch.io app](https://itch.io/app) and sign in.
> 2. Search for **Bias Beat** (or open
>    [cliftan.itch.io/bias-beat](https://cliftan.itch.io/bias-beat)
>    in the app) and click **Install**, then **Launch** — that runs
>    the same one-click setup.
> 3. Play from the desktop / Start Menu shortcut; the game
>    auto-updates itself from then on.
>
> Because the itch app downloads the installer itself (not your
> browser), Windows usually skips the SmartScreen warning. If it
> still appears, **More info → Run anyway**.

A portable zip is also attached to each release if you prefer no
install — but only the installed version auto-updates and gets file
associations.

## Automatic updates

Installed builds check GitHub Releases shortly after launch (and any
time from **Settings → Check for updates**), download updates in the
background, and offer **Restart to update** when one is ready — the
update then installs silently (no installer screens) and relaunches
the app. Your
maps, scores, settings and attached song files live in
`%APPDATA%\Bias Beat` and are **kept across updates** — no more
re-downloading zips.

## Beatmap library

**[bias-beat-library.onrender.com](https://bias-beat-library.onrender.com)**
is the companion beatmap library — browse and search community
beatmap sets, preview songs before downloading (30-second highlight
clips), and see each set's cover art, difficulties, star ratings and
note counts. Create a free account to upload your own maps (single
files, multiple files, or a whole zip bundle at once), favourite
sets, and manage your uploads. Downloaded `.biasbeatset` packages
open straight into the game. The library's **Download Game** button
always points at the newest release here on GitHub. (It's on a free
hosting tier, so the first load after a quiet spell can take a
little while to wake up.)

## Tutorial stages (included)

Three short guided lessons are pinned first in stage select, with
original non-K-pop music bundled in — playable immediately, no files
needed, no-fail always on:

1. **Tutorial 1: First Steps** (4K, 90 BPM) — tap notes lane by lane,
   judgement timing, combo/accuracy basics.
2. **Tutorial 2: Holds & Chords** (4K, 100 BPM) — hold notes, two-note
   chords, alternating patterns.
3. **Tutorial 3: Streams & 7K** (7K, 112 BPM) — the seven-lane layout,
   streams, early/late hints, mods/settings pointers.

Timed on-screen prompts walk you through each lesson (using your
current keybinds), finished tutorials earn a ✓ checkmark, and the
results screen offers the next lesson. Fresh installs are offered
Tutorial 1 on first launch (skippable).

The tutorials are the only default stages — there are no other
built-in songs. Everything else in stage select is maps you import
(from the beatmap library, `.biasbeatset`/`.osz`/`.qp` packages) or
create in the editor.

## Optional K-pop starter pack

A separate **BiasBeat-Kpop-Starter-Pack.zip** on the release page has
starter **charts** for 6 songs, 2 difficulties each (12 charts):
NewJeans "Hype Boy", IVE "LOVE DIVE", BTS "Dynamite", TWICE
"What is Love?", LE SSERAFIM "ANTIFRAGILE", Stray Kids "God's Menu".
It is **not** preinstalled. **The song audio itself is not included**
(copyright) — import a chart and attach your own audio file (drop the
chart and song onto the window together and they pair automatically).

## Open & drag-and-drop import

- **Double-click** a `.biasbeat`, `.osu` or `.qua` beatmap, a
  `.biasbeatset` / `.osz` / `.qp` **map package** (charts + song inside,
  exactly like osu!), or a song file — Bias Beat launches/focuses and
  imports it automatically, packaged audio attached, no prompts.
- **Drag files onto the game window** to import them the same way.
- A beatmap + its song opened/dropped together pair up automatically
  and land on the stage ready to play. Several beatmaps import at
  once. A song on its own opens in the editor ready to chart.
  Imports during gameplay are queued until the stage ends.
- Corrupt, unsupported or oversized files are rejected with a clear
  message and nothing is half-imported.

## Play

- **4K:** `D F J K` · **7K:** `S D F Space J K L` (remappable in Settings)
- Hit notes as they cross the receptors; **hold** long notes until the tail.
- Judgements: Marvelous ±25ms · Perfect ±50 · Great ±100 · Good ±150 ·
  Bad ±200 · Miss. Combo, accuracy, score, health bar, early/late readout.
- `Esc` pause (remappable) · `` ` `` quick restart (remappable) · `F11` fullscreen
- **Song select**: difficulties group into beatmap sets; big detail
  panel (background art, difficulty rows, best scores), highlight
  previews that start at the chorus, ↑ ↓ / ← → / Enter navigation.
- **Volume, osu!-style**: `Alt`+scroll adjusts master anywhere
  (menus, editor, gameplay); the volume popup's Master/Music/
  Hit-sound rows adjust on hover+scroll; `Alt`+`←`/`→` picks the
  effect/music channel and `Alt`+`↑`/`↓` adjusts it. `[` `]` music
  and `;` `'` hit sound still work in game, as do the pause-menu
  sliders — applied live and saved.
- Mods: rate 0.80x–1.25x, Mirror, Random, No-fail.
- **Count-in**: metronome clicks on the beat grid before the song
  starts (default 4; Off/2/4/8 + volume in Settings → Gameplay),
  lined up with the chart's BPM/offset so the last click flows into
  the first downbeat. The READY card counts down in sync.
- **Skin editor** (Settings → 🎨 Skin): per-lane note/receptor colors
  (separate 4K/7K sets), note shapes (rounded/bar/circle/diamond/
  arrow), receptor styles + size, playfield background, lane tint,
  separators, judgement line, judgement/combo colors, hit effects
  (burst/ring/flash/off), and custom PNG images for tap notes, hold
  head/body/tail and receptors (all lanes or per lane). Start from
  the 10 preset skins (incl. mania-inspired Mania Classic /
  Tournament Dark / Pastel Pop), save named skins, and export/import
  `.biasbeat-skin.json` files (images embedded) to share.
- **Tabbed Settings** (Gameplay / Graphics & Effects / Skin / Audio /
  Controls / General) with a live preview: scroll speed, audio offset
  with a tap-along calibration tool, lane cover, countdown, count-in,
  effects intensity (particles/glow/shake), background dim/blur,
  note/lane sizing,
  UI scale, FPS cap (Display vsync / 120 / 240 / 360 / Unlimited —
  above-refresh caps need a restart to apply), FPS counter,
  fullscreen (also F11), reduce motion,
  master/music/hit-sound/preview volumes, hit-sound picker
  (Stream Pop default or Creamy Keyboard — one real NK Cream
  keystroke from Mechvibes; same sound for taps and sliders/holds
  within either style — or import your own custom file), mute on focus loss, remappable lane + pause/restart keys, settings
  export/import. Settings persist between sessions and across updates
  (saved on change and flushed on close, with a last-known-good
  backup), as do best scores/grades per stage.
- Difficulty labels: Trainee → Debut → Comeback → Encore → World Tour,
  with a numeric rating from note density/chords/holds. Library sets
  typically ship three difficulties — Debut (~★3.5), Spotlight
  (~★5–6) and Comeback (~★7.5) — so there's always a next step up.

![Skin editor with live preview](docs/skin-editor.jpg)

## Skins & custom hit sounds

Make your own gameplay skin in **Settings → Skin studio** (lane
colours, note shapes, receptors, playfield, custom PNG images per
element or per lane) and share it as a single
`.biasbeat-skin.json` file. Built-in hit sounds are **Stream
Pop** (default) and **Creamy Keyboard** — same sound for taps and
sliders/holds within either style — or import your own short
audio file in **Settings → Audio**.

Requirements (image sizes/formats, colours, skin JSON format,
hit-sound file format/length/loudness, import steps):
**[docs/SKINS-AND-HITSOUNDS.md](docs/SKINS-AND-HITSOUNDS.md)**

## Map editor (osu!-style)

- **🎤 Map a K-pop song**: attach your own mp3/ogg/wav/m4a (copied into the
  app's storage), set title/artist/BPM/offset, genre defaults to K-Pop.
- Timeline grid with beat lines and snap 1/1, 1/2, 1/3, 1/4, 1/6, 1/8;
  zoom + scroll-to-seek; waveform strip for attached audio.
- Click = tap note · drag = hold note · right-click / Erase = delete ·
  Move tool drags notes · `Ctrl+Z`/`Ctrl+Y` undo/redo · `Delete` removes
  the selected note · `Space` preview with playhead, optional metronome,
  0.5x/0.75x/1x mapping rates.
- **Timing points (BPM changes)**: add a point where the tempo shifts
  (`M` at the playhead, or 🔍 Detect BPM changes to analyze the song in
  segments); grid, snap, metronome, auto-chart and gameplay beat lines
  follow each tempo section, and the first-beat tools (nudge, drag,
  tap-along, auto-detect) adjust the section you're in. Stage select
  shows the BPM range (e.g. 120–150 BPM). `.osu`/`.qua` import keeps
  every timing point, and Export .osu/.qua writes them back.
- **Pattern tools**: `Shift+drag` range-select, `Ctrl+C`/`Ctrl+V`
  copy-paste at the playhead, `Ctrl+D` duplicate a chorus pattern to a
  later chorus, `H` mirror, `V` flip in time, `Q` quantize, `G` cycle
  snap, `L` loop the selection/section in preview, `Ctrl+B` bookmarks
  (`[`/`]` jump), hitsound preview while placing, live density/rating
  readout, and a `?` shortcut overlay.
- **Section markers** (Intro, Verse, Pre-Chorus, Chorus, Post-Chorus, Rap,
  Bridge, Dance Break, Final Chorus, Outro) and **fanchant/lyric lines**
  shown during gameplay.
- Per-map background image + accent-color theme, tags, 4K/7K.
- **Auto-chart** quick-start from BPM/density (editable afterwards),
  test-play from the editor, autosave drafts, duplicate/delete.
- Custom maps appear in stage select next to the tutorials.

## Import / export

- Export: `.biasbeat` chart files (documented below; same JSON content
  as the legacy `.biasbeat.json`, which still imports), or a
  `.biasbeatset` **package** — a zip with the chart(s), the song audio
  and background inside, osu!-style. Only share packages containing
  music you have rights to share.
- Import: `.biasbeat`, `.biasbeat.json`, osu!mania `.osu` (4K/7K;
  metadata, CircleSize, timing points, hold endTimes), Quaver `.qua`
  (4K/7K; metadata, TimingPoints, HitObjects), packages
  (`.biasbeatset`, osu! `.osz`, Quaver `.qp` — charts import with the
  packaged song attached automatically), and song files
  (mp3/ogg/wav/m4a/flac). A lone map file has no audio, so after
  importing you attach your song file (or preview over a tutorial track).
  Packages are safety-checked (size/entry limits, path traversal
  rejected, executables/scripts inside are ignored).

### `.biasbeat` format

```json
{
  "format": "biasbeat-map",
  "version": 1,
  "exportedBy": "Bias Beat",
  "map": {
    "title": "…", "artist": "…", "creator": "…",
    "difficultyName": "Comeback", "genre": "K-Pop", "tags": ["k-pop"],
    "keys": 4, "bpm": 128, "offsetMs": 0, "durationMs": 90000,
    "audio": { "type": "file", "fileName": "song.mp3" },
    "accentTheme": "seoul-neon",
    "sections": [{ "time": 30000, "label": "Chorus" }],
    "lyrics": [{ "time": 31000, "text": "fanchant line" }],
    "notes": [
      { "time": 1000, "lane": 0 },
      { "time": 1500, "lane": 1, "endTime": 2500 }
    ]
  }
}
```

Times are milliseconds from song start; lanes are 0-based; `endTime`
marks a hold. Exported files never embed audio or local file paths.

## Where your data lives

In Electron's per-user app data folder (`%APPDATA%\Bias Beat` on Windows):
`maps\` (your custom maps — one readable `.biasbeat` file per
difficulty, e.g. `tripleS - Lit Pop [Comeback].biasbeat`; delete a file
there to remove that map, drop one in to add a map — Bias Beat rescans
on window focus, or use Settings → General → Refresh maps),
`data.json` (settings, scores, favourites, tutorial progress),
`audio\` (attached songs), `backgrounds\` (stage backgrounds). Updates
and uninstalls (unless you choose otherwise) leave this folder alone.
Back it up to keep your maps.

## Develop

```bash
npm install
npm start            # run the app
npm test             # unit tests (node --test)
npm run smoke        # headless Electron smoke test (needs a display or xvfb)
npm run dist:win     # NSIS installer into dist/ (electron-builder)
npm run dist:portable # portable win32-x64 folder into dist/ (electron-packager)
```

Architecture: plain Electron + vanilla JS/Canvas, no native modules.
`src/core/` is pure logic (judgements, chart generation/validation,
parsers, editor model, procedural tracks, tutorial stages,
file-import helpers) shared with the tests; `src/renderer/` is
audio/game/editor/app; `main.js`/`preload.js` expose a narrow,
sandboxed IPC bridge (contextIsolation on, nodeIntegration off) plus
single-instance file-open handling and electron-updater.
Song position always derives from the WebAudio clock; pause suspends the
AudioContext so resume cannot desync. Branding is centralized in
`src/core/config.js` (+ `package.json`).

Regenerate the optional K-pop starter pack after changing
`tools/starter-songs.js`:

```bash
node tools/make-kpop-starter-pack.js
```

## Releasing an update

Changes batch up and are tested privately first — no public
release per tiny change. See [RELEASES.md](RELEASES.md) for the
full policy: pending changelog, private test builds (Actions →
"Test build (private)"), and publishing only on approval.

Publishing, once approved:

1. Bump `version` in `package.json` (and `APP_VERSION` in
   `src/core/config.js`), move the Unreleased section of
   `CHANGELOG.md` under the new version, commit.
2. Tag and push: `git tag v1.2.0 && git push origin main v1.2.0`
3. GitHub Actions (`.github/workflows/release.yml`) runs the tests on a
   Windows runner, builds the NSIS installer, and publishes a GitHub
   Release with the installer + `latest.yml` update feed.
4. Installed apps pick the update up automatically.

## Known limitations

- Windows build is unsigned (SmartScreen: **More info → Run anyway**).
- Custom audio formats are whatever Chromium can decode (mp3/ogg/wav/m4a
  usually fine; some FLAC/ALAC may fail — the app reports decode errors).
- Imported `.osu`/`.qua` charts use the first timing point's BPM; charts
  with mid-song BPM changes will drift after the change.
- Starter-pack charts are beat-grid starter patterns, not hand-mapped
  note-for-note to the vocals; offset may need a nudge per audio file.
- No online multiplayer. Leaderboards (v1.8.0): sign in with your Beatmap Library account in
  Settings → General to submit scores, or view boards as a guest
  (accounts and uploads live on the
  [beatmap library](https://bias-beat-library.onrender.com)).

## License

MIT — see [LICENSE](LICENSE). Tutorial music is original and
procedurally generated; starter-pack charts are original note
patterns. No copyrighted song audio, lyrics or artwork are included.

Made by [Clifton Tan](https://cliftan.github.io/).
