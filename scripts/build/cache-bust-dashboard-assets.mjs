import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const indexPath = 'dist/index.html';
const logoPath = 'dist/applygo-logo.png';
const logoNeedle = 'src="/applygo-logo.png"';
const mark = { path: 'dist/applygo-mark.png', needle: 'href="/applygo-mark.png"', url: '/applygo-mark.png' };

if (!existsSync(indexPath)) throw new Error('dist/index.html is required');
if (!existsSync(logoPath)) throw new Error(`${logoPath} is required`);
if (!existsSync(mark.path)) throw new Error(`${mark.path} is required`);

let html = readFileSync(indexPath, 'utf8');

// Keep the visible ApplyGo logo inside the HTML. This avoids a second browser
// request for the header image and prevents a corrupt/stale CDN image response
// from turning the brand into a broken-image box on Safari/Chrome.
const logoBytes = readFileSync(logoPath);
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
if (logoBytes.length < 100 || !logoBytes.subarray(0, 8).equals(pngSignature)) {
  throw new Error('ApplyGo logo is not a valid PNG payload');
}
if (!html.includes(logoNeedle)) throw new Error(`dashboard asset anchor missing: ${logoNeedle}`);
const logoDataUrl = `data:image/png;base64,${logoBytes.toString('base64')}`;
html = html.replaceAll(logoNeedle, `src="${logoDataUrl}"`);

// The favicon is non-critical UI, but still gets a content hash so browser
// caches cannot pin an obsolete version indefinitely.
const markBytes = readFileSync(mark.path);
const hash = createHash('sha256').update(markBytes).digest('hex').slice(0, 12);
if (!html.includes(mark.needle)) throw new Error(`dashboard asset anchor missing: ${mark.needle}`);
html = html.replaceAll(mark.needle, mark.needle.replace(mark.url, `${mark.url}?v=${hash}`));

writeFileSync(indexPath, html);


// A copy at a fixed address (/full.html), kept for links made when the phone page existed.
writeFileSync('dist/full.html',html);
