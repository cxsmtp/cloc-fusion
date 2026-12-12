// Speed: a repository's history and lines are read at the same time, and numbered lists that name
// their last page are read several pages at a time, in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, numberedPages } from '../src/http.js';
import { startMockGitHub } from '../bench/mock-github.js';
import { providerOf } from '../src/providers/index.js';
import { measureRepo } from '../src/browser/engine.js';
import { analyzeRepoApi } from '../src/apiengine.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('numberedPages: pages 2..last of the same list, or null when the list cannot be planned', () => {
  const res = (link) => ({ headers: { get: () => link } });
  const next = 'https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=2';
  assert.deepEqual(numberedPages(next, res('<https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=2>; rel="next", <https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=4>; rel="last"')), [
    next,
    'https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=3',
    'https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=4',
  ]);
  assert.equal(numberedPages(next, res('<x>; rel="next"')), null, 'no last page');
  assert.equal(numberedPages('https://api.x.test/l?cursor=abc', res('<https://api.x.test/l?page=9>; rel="last"')), null, 'cursor list');
  assert.equal(numberedPages(next, res('<https://api.x.test/other?sha=main&per_page=100&page=4>; rel="last"')), null, 'another list');
  assert.equal(numberedPages(next, res('<https://api.x.test/repos/a/b/commits?sha=main&per_page=100&page=5000>; rel="last"')), null, 'too many to plan');
});

test('paginate reads numbered pages several at a time and keeps their order', async () => {
  const per = 10;
  const total = 95;
  let inFlight = 0;
  let peak = 0;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    const p = Number(u.searchParams.get('page')) || 1;
    inFlight++;
    peak = Math.max(peak, inFlight);
    await sleep(p === 3 ? 30 : 5); // a slow page must not change the order
    inFlight--;
    const items = Array.from({ length: Math.max(0, Math.min(per, total - (p - 1) * per)) }, (_, i) => (p - 1) * per + i);
    const link = (k) => { const c = new URL(u); c.searchParams.set('page', String(k)); return c; };
    const headers = new Headers({ 'content-type': 'application/json' });
    if (p * per < total) headers.set('link', `<${link(p + 1)}>; rel="next", <${link(Math.ceil(total / per))}>; rel="last"`);
    return new Response(JSON.stringify(items), { status: 200, headers });
  };
  const api = new ApiClient({ name: 'T', baseUrl: 'https://api.x.test', fetchImpl });
  const all = await api.paginate('/items?per_page=10');
  assert.deepEqual(all, Array.from({ length: total }, (_, i) => i));
  assert.ok(peak > 1 && peak <= 4, `pages at once: ${peak}`);
  assert.deepEqual(await api.paginate('/items?per_page=10', { max: 25 }), Array.from({ length: 25 }, (_, i) => i));
});

test('history and lines are read at the same time (page and command line), with the same results', async () => {
  const mock = await startMockGitHub({ orgs: 1, reposPerOrg: 1, latencyMs: 150 });
  try {
    const conn = { name: 'gh', provider: 'github', apiUrl: mock.url, auth: { method: 'pat' } };
    const provider = providerOf('github');
    const api = provider.client(conn, { token: mock.token });
    const [repo] = await provider.listRepos(api, 'org0');
    // One after another this takes at least 6 round trips (4 history pages, tree, files): 900 ms.
    let t = Date.now();
    const web = await measureRepo(repo, { session: { provider, api }, conn });
    const webMs = Date.now() - t;
    t = Date.now();
    const cli = await analyzeRepoApi(repo, { session: { provider, api }, conn, workDir: '/tmp' });
    assert.equal(web.loc, cli.loc);
    assert.equal(web.commits, cli.commits);
    assert.ok(web.commits > 300, 'several history pages');
    // History: 4+ pages read at once (~1 round trip after the first); tree + one GraphQL batch: 2.
    assert.ok(webMs < 750, `page took ${webMs} ms`);
    const cliMs = Date.now() - t;
    assert.ok(cliMs < 750, `command line took ${cliMs} ms`);
  } finally {
    await mock.close();
  }
});

test('a history failure is still reported as the history step when the lines also fail', async () => {
  const provider = { ...providerOf('github'), commits: async () => { await sleep(20); throw Object.assign(new Error('GitHub: could not reach api.github.com (Failed to fetch)'), {}); } };
  const api = { url: (p) => `https://api.github.com${p}`, get: async () => { throw new Error('GitHub: tree → HTTP 502'); }, request: async () => { throw new Error('GitHub: tree → HTTP 502'); }, paginate: async () => [] };
  await assert.rejects(measureRepo({ fullName: 'a/b', defaultBranch: 'main' }, { session: { provider, api }, conn: { provider: 'github' } }), (err) => err.step === 'history');
});
