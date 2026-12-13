// Step 1 of `npm run build` (what Vercel runs): copy the dashboard source in web/ to dist/.
// web/index.html is the whole page; the later steps only inline the logo and stamp the favicon
// (cache-bust-dashboard-assets.mjs) and add the Content-Security-Policy (add-csp.mjs).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

if (!existsSync('web/index.html')) {
  throw new Error('web/index.html is required');
}

// The page calls the same-origin /api/dashboard proxy (api/dashboard.mjs), which reads
// APPLYGO_DASHBOARD_API_URL at run time. When the variable is also present at build time it is
// checked here, so a malformed value fails the build instead of every dashboard request.
const dashboardApi = process.env.APPLYGO_DASHBOARD_API_URL;
if (dashboardApi && !/^https:\/\/[a-z0-9-]+\.compute\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech\/?$/i.test(dashboardApi)) {
  throw new Error('APPLYGO_DASHBOARD_API_URL must be a Neon Functions HTTPS URL');
}

// Only files the site serves go to dist/: not the folder README, the tests, or search-status.js
// (inlined below).
const notServed = new Set(['README.md', 'tests', 'search-status.js']);
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('web', 'dist', { recursive: true, filter: (source) => !notServed.has(basename(source)) });

// The search-status view model is a separate, unit-tested module (web/tests/search-status.test.mjs).
// It is inlined so the page keeps exactly one inline script, which the CSP allows by its hash.
const indexPath = 'dist/index.html';
const searchStatusMarker = '/*@applygo:search-status*/';
let html = readFileSync(indexPath, 'utf8');
if (html.split(searchStatusMarker).length !== 2) throw new Error('search status anchor is missing or not unique');
html = html.replace(searchStatusMarker, () => readFileSync('web/search-status.js', 'utf8'));
writeFileSync(indexPath, html);
