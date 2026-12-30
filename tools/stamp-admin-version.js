/* CI only (admin test build workflow): stamp the admin prerelease
 * version into package.json + src/core/config.js and point the
 * publish config at the beta prerelease channel. Never committed;
 * the workflow checkout is disposable. See RELEASES.md. */
'use strict';
const fs = require('fs');
const logic = require('../src/core/logic.js');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// If package.json is already prepared at the next minor/major
// (x.y.0, e.g. 1.8.0 in testing while public stable is 1.7.3),
// the admin build is that version's beta: 1.8.0-beta.<run>
// (above 1.7.3, below 1.8.0 stable). logic.adminBuildVersion
// bumps the patch, which would wrongly give 1.8.1-beta.<run>.
// Only when package.json still sits at the current stable patch
// (e.g. 1.7.3) do we bump to the next patch beta (1.7.4-beta).
const prepared = /^(\d+)\.(\d+)\.0$/.exec(String(pkg.version || ''));
const run = Math.max(1, Math.floor(Number(process.env.GITHUB_RUN_NUMBER) || 1));
const version = prepared
  ? pkg.version + '-beta.' + run
  : logic.adminBuildVersion(pkg.version, process.env.GITHUB_RUN_NUMBER);
if (process.argv.includes('--dry-run')) {
  console.log('Admin version (dry run): ' + version);
  process.exit(0);
}
pkg.version = version;
// Admin builds publish to / update from the PRIVATE repo, so
// installers are not publicly downloadable. The baked-in feed
// is only a fallback: main.js switches feeds at runtime and
// supplies the token from Clifton's PC (never baked in).
pkg.build.publish[0].repo = 'bias-beat-admin';
pkg.build.publish[0].private = true;
pkg.build.publish[0].releaseType = 'prerelease';
pkg.build.publish[0].channel = 'beta';
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
const cfg = 'src/core/config.js';
fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8')
  .replace(/APP_VERSION: '[^']+'/, "APP_VERSION: '" + version + "'")
  // Admin-only features (Shorts portrait mode) exist only in
  // admin builds; committed/public value stays false.
  .replace(/ADMIN_BUILD: false/, 'ADMIN_BUILD: true'));
if (process.env.GITHUB_ENV) {
  fs.appendFileSync(process.env.GITHUB_ENV,
    'ADMIN_VERSION=' + version + '\nADMIN_TAG=v' + version + '\n');
}
console.log('Admin version: ' + version);
