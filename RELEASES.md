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
3. **Build a private test build for Clifton** (see below) and
   deliver it to him with: what changed, what to test, and the
   commit it was built from.
4. **Clifton tests.** Feedback → more commits on `main`, more
   pending-changelog bullets, new test build if needed.
5. **Publish only on Clifton's approval** (steps below). One
   release carries the whole batch.

Urgent hotfix (game-breaking bug for players) is the only
exception, and only if Clifton says so.

## Private test builds

Preferred: the **Test build (private)** GitHub Actions workflow
(`.github/workflows/test-build.yml`).

- Trigger it manually: GitHub → Actions → "Test build (private)"
  → Run workflow (or `gh workflow run test-build.yml`).
- It runs tests, builds the Windows NSIS installer on a Windows
  runner with `--publish never`, and uploads it as a workflow
  **artifact** named `BiasBeat-Test-<short-sha>`.
- Artifacts are only visible to people with repo access and
  expire after 14 days. Nothing is tagged, no Release is created,
  and the auto-update feed is untouched — players see nothing.
- Clifton downloads the artifact zip, runs the installer, tests.
  It installs over his current Bias Beat (same app id, settings
  and maps preserved).

Local alternative (Windows machine): `npm run dist:win` builds
the same installer into `dist/` with `--publish never`.

### Why test builds can't leak to players

Verified 2026-12-26 against the installed `electron-updater`
(6.8.x) and `main.js`:

- `main.js` never sets `autoUpdater.allowPrerelease`.
- electron-updater defaults `allowPrerelease` to `false` unless
  the running version itself is a prerelease (e.g. `1.8.0-beta.1`).
  Bias Beat versions are stable (`1.7.3`), so it stays `false`.
- With `allowPrerelease: false`, the GitHub provider resolves the
  latest version via GitHub's `/releases/latest`, which excludes
  drafts and prereleases. Draft/prerelease builds are therefore
  invisible to installed apps.
- `allowDowngrade` also defaults to `false`, so a test build can
  never be "updated" backwards to the public release.

Two consequences to respect:

- **Never use a prerelease version string** (`-beta`, `-test`, …)
  in `package.json` for a test build: that flips
  `allowPrerelease` on inside that build. Keep the current stable
  version number; identify test builds by commit SHA (the
  artifact name already does).
- A GitHub **draft** release would also be safe (invisible to
  `/releases/latest` and to the public), but workflow artifacts
  are simpler and self-expiring, so drafts aren't needed.
  A public **prerelease** is safe for the updater but visible to
  anyone browsing the repo — don't use it for untested builds.

## Publishing (only when Clifton asks)

1. Pick the version: patch for fixes/polish, minor for features.
2. Bump `version` in `package.json` **and** `APP_VERSION` in
   `src/core/config.js` (they must match).
3. In `CHANGELOG.md`, rename `## Unreleased (pending test)` to
   `## vX.Y.Z — YYYY-MM-DD`, tidy the bullets, and start a fresh
   empty Unreleased section above it.
4. Commit, then tag and push:
   `git tag vX.Y.Z && git push origin main vX.Y.Z`
   The tag triggers `.github/workflows/release.yml`, which builds
   the installer on Windows and publishes the GitHub Release
   (installer + `latest.yml` + blockmap + starter pack) — the
   feed installed apps auto-update from.
5. Verify exactly **one** published release for the tag with all
   assets (the duplicate-release race has bitten before; merge
   and delete duplicates if it happens), and that
   `https://bias-beat-library.onrender.com/download-game`
   redirects to the new installer.
6. Tell Clifton it's live and what's in the batch.

## Test checklist to send with each test build

- Built from commit `<sha>` on `main`; version still shows the
  last public version (that's expected — no bump until publish).
- What changed since the last test build / public release
  (copy from the pending changelog).
- Specific things to try, especially anything feel-based
  (chart feel, hitsounds, UI motion, lag) that automated tests
  can't judge.
- Known unverified areas, stated plainly.
