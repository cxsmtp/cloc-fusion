// Builds cloc-fusion.html: the whole tool as one HTML file that opens straight from disk, with no
// install and no hosting. The page's script is src/browser/main.js and everything it imports,
// bundled by esbuild (a build-time tool only; the page needs nothing). Run: node scripts/build-standalone.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { THEME_CSS } from '../src/report/theme.js';
import { UI_CSS } from '../src/ui/page.js';
import { VERSION } from '../src/version.js';
import { BRAND_CSS, BRAND_MARK } from '../src/report/brand.js';

const root = new URL('..', import.meta.url).pathname;
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
mkdirSync(`${root}dist`, { recursive: true });
const out = `${root}dist/standalone.js`;
execFileSync(npx, ['--yes', 'esbuild@0.25.10', 'src/browser/main.js', '--bundle', '--platform=browser', '--format=iife', '--target=es2022', '--alias:node:fs=./src/browser/fs-stub.js', `--outfile=${out}`, '--log-level=warning', '--legal-comments=none', ...(process.env.NO_MINIFY ? [] : ['--minify'])], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
let js = readFileSync(out, 'utf8');
rmSync(out);
// The script is inline: nothing in it may close the <script> element or open an HTML comment.
js = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

// No external scripts, styles, frames or form posts, and connections to https servers only.
// Inline scripts stay allowed: the full report the page opens (a blob: document) inherits this
// policy, and its scripts are made per scan, so they can't be listed by hash. The page itself
// builds its interface from DOM text nodes, never from HTML strings.
// STANDALONE_ALLOW_HTTP=1 builds a copy that also allows http, for tests against a local mock.
const connect = process.env.STANDALONE_ALLOW_HTTP ? 'connect-src https: http:' : 'connect-src https:';
const CSP = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'font-src data:', 'img-src data:', connect, "base-uri 'none'", "form-action 'none'"].join('; ');
const page = `<!doctype html>
<html lang="en" data-theme="light" data-accent="indigo">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="color-scheme" content="dark light">
<meta name="generator" content="cloc-fusion ${VERSION}">
<title>Checkmarx Fusion Planner</title>
<style>${THEME_CSS}${UI_CSS}${BRAND_CSS}
.note{display:flex;gap:10px;align-items:flex-start;margin-top:14px;padding:12px 14px;border-radius:14px;font-size:12.5px;color:var(--muted);border:1px solid var(--ng-glass-line);background:color-mix(in srgb,var(--surface-2) 70%,transparent)}
.note b{color:var(--text)}
.local{margin-top:16px;padding-top:14px;border-top:1px solid var(--ng-glass-line)}.local summary{cursor:pointer}.local .field{margin-top:14px}.local-list{list-style:none;padding:0;margin:14px 0 0;display:grid;gap:6px}.local-list li{display:flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid var(--ng-glass-line);border-radius:12px}.local-list li span{flex:0 1 auto;font-weight:600;overflow-wrap:anywhere}.local-list li small{flex:1}
</style>
</head>
<body>
<div class="aurora" aria-hidden="true"><i></i><i></i></div>
<header class="topbar"><div class="topbar-in">
<div class="brand">${BRAND_MARK}</div>
<span class="chip" id="version"></span>
<span class="chip path">one file · nothing to install</span>
<span class="spacer"></span>
<button type="button" id="import" class="sm" title="Load settings: a cloc-fusion.config.json, settings downloaded from a report, or a report">Import settings</button><input type="file" id="import-file" accept=".json,application/json" hidden>
<button type="button" id="export" class="sm" title="Save these settings as cloc-fusion.config.json (no tokens)">Export settings</button>
<button type="button" id="reset" class="sm ghost" title="Back to the defaults">Reset</button>
<button type="button" id="theme" class="sm icon-btn" title="Dark or light" aria-label="Dark or light"><svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor"/></svg></button>
</div></header>
<main class="wrap">
<div>
<section class="glass hero">
<div class="eyebrow">Fusion planner · runs in this browser</div>
<h1>How many <span class="grad">Fusion</span> credits do you need?</h1>
<p>Connect your Git platform, then press <b>Calculate Fusion credits</b>. Everything is counted in this page; your token stays in its memory and nothing is installed or hosted.</p>
</section>
<section class="glass card"><div class="card-h"><span class="step">1</span><h2>Connect</h2></div><p class="lede">Pick your platform and paste a token: <b>Create a token</b> opens the right page, and the access it needs is listed. Add more connections for more platforms. <b>No Git?</b> Add folders or zip files at the end of this step.</p><div id="connections"></div><div id="local"></div></section>
<details class="glass card options" id="options"><summary><span class="card-h"><span class="step">2</span><h2>Options <small>optional</small></h2></span><span class="lede">Fusion models and pricing, how often each repository is scanned, what counts as code, repository rules. The defaults suit most estates: open this only to change them.</span></summary>
<h3 class="sub">Fusion pricing</h3><p class="lede">Credits = 10K units of code × Fusion scans × the model's credits per 10K LOC. The estimate follows every change.</p><div id="pricing"></div>
<h3 class="sub">What counts</h3><p class="lede">What counts as code, and how far back to look at commits.</p><div id="settings"></div>
<h3 class="sub">Repository rules</h3><p class="lede">Pin a model or a number of scans for some repositories, or skip them. Patterns like <code>acme/payments-*</code> work.</p><div id="overrides"></div>
</details>
</div>
<aside class="side">
<section class="glass plan" id="plan"></section>
<section class="glass plan" id="progress" hidden></section>
<section class="glass plan" id="estimate"></section>
</aside>
<footer><span>cloc-fusion ${VERSION} · standalone page</span><span>Runs in this browser only · nothing leaves it except calls to your Git platforms</span></footer>
</main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p style="position:fixed;inset:auto 0 0;padding:16px;text-align:center;background:#7f1d1d;color:#fff">cloc-fusion needs JavaScript to run.</p></noscript>
<script>${js}</script>
</body>
</html>
`;
writeFileSync(`${root}cloc-fusion.html`, page);
console.log(`Built cloc-fusion.html (${(page.length / 1024).toFixed(0)} KB, version ${VERSION})`);
