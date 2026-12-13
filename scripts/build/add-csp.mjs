import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// Content-Security-Policy for the built dashboard pages, as a <meta> tag computed here because the
// inline script's hash depends on the build.
// The full dashboard keeps its application code in exactly one inline <script>, allowed by its
// SHA-256 hash; no nonce and no 'unsafe-inline' for scripts. Same-origin scripts (the hosted
// /_vercel/insights and /_vercel/speed-insights scripts) are allowed by 'self'.
// vercel.json adds the header-only directives (frame-ancestors) and Permissions-Policy.
// Run last: any later change to the inline script would invalidate the hash.

export function inlineScripts(html) {
  return [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)].filter(m => !/\ssrc=/i.test(m[1] || '')).map(m => m[2]);
}
export function scriptHash(source) {
  return `'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'`;
}
export function contentSecurityPolicy({ hashes = [] } = {}) {
  return [
    "default-src 'none'",
    `script-src 'self'${hashes.length ? ' ' + hashes.join(' ') : ''}`,
    // Inline style attributes (funnel and histogram bars) and the page's own <style> block.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    // The pages call only the same-origin /api/dashboard proxy (api/dashboard.mjs).
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'"
  ].join('; ');
}
export function withCsp(html, policy) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  if (/http-equiv="Content-Security-Policy"/i.test(html)) throw new Error('page already has a Content-Security-Policy meta tag');
  if (!/<meta charset="utf-8">/i.test(html)) throw new Error('charset meta anchor is missing');
  return html.replace(/<meta charset="utf-8">/i, m => m + meta);
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  for (const path of ['dist/index.html', 'dist/full.html']) {
    if (!existsSync(path)) throw new Error(`${path} is required`);
    const html = readFileSync(path, 'utf8');
    const scripts = inlineScripts(html);
    if (scripts.length !== 1) throw new Error(`${path} must have exactly one inline script (found ${scripts.length})`);
    writeFileSync(path, withCsp(html, contentSecurityPolicy({ hashes: scripts.map(scriptHash) })));
  }
}
