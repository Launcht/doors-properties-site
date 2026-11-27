#!/usr/bin/env node
/**
 * Prerender the public routes into real HTML at build time. Runs after `vite build`.
 *
 * WHY. Until 27/11/2026 every address on www.doors-properties.com served the same
 * empty shell: `<div id="root"></div>`, the home page's title, and a canonical to the
 * home page, /register/ and /legal/ included. Google renders JavaScript later; the
 * answer engines' crawlers (OAI-SearchBot, PerplexityBot, Claude-SearchBot) and every
 * link-preview fetcher read the served HTML only, so to them the site had no words.
 * Standard: kb/strategies/seo/ai-search-and-seo-standard.md, A1.
 *
 * HOW. Each public route is loaded in a real browser, the painted page is read back
 * out, and written as that route's own file. Nothing is re-authored here: the words,
 * the title and the description are exactly what the live app shows and sets (useSeo),
 * so the served file and the running app can never disagree. Same mechanism as
 * ParallaxAI's scripts/prerender-static.mjs.
 *
 * WHAT A VISITOR SEES DOES NOT CHANGE. main.tsx uses createRoot (not hydrate), which
 * clears the root and draws the app exactly as before; the prerendered markup is what
 * shows for the moment before the script runs, and what a reader with no script reads.
 * The cookie card is deliberately not captured (consent is pre-set in the capture
 * browser), and every Reveal is scrolled into its shown state first, so the static page
 * never hides text behind an animation that will not run.
 *
 * Folder form (/legal/), because GitHub Pages serves folders and 301s the slashless
 * address. Private routes get the bare shell with noindex. 404.html is the bare shell,
 * which GitHub Pages serves with a real 404 status.
 *
 * Strict: any failure exits non-zero and the build fails, because a silently skipped
 * prerender ships a site that looks perfect to a person and empty to a crawler.
 * PRERENDER_MIN_CHARS raises every floor, so the refusal can be watched happening.
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ORIGIN = 'https://www.doors-properties.com';
const BASE = (process.env.VITE_BASE || '/').replace(/\/?$/, '/');

/** Public routes. `min` is the floor of visible characters a real paint clears. */
const PUBLIC = [
  { route: '/', min: 2500 },
  { route: '/register/', min: 400 },
  { route: '/legal/', min: 3000 },
];

/** Private routes: the bare shell, noindex. Titles match each page's own useSeo. */
const PRIVATE = [
  { route: '/portal/', title: 'Your portal | DOORS Properties' },
  { route: '/studio/', title: 'Studio | DOORS Properties' },
  { route: '/signin/', title: 'Sign in | DOORS Properties' },
];

/** The phone as the footer shows it, and as schema wants it. */
const PHONE = { shown: '082 458 3334', e164: '+27824583334' };

const FLOOR_OVERRIDE = Number(process.env.PRERENDER_MIN_CHARS) || 0;

const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.txt': 'text/plain', '.xml': 'application/xml', '.ico': 'image/x-icon',
};

function fail(msg) {
  console.error(`PRERENDER FAILED: ${msg}`);
  process.exit(1);
}

/** Tags that belong to one route. Removed from the shell, then written per route. */
const ROUTE_TAGS = [
  /<title>[\s\S]*?<\/title>\s*/i,
  /<meta\s+name="description"[^>]*>\s*/gi,
  /<meta\s+name="robots"[^>]*>\s*/gi,
  /<link\s+rel="canonical"[^>]*>\s*/gi,
  /<meta\s+property="og:(?:title|description|url)"[^>]*>\s*/gi,
  /<meta\s+name="twitter:(?:title|description)"[^>]*>\s*/gi,
];

function stripRouteTags(html) {
  let out = html;
  for (const re of ROUTE_TAGS) out = out.replace(re, '');
  return out;
}

