# Release policy & test-build workflow

**Clifton's rule (2026-12-26): no public release for every tiny
change.** Players should not be forced to update the game for one
small thing. Changes batch up, Clifton admins/tests a private test
build first, and a public release is published **only when Clifton
asks for one.**

## The flow

1. **Change lands on `main`** (commit + push, CI tests run).
   No version bump, no tag, no release.
2. **Note it in the pending changelog** — add a bullet under
   `## Unreleased (pending test)` at the top of `CHANGELOG.md`.
   This is the batch that will become the next release's notes.
3. **Build an admin test build** (see below); Clifton's install
   auto-updates to it. Tell him what changed, what to test, and
   the commit it was built from.
4. **Clifton tests.** Feedback → more commits on `main`, more
   pending-changelog bullets, new test build if needed.
5. **Publish only on Clifton's approval** (steps below). One
   release carries the whole batch.

Urgent hotfix (game-breaking bug for players) is the only
exception, and only if Clifton says so.

## Admin test builds (auto-update channel)

Clifton approved an **admin auto-update channel** (2026-12-26):
his install auto-updates to test builds, players stay on stable.

- **Toggle:** Settings → General → **Admin test channel**
  (default off), shown **only in admin builds**
  (`ADMIN_BUILD: true`); public builds hide the toggle entirely,
  so players cannot opt into test builds. On =
  `allowPrerelease: true`, channel `beta`.
  Off = stable only. Turning it off while running a test build
  allows the one downgrade back to the latest stable; stable
  installs can never downgrade. An admin build with no explicit
  choice defaults the toggle on, so installing a test build
  never offers a downgrade back to stable first.
- **Build:** trigger the **Admin test build (prerelease)**
  workflow (`.github/workflows/test-build.yml`, manual only, or
  `gh workflow run test-build.yml -f note="..."`). It runs tests,
  stamps an admin version in CI only (not committed), builds the
  NSIS installer on Windows, and publishes a GitHub
  **prerelease** with installer + `beta.yml` + `latest.yml` copy
  + blockmap, titled "Admin test build <version>" with the
  commit SHA in the notes. The installer is also uploaded as a
  workflow artifact (14 days) for direct delivery.
- **Version scheme:** `<next-version>-beta.<run-number>`.
  `tools/stamp-admin-version.js` derives it from `package.json`:
  if the package version is already prepared at the next
  minor/major (`x.y.0`), the admin build is that version's
  beta, e.g. `1.9.0-beta.42` (it must NOT bump the patch to
  `1.9.1-beta.*`). After a stable release ships, prepare the
  next minor in `package.json` before the next admin build —
  otherwise the x.y.0 heuristic stamps a beta *below* stable
  (bit us with 1.8.0-beta.17 after v1.8.0 shipped). Note the
  maps-folder batch shipped as **v1.8.1** (Clifton's call,
  2026-12-29), superseding the briefly-prepared 1.9.0; with
  `package.json` at 1.8.1 the stamp produces `1.8.2-beta.<run>`
  (above stable ✓) until 1.9.0 is prepared for the next batch. If `package.json` still sits at the current
  stable patch (e.g. 1.7.3), the stamp bumps to the next patch
  beta (`1.7.4-beta.42`) — so don't pre-bump a patch version in
  `package.json` before admin builds, or it bumps again. Semver
  ordering either way: above current stable, increasing per run,
  below the eventual stable — so admin installs roll
  forward onto the public release when it publishes. The `beta`
  component is required:
  electron-updater's GitHub provider only treats alpha/beta as
  channels that may move between prerelease and stable; a
  custom component (`-admin.1`) would strand admin installs
  off future stable releases. User-facing name stays
  "Admin test channel".
- **First install:** Clifton runs one admin installer manually
  and enables the toggle once (admin builds default it on);
  every later admin build auto-updates like a public release.

### Why admin builds don't reach players automatically — and the direct-download caveat

Verified 2026-12-26 against `electron-updater` 6.8.x
(`AppUpdater.js`, `providers/GitHubProvider.js`) and `main.js`:

- Stable installs (toggle off) get `allowPrerelease: false`
  set explicitly — overriding electron-updater's default of
  enabling it for prerelease-versioned builds — so the GitHub
  provider resolves via `/releases/latest`, which excludes
  prereleases. Admin prereleases are invisible to players and
  to the library's `/download-game` (which reads the latest
  stable `latest.yml`).
