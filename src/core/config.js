/*
 * CENTRAL BRANDING CONFIG — rename the whole app from here.
 * To rename: change APP_NAME / APP_ID / FILE_EXT here, plus
 * package.json (name, productName, dist:win output name), then
 * repackage. Window title, UI branding, export extension and
 * zip/exe names all derive from these values.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BF = root.BF || {};
  root.BF.config = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  return {
    APP_NAME: 'Bias Beat',
    APP_TAGLINE: 'K-Pop Rhythm & Map Editor',
    APP_ID: 'com.cliftan.biasbeat',
    APP_VERSION: '1.8.2',
    // ADMIN-ONLY build flag. Committed value is ALWAYS false (public
    // builds). tools/stamp-admin-version.js flips it to true in CI
    // for admin prerelease builds only; never commit true. Gates
    // admin-only features (Shorts portrait mode) out of public.
    ADMIN_BUILD: false,
    // Primary map extension (v1.1+). Same JSON content as the legacy
    // .biasbeat.json, which still imports fine.
    FILE_EXT: '.biasbeat',
    FILE_EXT_LEGACY: '.biasbeat.json',
    FILE_FORMAT: 'biasbeat-map',
    FILE_FORMAT_VERSION: 1,
    GENRE_DEFAULT: 'K-Pop',
    LIBRARY_URL: 'https://bias-beat-library.onrender.com',
    // K-pop flavoured difficulty labels, easiest -> hardest.
    DIFFICULTY_LABELS: ['Trainee', 'Debut', 'Comeback', 'Encore', 'World Tour'],
    SECTION_TYPES: [
      'Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Post-Chorus',
      'Rap', 'Bridge', 'Dance Break', 'Final Chorus', 'Outro'
    ],
    ACCENT_THEMES: [
      { id: 'seoul-neon', name: 'Seoul Neon', accent: '#ff4fa3', accent2: '#7c5cff' },
      { id: 'lightstick', name: 'Lightstick Glow', accent: '#ffd166', accent2: '#ff7ab6' },
      { id: 'comeback-red', name: 'Comeback Red', accent: '#ff3860', accent2: '#ffb347' },
      { id: 'mint-stage', name: 'Mint Stage', accent: '#2ee6a8', accent2: '#38b6ff' },
      { id: 'violet-encore', name: 'Violet Encore', accent: '#b388ff', accent2: '#ff8fd1' },
      { id: 'sky-pop', name: 'Sky Pop', accent: '#38b6ff', accent2: '#7df9ff' },
      { id: 'mono-ink', name: 'Mono Ink', accent: '#f5f0ff', accent2: '#8b93b8' }
    ]
  };
});
