import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(WEB_DIR, 'public');
const OUT_FILE = path.join(WEB_DIR, 'mousetrail-google-sites-embed.html');

function parseRelayUrl(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--relay-url' && argv[i + 1]) {
      return argv[i + 1].trim().replace(/\/+$/, '');
    }
    if (arg.startsWith('--relay-url=')) {
      return arg.slice('--relay-url='.length).trim().replace(/\/+$/, '');
    }
  }
  return '';
}

const relayUrl = parseRelayUrl(process.argv.slice(2));
if (relayUrl && !/^https?:\/\/\S+$/i.test(relayUrl)) {
  throw new Error(`Invalid --relay-url: ${relayUrl}`);
}

const htmlSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const cssSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'hud.css'), 'utf8');
const jsSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'telemetry-web.js'), 'utf8');

const inlineIcon =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23050a12'/%3E%3Ccircle cx='16' cy='16' r='10' fill='none' stroke='%2322f3ff' stroke-width='2.5'/%3E%3Ccircle cx='16' cy='16' r='3' fill='%23ff3385'/%3E%3C/svg%3E";

const safeCss = cssSrc.replace(/<\/style/gi, '<\\/style');
const safeJs = jsSrc.replace(/<\/script/gi, '<\\/script');
const bootPayload = JSON.stringify({
  relayBase: relayUrl,
  embeddedSingleFile: true,
});

let out = htmlSrc;
out = out.replace(
  '<html lang="en" data-theme="cyberpunk">',
  '<html lang="en" data-theme="cyberpunk" data-embed="1">'
);
out = out.replace(/\s*<link rel="manifest" href="\.\/manifest\.webmanifest">\r?\n?/, '\n');
out = out.replace(
  '<link rel="icon" href="./icon-192.png">',
  `<link rel="icon" href="${inlineIcon}">`
);
out = out.replace(
  '<link rel="stylesheet" href="./hud.css">',
  () => `<style>\n${safeCss}\n</style>`
);
out = out.replace(
  `<script>window.__MOUSETRAIL_WEB__ = window.__MOUSETRAIL_WEB__ || { relayBase: '' };</script>`,
  () => `<script>window.__MOUSETRAIL_WEB__ = ${bootPayload};</script>`
);
out = out.replace(
  '<script src="./telemetry-web.js" defer></script>',
  () => `<script>\n${safeJs}\n</script>`
);

if (out.includes('./hud.css') || out.includes('./telemetry-web.js')) {
  throw new Error('Embed build failed: unresolved relative stylesheet or script reference remains.');
}

fs.writeFileSync(OUT_FILE, out, 'utf8');
const sizeBytes = Buffer.byteLength(out, 'utf8');
if (sizeBytes >= 250 * 1024) {
  throw new Error(`Embed build exceeded 250 KB limit: ${sizeBytes} bytes`);
}

console.log(`Built ${OUT_FILE} (${sizeBytes} bytes, relayBase=${relayUrl || '(relative)'})`);