- Toggle on sets `allowPrerelease: true` + `channel: 'beta'`,
  so the provider picks the newest release overall (admin
  prerelease or stable, whichever is newer) and fetches
  `beta.yml` (falling back to `latest.yml`).
- `allowDowngrade` is set explicitly after `channel` (the
  channel setter forces it true): false on the admin channel,
  and off-channel only true when the running build is itself
  a prerelease (the return-to-stable path).

**Direct-download exposure (accepted risk):** the above only
covers the auto-update feed. GitHub prereleases on this public
repo are still publicly listed/downloadable — anyone with the
GitHub link can download an admin installer directly and install
it manually, even though the Admin test channel toggle is hidden
in public builds. That manual install is possible today; the
toggle/channel gating stops *automatic* delivery to players, not
a determined direct download. True privacy would require a
private repo (or hosting admin builds elsewhere private).
Accepted for now — do not describe admin builds as "private" or
"un-downloadable" to players.

Local alternative (Windows machine): `npm run dist:win` builds
a plain installer into `dist/` with `--publish never` (stable
version number, no channel) for one-off manual testing.

## Admin-only features (never public)

**Shorts / portrait mode is admin-only and must never be released
to the public** (Clifton, 2026-12-26). Enforcement, in depth:

- Build-time flag `ADMIN_BUILD` in `src/core/config.js` is
  committed **false**; `tools/stamp-admin-version.js` flips it to
  true in CI for admin prerelease builds only. Never commit true.
- The feature additionally requires Settings → General →
  **Admin test channel** on (`logic.shortsFeatureEnabled`).
  Either off: 📱 Shorts nav + Settings card hidden, portrait
  layout/touch lanes/window presets inactive, persisted
  `shortsMode` ignored and reset (so returning to stable, or
  turning the channel off, cannot revive it).
- When publishing: verify `ADMIN_BUILD: false` in the tagged
  tree and **remove admin-only bullets (Shorts) from the public
  release notes**.

## Publishing (only when Clifton asks)

1. Pick the version: patch for fixes/polish, minor for features.
2. Bump `version` in `package.json`, the two root `version`
   fields in `package-lock.json`, **and** `APP_VERSION` in
   `src/core/config.js` (all must match; the release workflow
   asserts tag = package version = `APP_VERSION` and
   `ADMIN_BUILD: false`, and fails otherwise). Update the
   "What's new" hint in `src/index.html` and the README
   current-release line.
3. Verify `ADMIN_BUILD: false` in `src/core/config.js` (admin-only
   Shorts must not ship publicly — see above).
4. In `CHANGELOG.md`, rename `## Unreleased (pending test)` to
   `## vX.Y.Z — YYYY-MM-DD`, tidy the bullets, and start a fresh
   empty Unreleased section above it.
5. Commit, then tag and push:
   `git tag vX.Y.Z && git push origin main vX.Y.Z`
   The tag triggers `.github/workflows/release.yml`, which builds
   the installer on Windows and publishes the GitHub Release
   (installer + `latest.yml` + blockmap + starter pack) — the
   feed installed apps auto-update from. Beta/prerelease tags
   (`*-beta*`) are ignored by that workflow; it pre-creates the
   release (failing if one already exists for the tag, to stop
   duplicate/racing releases) and fails if the starter-pack zip
   is missing rather than publishing without it.
6. Verify exactly **one** published release for the tag with all
   assets (the duplicate-release race has bitten before; merge
   and delete duplicates if it happens), and that
   `https://bias-beat-library.onrender.com/download-game`
   redirects to the new installer.
7. Tell Clifton it's live and what's in the batch.

## Test checklist to send with each test build

- Built from commit `<sha>` on `main`; version shows the admin
  prerelease (e.g. `1.8.0-beta.42`) — latest public release is
  unchanged (v1.7.3) until publish.
- What changed since the last test build / public release
  (copy from the pending changelog).
- Specific things to try, especially anything feel-based
  (chart feel, hitsounds, UI motion, lag) that automated tests
  can't judge.
- Known unverified areas, stated plainly.
