/** Builds dist/: the whole app as static files for GitHub Pages or any static host. No AWS, no server. */
import { cp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'dist');
await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'web'), { recursive: true });
await cp(join(root, 'public'), out, { recursive: true });
await cp(join(root, 'src'), join(out, 'src'), { recursive: true });
for (const name of ['boot.mjs', 'backend.mjs', 'agents.mjs', 'buffer.mjs', 'shims'])
  await cp(join(root, 'web', name), join(out, 'web', name), { recursive: true });
for (const name of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png'])
  await cp(join(root, 'web', name), join(out, name));

// Point the server-only imports at their browser stand-ins.
const importMap = JSON.stringify({
  imports: {
    'node:crypto': './web/shims/crypto.mjs',
    'node:fs/promises': './web/shims/node-files.mjs',
    'node:path': './web/shims/node-files.mjs',
    './src/mcp.mjs': './web/shims/mcp.mjs',
  },
});
const hash = createHash('sha256').update(importMap).digest('base64');
const csp = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${hash}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  // Only used when a visitor adds their own AI: its address over HTTPS, or a model on their own computer.
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

let html = await readFile(join(out, 'index.html'), 'utf8');
// Relative paths, so the site also works under a project path such as /sophia/.
html = html.replace(/(href|src)="\/(?!\/)/g, '$1="./');
const appScript = '<script src="./app.js" defer></script>';
if (!html.includes(appScript)) throw new Error('index.html no longer loads app.js the way this build expects.');
html = html.replace(appScript, `<script type="module" src="./web/boot.mjs"></script>\n    ${appScript}`);
html = html.replace(
  '<meta charset="utf-8" />',
  `<meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <script type="importmap">${importMap}</script>
    <link rel="manifest" href="./manifest.webmanifest" />`,
);
await writeFile(join(out, 'index.html'), html);

const files = [];
const version = createHash('sha256');
for (const entry of (await readdir(out, { recursive: true, withFileTypes: true }))
  .filter(item => item.isFile())
  .map(item => join(item.parentPath, item.name))
  .sort()) {
  files.push('./' + relative(out, entry).split('\\').join('/'));
  version.update(await readFile(entry));
}
const worker = (await readFile(join(root, 'web', 'sw.js'), 'utf8'))
  .replace("'sophia-__VERSION__'", `'sophia-${version.digest('hex').slice(0, 12)}'`)
  .replace('const FILES = __FILES__;', `const FILES = ${JSON.stringify(['./', ...files])};`);
await writeFile(join(out, 'sw.js'), worker);
await writeFile(join(out, '.nojekyll'), '');
console.log(`Built dist/ with ${files.length} files.`);
