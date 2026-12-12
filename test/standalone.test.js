// The standalone page (cloc-fusion.html): its browser engine, run here on Node's web streams, and
// the committed page itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { readTarGzWeb, readZipBytes, measureRepo, estimateFromLanguages, BYTES_PER_LINE, canInflateRaw } from '../src/browser/engine.js';
import { analyzeRepoApi } from '../src/apiengine.js';
import { startMockGitHub, tar } from '../bench/mock-github.js';
import { providerOf } from '../src/providers/index.js';
import { HttpError } from '../src/http.js';
import { VERSION } from '../src/version.js';
import { zip } from './zip.js';

const bodyOf = (bytes) => new Blob([bytes]).stream();

test('browser engine: .tar.gz read on web streams, with the decompression limit', async () => {
  const archive = gzipSync(tar([{ path: 'top/src/a.js', content: 'const a = 1;\n' }, { path: 'top/README.md', content: '# x\n' }]));
  const got = [];
  await readTarGzWeb(bodyOf(archive), { onEntry: () => true, onFile: (e, c) => got.push([e.path, new TextDecoder().decode(c)]), maxFileBytes: 1e6, maxArchiveBytes: 1e9 });
  assert.deepEqual(got, [['top/src/a.js', 'const a = 1;\n'], ['top/README.md', '# x\n']]);
  const bomb = gzipSync(tar([{ path: 'top/big.js', content: 'a'.repeat(8 * 1024 * 1024) }]));
  await assert.rejects(readTarGzWeb(bodyOf(bomb), { onEntry: () => true, onFile: () => {}, maxFileBytes: 1e6, maxArchiveBytes: 1024 * 1024 }), /larger than/);
});


test('browser engine: .zip read in memory (Azure DevOps), stored and deflated entries', async () => {
  const bytes = zip([{ path: 'src/a.js', content: 'let a;\nlet b;\n' }, { path: 'src/b.py', content: 'x = 1\n'.repeat(50) }, { path: 'docs/', content: '' }]);
  const got = {};
  const { entries } = await readZipBytes(bytes, { onEntry: () => true, onFile: (e, c) => (got[e.path] = new TextDecoder().decode(c)), maxFileBytes: 1e6, maxArchiveBytes: 1e9 });
  assert.equal(entries, 2);
  assert.equal(got['src/a.js'], 'let a;\nlet b;\n');
  // Deflated entries need DecompressionStream('deflate-raw'): every current browser, Node 21.2+.
  if (canInflateRaw) assert.equal(got['src/b.py'], 'x = 1\n'.repeat(50));
  else assert.equal(got['src/b.py'], undefined);
  await assert.rejects(readZipBytes(new Uint8Array(100), { onEntry: () => true, onFile: () => {}, maxFileBytes: 1e6, maxArchiveBytes: 1e9 }), /not a zip/);
});

test('browser engine measures like the API engine (same lines and commits)', async () => {
  const mock = await startMockGitHub({ orgs: 1, reposPerOrg: 3 });
  try {
    const conn = { name: 'gh', provider: 'github', apiUrl: mock.url, auth: { method: 'pat' } };
    const provider = providerOf('github');
    const api = provider.client(conn, { token: mock.token });
    const repos = await provider.listRepos(api, 'org0');
    for (const repo of repos) {
      const web = await measureRepo(repo, { session: { provider, api }, conn });
      const cli = await analyzeRepoApi(repo, { session: { provider, api }, conn, workDir: '/tmp' });
      assert.equal(web.loc, cli.loc, repo.fullName);
      assert.equal(web.commits, cli.commits, repo.fullName);
      assert.deepEqual(web.weekly, cli.weekly);
      assert.equal(web.locEstimated, false);
    }
    assert.equal(mock.stats.tokenLeaks, 0);
  } finally {
    await mock.close();
  }
});