function headFor({ title, description, canonical, noindex }) {
  const lines = [`<title>${esc(title)}</title>`];
  if (noindex) {
    lines.push('<meta name="robots" content="noindex, nofollow" />');
  } else {
    lines.push(
      `<meta name="description" content="${esc(description)}" />`,
      '<meta name="robots" content="index, follow, max-image-preview:large" />',
      `<link rel="canonical" href="${esc(canonical)}" />`,
      `<meta property="og:title" content="${esc(title)}" />`,
      `<meta property="og:description" content="${esc(description)}" />`,
      `<meta property="og:url" content="${esc(canonical)}" />`,
      `<meta name="twitter:title" content="${esc(title)}" />`,
      `<meta name="twitter:description" content="${esc(description)}" />`,
      `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': `${canonical}#webpage`,
        url: canonical,
        name: title,
        description,
        isPartOf: { '@id': `${ORIGIN}/#website` },
        about: { '@id': `${ORIGIN}/#organisation` },
        inLanguage: 'en-ZA',
      }).replace(/</g, '\\u003c')}</script>`,
    );
  }
  return '    ' + lines.join('\n    ') + '\n  </head>';
}

function write(route, html) {
  const out = route === '/' ? path.join(DIST, 'index.html') : path.join(DIST, route, 'index.html');
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, html);
  return path.relative(ROOT, out);
}

function startServer(shell) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
    if (p.startsWith(BASE)) p = '/' + p.slice(BASE.length);
    const file = path.join(DIST, p);
    let isFile = false;
    try { isFile = file.startsWith(DIST) && statSync(file).isFile(); } catch { isFile = false; }
    if (!isFile) {
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(shell);
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function launch() {
  const { chromium } = await import('playwright-core');
  const tries = [];
  if (process.env.CHROME_PATH) tries.push({ executablePath: process.env.CHROME_PATH });
  tries.push({ channel: 'chrome' }, { channel: 'msedge' });
  for (const opts of tries) {
    try {
      return await chromium.launch({ headless: true, ...opts });
    } catch (e) {
      console.warn(`  browser ${JSON.stringify(opts)} unavailable: ${String(e.message).split('\n')[0]}`);
    }
  }
  fail('no Chrome or Edge to render with. Set CHROME_PATH.');
}

async function main() {
  const shellPath = path.join(DIST, 'index.html');
  if (!existsSync(shellPath)) fail('dist/index.html missing - run vite build first.');
  const built = readFileSync(shellPath, 'utf8');
  if (!/<div id="root"><\/div>/.test(built)) fail('dist/index.html is not the empty shell (already prerendered?).');
  if (!/application\/ld\+json/.test(built)) fail('the site graph is missing from index.html.');
  const bare = stripRouteTags(built);

  // Private routes and the 404 page: the shell, noindex, own title.
  for (const { route, title } of PRIVATE) {
    console.log(`  ${route.padEnd(12)} shell, noindex -> ${write(route, bare.replace('</head>', headFor({ title, noindex: true })))}`);
  }
  writeFileSync(path.join(DIST, '404.html'), bare.replace('</head>', headFor({ title: 'Page not found | DOORS Properties', noindex: true })));
  console.log('  404.html     shell, noindex');

  const server = await startServer(built);
  const local = `http://127.0.0.1:${server.address().port}`;
  const browser = await launch();
  const results = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    // A decided visitor: the cookie card stays closed, so it is not baked into the page.
    await context.addInitScript(() => {
      try {
        localStorage.setItem('doors.consent', JSON.stringify({
          necessary: true, preferences: false, analytics: false, at: new Date().toISOString(), version: 1,
        }));
      } catch { /* ignore */ }
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    for (const { route, min } of PUBLIC) {
      const floor = Math.max(min, FLOOR_OVERRIDE);
      const url = local + BASE.replace(/\/$/, '') + route;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
      await page.waitForFunction(
        (m) => (document.getElementById('root')?.innerText || '').trim().length > m,
        floor, { timeout: 30000, polling: 250 },
      ).catch(() => {});
      // Walk the page so every Reveal fires, then return to the top.
      await page.evaluate(async () => {
        const step = Math.max(300, Math.floor(window.innerHeight * 0.6));
        for (let y = 0; y < document.body.scrollHeight; y += step) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 120));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(1500);

      const cap = await page.evaluate(() => {
        const root = document.getElementById('root');
        const attr = (sel, a) => document.querySelector(sel)?.getAttribute(a) || '';
        return {
          html: root ? root.innerHTML : '',
          text: root ? root.innerText.trim() : '',
          h1: root ? root.querySelectorAll('h1').length : 0,
          cookieCard: !!document.getElementById('cookie-notice-heading'),
          hidden: [...document.querySelectorAll('#root [style*="opacity: 0"]')].length,
          title: document.title,
          description: attr('meta[name="description"]', 'content'),
          canonical: attr('link[rel="canonical"]', 'href'),
          robots: attr('meta[name="robots"]', 'content'),
        };
      });

      if (cap.text.length < floor) fail(`${route} painted ${cap.text.length} characters (floor ${floor}) - the unrendered shell.`);
      if (cap.h1 !== 1) fail(`${route} has ${cap.h1} H1 elements, expected exactly 1.`);
      if (cap.cookieCard) fail(`${route}: the cookie card was captured.`);
      if (cap.hidden) fail(`${route}: ${cap.hidden} element(s) still at opacity 0 after the scroll.`);
      if (!cap.title || !cap.description) fail(`${route}: no title or no description set by the page.`);
      if (/noindex/i.test(cap.robots)) fail(`${route}: the page marks itself noindex but is listed as public.`);
      const canonical = ORIGIN + route;
      if (cap.canonical !== canonical) fail(`${route}: the app sets canonical ${cap.canonical}, the file would say ${canonical}.`);

      const port = server.address().port;
      const body = cap.html.replace(new RegExp(`https?://127\\.0\\.0\\.1:${port}`, 'g'), '');
      if (/127\.0\.0\.1|localhost/.test(body)) fail(`${route}: a local address survived in the markup.`);

      // Markup states only what the page shows: the phone joins the organisation on
      // the pages whose visible text carries it (the footer), and nowhere else.
      let shell = bare;
      if (cap.text.replace(/\s+/g, ' ').includes(PHONE.shown)) {
        const before = shell;
        shell = shell.replace('"@id": "https://www.doors-properties.com/#organisation",',
          `"@id": "https://www.doors-properties.com/#organisation",
      "telephone": "${PHONE.e164}",`);
        if (shell === before) fail('could not find the organisation node to add the phone to.');
      }
      const html = shell
        .replace('</head>', headFor({ title: cap.title, description: cap.description, canonical }))
        .replace('<div id="root"></div>', `<div id="root">${body}</div>`);
      results.push({ route, chars: cap.text.length, file: write(route, html), title: cap.title });
    }
    if (errors.length) fail(`script errors while rendering: ${errors.join(' | ')}`);
  } finally {
    await browser.close();
    server.close();
  }
  for (const r of results) console.log(`  ${r.route.padEnd(12)} ${String(r.chars).padStart(6)} chars  "${r.title}" -> ${r.file}`);
  console.log(`prerendered ${results.length} public routes, ${PRIVATE.length} private shells, 404.html (base ${BASE})`);
}

main().catch((e) => fail(e.stack || e.message));
