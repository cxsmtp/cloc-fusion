// The standalone page (cloc-fusion.html): its browser engine, run here on Node's web streams, and
// the committed page itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, deflateRawSync } from 'node:zlib';
import { readTarGzWeb, readZipBytes, measureRepo, estimateFromLanguages, BYTES_PER_LINE, canInflateRaw } from '../src/browser/engine.js';
import { analyzeRepoApi } from '../src/apiengine.js';
import { startMockGitHub, tar } from '../bench/mock-github.js';
import { providerOf } from '../src/providers/index.js';
import { HttpError } from '../src/http.js';
import { VERSION } from '../src/version.js';

const bodyOf = (bytes) => new Blob([bytes]).stream();

test('browser engine: .tar.gz read on web streams, with the decompression limit', async () => {
  const archive = gzipSync(tar([{ path: 'top/src/a.js', content: 'const a = 1;\n' }, { path: 'top/README.md', content: '# x\n' }]));
  const got = [];
  await readTarGzWeb(bodyOf(archive), { onEntry: () => true, onFile: (e, c) => got.push([e.path, new TextDecoder().decode(c)]), maxFileBytes: 1e6, maxArchiveBytes: 1e9 });
  assert.deepEqual(got, [['top/src/a.js', 'const a = 1;\n'], ['top/README.md', '# x\n']]);
  const bomb = gzipSync(tar([{ path: 'top/big.js', content: 'a'.repeat(8 * 1024 * 1024) }]));
  await assert.rejects(readTarGzWeb(bodyOf(bomb), { onEntry: () => true, onFile: () => {}, maxFileBytes: 1e6, maxArchiveBytes: 1024 * 1024 }), /larger than/);
});

/** A minimal zip writer (stored and deflated entries), for the reader under test. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [i, f] of files.entries()) {
    const name = Buffer.from(f.path);
    const raw = Buffer.from(f.content);
    const deflate = i % 2 === 1;
    const data = deflate ? deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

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

test('browser engine: when GitHub refuses the archive, lines are estimated and marked so', async () => {
  const provider = providerOf('github');
  const calls = [];
  const api = {
    download: async () => {
      throw new HttpError('GitHub: could not reach codeload.github.com (Failed to fetch)');
    },
    get: async (path) => (calls.push(path), path.endsWith('/languages') ? { JavaScript: 45000, HTML: 4500, JSON: 90000, Unknown: 999 } : null),
    paginate: async () => [],
  };
  const session = { provider, api };
  const repo = { fullName: 'acme/web', defaultBranch: 'main' };
  const m = await measureRepo(repo, { session, conn: { provider: 'github' } });
  assert.equal(m.locEstimated, true);
  assert.equal(m.engine, 'estimate');
  assert.equal(m.loc, Math.round(45000 / BYTES_PER_LINE) + Math.round(4500 / BYTES_PER_LINE)); // code + markup; JSON is data
  assert.equal(session.archiveBlocked, true);
  // Later repositories skip the refused download.
  await measureRepo({ ...repo, fullName: 'acme/api' }, { session, conn: { provider: 'github' } });
  assert.ok(calls.includes('/repos/acme/api/languages'));
  const est = await estimateFromLanguages(api, repo, { countCategories: ['code'] });
  assert.equal(est.loc, 1000);
  assert.equal(est.mainLanguage, 'JavaScript');
  // Other platforms allow their archives: a failure there is an error, not an estimate.
  await assert.rejects(measureRepo(repo, { session: { provider: providerOf('bitbucket'), api }, conn: { provider: 'bitbucket' } }), /could not reach/);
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