test('browser engine: GitHub is counted exactly through the API; estimated only when the hourly limit would not allow it', async () => {
  const provider = providerOf('github');
  const files = [
    { path: 'src/app.js', type: 'blob', sha: 's1', size: 27 },
    { path: 'src/big.js', type: 'blob', sha: 's2', size: 9e6 },
    { path: 'docs', type: 'tree', sha: 't2' },
    { path: 'logo.png', type: 'blob', sha: 's3', size: 10 },
  ];
  const text = 'const a = 1;\nconst b = 2;\n';
  const make = ({ graphql = 'ok', truncated = false } = {}) => {
    const calls = [];
    const api = {
      url: (p) => `https://api.github.com${p}`,
      download: async (path, opts) => (calls.push(['rest', path, opts?.accept]), new Response(text)),
      get: async (path, opts) => {
        calls.push(['get', path]);
        if (path.includes('/git/trees/main?recursive=1')) return { truncated, tree: files };
        if (path.endsWith('/languages')) return { JavaScript: 45000, HTML: 4500, JSON: 90000 };
        if (path === 'https://api.github.com/graphql') {
          if (graphql === 'refused') throw Object.assign(new HttpError('GitHub: POST /graphql → HTTP 403'), { status: 403 });
          assert.match(opts.body.query, /f0:object\(expression:\$e0\)/);
          assert.equal(opts.body.variables.e0, 'main:src/app.js');
          return { data: { rateLimit: { remaining: graphql === 'low' ? 10 : 4990, resetAt: '2026-12-11T10:00:00Z' }, repository: { f0: { isBinary: false, isTruncated: false, text } } } };
        }
        return null;
      },
      paginate: async () => [],
    };
    return { api, calls };
  };
  const repo = { fullName: 'acme/web', defaultBranch: 'main' };
  const conn = { provider: 'github' };

  // GraphQL: 100 files a request; a file over the size limit is counted by its size, unread.
  let { api, calls } = make();
  let session = { provider, api };
  const m = await measureRepo(repo, { session, conn });
  assert.equal(m.locEstimated, false);
  assert.equal(m.readVia, 'files');
  assert.equal(m.code, 2 + Math.ceil(9e6 / 40));
  assert.equal(calls.filter((c) => c[0] === 'rest').length, 0);
  assert.equal(session.graphqlLeft, 4990);

  // GraphQL refused: each file through REST, raw.
  ({ api, calls } = make({ graphql: 'refused' }));
  session = { provider, api };
  const r = await measureRepo(repo, { session, conn });
  assert.equal(r.code, 2 + Math.ceil(9e6 / 40)); // the refused attempt counted nothing twice
  assert.deepEqual(calls.filter((c) => c[0] === 'rest'), [['rest', '/repos/acme/web/git/blobs/s1', 'application/vnd.github.raw']]);
  assert.equal(session.noGraphql, true);

  // The hourly limit nearly used up: estimated from the language statistics, with the reason.
  ({ api, calls } = make({ graphql: 'low' }));
  session = { provider, api, graphqlLeft: 10 };
  const e = await measureRepo(repo, { session, conn });
  assert.equal(e.locEstimated, true);
  assert.equal(e.engine, 'estimate');
  assert.equal(e.loc, Math.round(45000 / BYTES_PER_LINE) + Math.round(4500 / BYTES_PER_LINE)); // code + markup; JSON is data
  assert.match(e.estimateReason, /hourly API limit/);

  // Too many files to list in one go: estimated too.
  ({ api } = make({ truncated: true }));
  const t = await measureRepo(repo, { session: { provider, api }, conn });
  assert.equal(t.locEstimated, true);
  assert.match(t.estimateReason, /100,000 files/);

  const est = await estimateFromLanguages(api, repo, { countCategories: ['code'] });
  assert.equal(est.loc, 1000);
  assert.equal(est.mainLanguage, 'JavaScript');
  // Platforms whose archives a page may read: a failure there is an error, not an estimate.
  const refused = { ...api, download: async () => Promise.reject(new HttpError('could not reach bitbucket.acme.test (Failed to fetch)')) };
  await assert.rejects(measureRepo({ ...repo, project: 'P', name: 'web' }, { session: { provider: providerOf('bitbucket-server'), api: refused }, conn: { provider: 'bitbucket-server', apiUrl: 'https://bitbucket.acme.test' } }), /could not reach/);
});

