/* CI only (admin test build workflow): stamp the admin prerelease
 * version into package.json + src/core/config.js and point the
 * publish config at the beta prerelease channel. Never committed;
 * the workflow checkout is disposable. See RELEASES.md. */
'use strict';
const fs = require('fs');
const logic = require('../src/core/logic.js');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const version = logic.adminBuildVersion(pkg.version, process.env.GITHUB_RUN_NUMBER);
if (process.argv.includes('--dry-run')) {
  console.log('Admin version (dry run): ' + version);
  process.exit(0);
}
pkg.version = version;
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
