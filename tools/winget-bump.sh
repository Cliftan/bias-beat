#!/usr/bin/env bash
# Winget version-bump PR for a PUBLIC STABLE Bias Beat release.
# Usage: tools/winget-bump.sh vX.Y.Z [--apply]
# Default is dry-run: downloads installer, computes SHA256, writes manifests
# to a temp dir and prints them. --apply pushes a branch to Cliftan/winget-pkgs
# and opens a PR against microsoft/winget-pkgs.
# Stable only: refuses prerelease/beta/admin tags. Manifest format matches
# merged PR microsoft/winget-pkgs#522507 (schema 1.28.0 + schema headers).
set -euo pipefail

TAG="${1:?usage: winget-bump.sh vX.Y.Z [--apply]}"
APPLY="${2:-}"
if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Refusing: '$TAG' is not a public stable tag (vX.Y.Z). Beta/admin never go to winget." >&2
  exit 1
fi
VERSION="${TAG#v}"
INSTALLER="BiasBeat-Setup-${VERSION}.exe"
URL="https://github.com/Cliftan/bias-beat/releases/download/${TAG}/${INSTALLER}"

# Verify genuine public stable with installer asset.
PRE="$(gh release view "$TAG" --repo Cliftan/bias-beat --json isPrerelease --jq .isPrerelease)"
[[ "$PRE" == "false" ]] || { echo "Refusing: $TAG is a prerelease." >&2; exit 1; }
gh release view "$TAG" --repo Cliftan/bias-beat --json assets --jq '.assets[].name' | grep -qx "$INSTALLER" \
  || { echo "Installer asset $INSTALLER not on release $TAG." >&2; exit 1; }

# Already in winget-pkgs?
if gh api "repos/microsoft/winget-pkgs/contents/manifests/c/Cliftan/BiasBeat/${VERSION}" >/dev/null 2>&1; then
  echo "Cliftan.BiasBeat $VERSION already in winget-pkgs; nothing to do."
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
curl -fsSL --max-time 600 -o "$WORK/$INSTALLER" "$URL"
SHA="$(sha256sum "$WORK/$INSTALLER" | awk '{print toupper($1)}')"
RELEASE_DATE="$(gh release view "$TAG" --repo Cliftan/bias-beat --json publishedAt --jq .publishedAt | cut -c1-10)"

DIR="$WORK/manifests/c/Cliftan/BiasBeat/$VERSION"
mkdir -p "$DIR"
cat > "$DIR/Cliftan.BiasBeat.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.version.1.28.0.schema.json
# Created with wingetcreate
PackageIdentifier: Cliftan.BiasBeat
PackageVersion: $VERSION
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.28.0
EOF
cat > "$DIR/Cliftan.BiasBeat.installer.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.installer.1.28.0.schema.json
# Created with wingetcreate
PackageIdentifier: Cliftan.BiasBeat
PackageVersion: $VERSION
InstallerType: nullsoft
Scope: user
InstallModes:
- silent
- silentWithProgress
UpgradeBehavior: install
ReleaseDate: $RELEASE_DATE
Installers:
- Architecture: x64
  InstallerUrl: $URL
  InstallerSha256: $SHA
  AppsAndFeaturesEntries:
  - DisplayName: Bias Beat
ManifestType: installer
ManifestVersion: 1.28.0
EOF
cat > "$DIR/Cliftan.BiasBeat.locale.en-US.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.defaultLocale.1.28.0.schema.json
# Created with wingetcreate
PackageIdentifier: Cliftan.BiasBeat
PackageVersion: $VERSION
PackageLocale: en-US
Publisher: Cliftan
PublisherUrl: https://github.com/Cliftan
PublisherSupportUrl: https://github.com/Cliftan/bias-beat/issues
PackageName: Bias Beat
PackageUrl: https://github.com/Cliftan/bias-beat
License: MIT
LicenseUrl: https://github.com/Cliftan/bias-beat/blob/main/LICENSE
ShortDescription: K-pop rhythm game (4K/7K) with tutorial stages and a full beatmap editor
Moniker: biasbeat
Tags:
- game
- k-pop
- music
- rhythm-game
ManifestType: defaultLocale
ManifestVersion: 1.28.0
EOF

echo "Version: $VERSION  SHA256: $SHA  ReleaseDate: $RELEASE_DATE"
if [[ "$APPLY" != "--apply" ]]; then
  echo "Dry-run manifests:"; for f in "$DIR"/*; do echo "===== $(basename "$f")"; cat "$f"; done
  echo "Re-run with --apply to push branch + open PR."
  exit 0
fi

BRANCH="Cliftan.BiasBeat-${VERSION}"
# Existing open PR for this version?
EXISTING="$(gh pr list --repo microsoft/winget-pkgs --head "Cliftan:$BRANCH" --state open --json url --jq '.[0].url // empty')"
if [[ -n "$EXISTING" ]]; then echo "PR already open: $EXISTING"; exit 0; fi

CLONE="$WORK/winget-pkgs"
gh repo clone Cliftan/winget-pkgs "$CLONE" -- --depth 1 --filter=blob:none --sparse
cd "$CLONE"
git remote add upstream https://github.com/microsoft/winget-pkgs.git
git fetch upstream master --depth 1
git checkout -B "$BRANCH" upstream/master
git sparse-checkout set manifests/c/Cliftan/BiasBeat
mkdir -p "manifests/c/Cliftan/BiasBeat/$VERSION"
cp "$DIR"/*.yaml "manifests/c/Cliftan/BiasBeat/$VERSION/"
git add "manifests/c/Cliftan/BiasBeat/$VERSION"
git -c user.name=Cliftan -c user.email=Cliftan@users.noreply.github.com \
  commit -m "New version: Cliftan.BiasBeat version $VERSION"
git push -f origin "$BRANCH"
gh pr create --repo microsoft/winget-pkgs --head "Cliftan:$BRANCH" --base master \
  --title "New version: Cliftan.BiasBeat version $VERSION" \
  --body "Automated version bump for Bias Beat $VERSION.

Installer: $URL
SHA256: $SHA

Manifest format matches merged PR #522507 (schema 1.28.0)."