test('browser engine: GitLab is read file by file (its archive endpoint refuses browsers), lines exact', async () => {
  const provider = providerOf('gitlab');
  const files = {
    a1: ['src/app.js', 'const a = 1;\n// note\nconst b = 2;\n'],
    a2: ['node_modules/x/index.js', 'var x = 1;\n'.repeat(40)],
    a3: ['README.md', '# hi\n'],
    a4: ['big.min.js', 'x'],
  };
  const fetched = [];
  const api = {
    paginate: async (path) => {
      assert.match(path, /^\/projects\/42\/repository\/tree\?recursive=true&per_page=100&pagination=keyset&ref=main$/);
      return [{ type: 'tree', path: 'src' }, ...Object.entries(files).map(([id, [path]]) => ({ type: 'blob', id, path }))];
    },
    download: async (path) => {
      if (/archive/.test(path)) throw new Error('the archive must not be requested');
      const id = path.match(/\/blobs\/(\w+)\/raw$/)[1];
      fetched.push(files[id][0]);
      return new Response(files[id][1]);
    },
    url: (path) => `https://gitlab.example.com/api/v4${path}`,
    // An older server: no GraphQL blobs, so every file is read on its own.
    get: async (url) => {
      assert.equal(url, 'https://gitlab.example.com/api/graphql');
      throw Object.assign(new Error('GitLab: POST /api/graphql → HTTP 404'), { status: 404 });
    },
  };
  const session = { provider: { ...provider, commits: async () => ({ commits: [], lastCommitAt: null }) }, api };
  const m = await measureRepo({ id: 42, fullName: 'acme/api', defaultBranch: 'main' }, { session, conn: { provider: 'gitlab' } });
  assert.equal(m.engine, 'browser');
  assert.equal(m.locEstimated, false);
  assert.equal(m.loc, 2, 'code lines of src/app.js');
  assert.equal(m.treeFiles, 4);
  // Only files that count are read: no dependencies, no excluded minified files.
  assert.deepEqual(fetched.sort(), ['README.md', 'src/app.js']);
});

