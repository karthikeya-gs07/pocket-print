// build-web.mjs — copy the web app into www/ for the iPhone app (Capacitor's webDir).
// The site itself is served straight from the repo root by GitHub Pages; www/ is only the app's copy.
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const out = join(root, 'www');
const FILES = ['index.html', 'style.css', 'app.js', 'printer.js', 'native-ble.js', 'manifest.webmanifest', 'sw.js', 'TEMPLATES.md'];
const DIRS = ['icons', 'templates', 'vendor'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of FILES) cpSync(join(root, f), join(out, f));
for (const d of DIRS) cpSync(join(root, d), join(out, d), { recursive: true });
console.log('Copied the web app into www/');
