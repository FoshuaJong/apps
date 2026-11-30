// Builds ./dist for the standalone Pages site from ../thirty-six (the one source of truth).
// Run from anywhere: node thirty-six-site/build.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'thirty-six');
const dist = process.env.THIRTY_SIX_DIST || join(here, 'dist');
const EXCLUDE = new Set(['tests', 'CLAUDE.md']);

if (!existsSync(join(src, 'index.html'))) {
  console.error(`build: ${src}/index.html not found`);
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(src, join(dist, 'thirty-six'), {
  recursive: true,
  filter: (path) => !EXCLUDE.has(basename(path)),
});

// Mark the page as the standalone build (hides the lobby's "back to apps" link).
const indexPath = join(dist, 'thirty-six', 'index.html');
const html = readFileSync(indexPath, 'utf8');
if (!html.includes('<meta charset="UTF-8">')) {
  console.error('build: expected <meta charset="UTF-8"> in index.html to anchor the standalone flag');
  process.exit(1);
}
writeFileSync(indexPath, html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <meta name="standalone" content="1">'));

// Root and the short link go to the app; room links are served by the app page,
// which reads the code from the URL (same as the apps Worker does).
writeFileSync(join(dist, '_redirects'), [
  '/            /thirty-six/  302',
  '/36          /thirty-six/  302',
  '/thirty-six/r/*  /thirty-six/  200',
  '',
].join('\n'));

// Keep it out of search results, so searching for it doesn't turn up anything.
writeFileSync(join(dist, '_headers'), [
  '/*',
  '  X-Robots-Tag: noindex, nofollow',
  '',
].join('\n'));
writeFileSync(join(dist, 'robots.txt'), 'User-agent: *\nDisallow: /\n');

// Refuse to produce a build that names the owner or points back at the personal sites.
const LEAK_RE = /fong|joshua/i;
const leaks = [];
(function scan(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) scan(path);
    else if (LEAK_RE.test(readFileSync(path, 'utf8'))) leaks.push(path);
  }
})(dist);
if (leaks.length) {
  console.error('build: these files mention fong/joshua, fix them before deploying:\n  ' + leaks.join('\n  '));
  process.exit(1);
}

console.log(`build: wrote ${dist}`);