test('browser engine: GitLab files are read 100 per GraphQL request, with halves on failure and raw for the rest', async () => {
  const provider = providerOf('gitlab');
  const { GITLAB_BATCH } = await import('../src/browser/engine.js');
  // 250 files that count, one binary, one that GraphQL does not return as text, one too big.
  const tree = [];
  for (let i = 0; i < 250; i++) tree.push({ type: 'blob', id: `f${i}`, path: `src/f${i}.js` });
  tree.push({ type: 'blob', id: 'bin', path: 'src/bin.js' }, { type: 'blob', id: 'raw', path: 'src/raw.js' }, { type: 'blob', id: 'huge', path: 'src/huge.js' });
  const posts = [];
  const raw = [];
  let failOnce = true;
  const api = {
    url: (path) => `https://gitlab.com/api/v4${path}`,
    paginate: async () => tree,
    download: async (path) => {
      raw.push(path);
      assert.match(path, /\/blobs\/raw\/raw$/);
      return new Response('const r = 1;\n');
    },
    get: async (url, { method, body }) => {
      assert.equal(url, 'https://gitlab.com/api/graphql');
      assert.equal(method, 'POST');
      assert.match(body.query, /^query\(/, 'a query, never a mutation');
      assert.equal(body.variables.p, 'acme/api');
      assert.equal(body.variables.ref, 'main');
      posts.push(body.variables.paths.length);
      assert.ok(body.variables.paths.length <= GITLAB_BATCH);
      // The first request fails once (too big an answer): it is retried as two halves.
      if (failOnce) {
        failOnce = false;
        throw Object.assign(new Error('GitLab: POST /api/graphql → HTTP 502'), { status: 502 });
      }
      const nodes = body.variables.paths.map((path) =>
        path === 'src/bin.js' ? { path, rawSize: 4, rawTextBlob: 'a\0b\n' }
        : path === 'src/raw.js' ? { path, rawSize: 13, rawTextBlob: null }
        : path === 'src/huge.js' ? { path, rawSize: 9 * 1024 * 1024, rawTextBlob: null }
        : { path, rawSize: 12, rawTextBlob: 'const a = 1;\n' });
      return { data: { project: { repository: { blobs: { nodes } } } } };
    },
  };
  const session = { provider: { ...provider, commits: async () => ({ commits: [], lastCommitAt: null }) }, api };
  const m = await measureRepo({ id: 42, fullName: 'acme/api', defaultBranch: 'main' }, { session, conn: { provider: 'gitlab' } });
  assert.equal(m.treeFiles, 253);
  assert.equal(m.locEstimated, false);
  // 250 one-line files + the raw one + the huge one counted from its size; the binary one skipped.
  assert.equal(m.files, 252);
  assert.ok(m.loc > 251);
  // 253 files: 3 batches of at most 100, the first split into halves after its failure.
  // (two run at a time, so in any order)
  assert.deepEqual(posts.sort((a, b) => a - b), [50, 50, 53, 100, 100]);
  assert.equal(raw.length, 1, 'only the file GraphQL did not return is read raw');
});

test('cloc-fusion.html is built from this version and its script parses', () => {
  const html = readFileSync(new URL('../cloc-fusion.html', import.meta.url), 'utf8');
  assert.match(html, new RegExp(`<meta name="generator" content="cloc-fusion ${VERSION.replace(/\./g, '\\.')}">`), 'rebuild it: node scripts/build-standalone.mjs');
  assert.match(html, /Content-Security-Policy/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Function(scripts[0][1]));
  assert.ok(!/https?:\/\/(?!127\.0\.0\.1)[^"' )]*\.(js|css)["' )]/.test(html.replace(/<script>[\s\S]*<\/script>/, '')), 'no external scripts or styles');
});

test('the page and the report carry the Checkmarx logo and use the system font', async () => {
  const { toHtml } = await import('../src/report/html.js');
  const { buildReport } = await import('../src/report/build.js');
  const { normalizeConfig } = await import('../src/config.js');
  const report = toHtml(buildReport(normalizeConfig({}), []));
  const page = readFileSync(new URL('../cloc-fusion.html', import.meta.url), 'utf8');
  for (const html of [report, page]) {
    assert.match(html, /<svg class="cx-logo"[^>]*aria-label="Checkmarx"/);
    assert.match(html, /--font:-apple-system,BlinkMacSystemFont/);
    assert.ok(!/@font-face/.test(html), 'no embedded fonts');
    assert.ok(!html.includes('cloc·<b>fusion</b>'));
  }
});

test('browser engine: a GitHub repository with no commits (409 "Git Repository is empty") is empty, not failed', async () => {
  const provider = providerOf('github');
  const api = {
    url: (p) => `https://api.github.com${p}`,
    get: async (path, opts = {}) => {
      if (/git\/trees|\/commits/.test(path)) {
        if (opts.emptyOn?.includes(409)) return null;
        throw new Error(`GitHub: GET ${path} → HTTP 409: Git Repository is empty.`);
      }
      return null;
    },
    paginate: async (path, opts = {}) => {
      if (opts.emptyOn?.includes(409)) return [];
      throw new Error('HTTP 409');
    },
  };
  const timing = {};
  const m = await measureRepo({ fullName: 'acme/new', defaultBranch: 'main' }, { session: { provider, api }, conn: { provider: 'github' }, timing });
  assert.equal(m.empty, true);
  assert.equal(m.loc, 0);
  assert.equal(m.commits, 0);
  assert.ok(timing.history >= 0 && timing.lines >= 0, 'time spent on each part is recorded');
});
