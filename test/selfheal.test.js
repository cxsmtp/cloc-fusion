// Self-correcting scans: an adaptive number of repositories at once per connection, a plain
// diagnosis with options for every failure, and Azure DevOps read file by file when its archive fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveGate, parallelPlan, isTransient } from '../src/gate.js';
import { diagnose } from '../src/browser/diagnose.js';
import { measureRepo } from '../src/browser/engine.js';
import { PROVIDERS } from '../src/providers/index.js';
import { buildReport } from '../src/report/build.js';
import { normalizeConfig } from '../src/config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the limit climbs while everything succeeds and halves when the platform pushes back', async () => {
  const g = new AdaptiveGate({ start: 2, max: 6 });
  let active = 0;
  let peak = 0;
  const task = (fail) =>
    g
      .run(async () => {
        active++;
        peak = Math.max(peak, active);
        await sleep(2);
        active--;
        if (fail) throw new Error('Azure DevOps: could not reach dev.azure.com (Failed to fetch)');
      })
      .catch(() => {});
  await Promise.all(Array.from({ length: 80 }, () => task(false)));
  assert.equal(g.limit, 6);
  assert.ok(peak <= 6);
  await Promise.all(Array.from({ length: 6 }, () => task(true)));
  assert.equal(g.limit, 3); // halved once for the burst
  // A failure that will not pass on retry (a refused token) does not slow anything down.
  await g.run(async () => Promise.reject(Object.assign(new Error('HTTP 403'), { status: 403 }))).catch(() => {});
  assert.equal(g.limit, 3);
});

test('each platform starts at a safe level; a number set by the user is the ceiling', () => {
  assert.deepEqual([parallelPlan({ provider: 'gitlab' }).start, parallelPlan({ provider: 'gitlab', apiUrl: 'https://git.acme.test/api/v4' }).start], [2, 6]);
  assert.equal(parallelPlan({ provider: 'azure', apiUrl: 'https://dev.azure.com' }).start, 4);
  assert.equal(parallelPlan({ provider: 'bitbucket' }).max, 6);
  assert.equal(parallelPlan({ provider: 'github', apiUrl: 'https://ghe.acme.test/api/v3' }, 'auto', { browser: false }).max, 32);
  const fixed = parallelPlan({ provider: 'github' }, 6);
  assert.deepEqual([fixed.start, fixed.max, fixed.fixed], [6, 6, true]);
  assert.ok(isTransient(new TypeError('network error')));
  assert.ok(isTransient(new Error('GitHub: GET /x → HTTP 502')));
  assert.ok(!isTransient(new Error('GitHub: GET /x → HTTP 404')));
});

test('every failure is explained, with the options that can fix it', () => {
  const azure = { provider: 'azure', fullName: 'o/p/r' };
  const noAnswer = diagnose(Object.assign(new Error('Azure DevOps: could not reach dev.azure.com (Failed to fetch)'), { step: 'download', url: 'https://dev.azure.com/o/p/_apis/git/repositories/1/items?x=1' }), azure);
  assert.equal(noAnswer.cause, 'no-readable-answer');
  assert.equal(noAnswer.path, '/o/p/_apis/git/repositories/1/items');
  assert.deepEqual(noAnswer.fixes, ['retry', 'files', 'zip', 'exclude']);
  assert.match(noAnswer.explain, /without the headers a browser needs/);
  assert.equal(diagnose(new TypeError('network error'), azure).cause, 'connection-dropped');
  const hist = diagnose(Object.assign(new Error('Azure DevOps: could not reach dev.azure.com (Failed to fetch)'), { step: 'history' }), azure);
  assert.deepEqual(hist.fixes, ['retry', 'zip', 'assume', 'exclude']);
  const denied = diagnose(Object.assign(new Error('Azure DevOps: GET /x → HTTP 401'), { status: 401 }), azure);
  assert.equal(denied.transient, false);
  assert.match(denied.explain, /Code \(Read\)/);
});

test('an Azure DevOps archive that will not download is read file by file', async () => {
  const provider = PROVIDERS.azure ?? PROVIDERS.find?.((p) => p.id === 'azure');
  const conn = { name: 'dev.azure.com', provider: 'azure' };
  const repo = { id: 'r1', org: 'o', project: 'p', name: 'r', fullName: 'o/p/r', provider: 'azure', defaultBranch: 'main' };
  const calls = [];
  const api = {
    async get(url) {
      calls.push(new URL(url).pathname.split('/').slice(-2).join('/'));
      if (/\/commits\?/.test(url)) return { value: [{ committer: { date: new Date().toISOString() }, author: { email: 'a@x', name: 'A' }, comment: 'c' }] };
      if (/\/refs\?/.test(url)) return { value: [{ name: 'refs/heads/main-old', objectId: 'x' }, { name: 'refs/heads/main', objectId: 'c1' }] };
      if (/\/commits\/c1\?/.test(url)) return { treeId: 't1' };
      if (/\/trees\/t1\?/.test(url)) return { treeEntries: [{ relativePath: 'a.js', gitObjectType: 'blob', objectId: 'b1', size: 30 }, { relativePath: 'big.js', gitObjectType: 'blob', objectId: 'b2', size: 9e6 }, { relativePath: 'logo.png', gitObjectType: 'blob', objectId: 'b3', size: 10 }] };
      throw new Error(`unexpected ${url}`);
    },
    async download(url) {
      calls.push(new URL(url).pathname.split('/').slice(-2).join('/'));
      if (/\/items\?/.test(url)) throw new TypeError('network error');
      return new Response('const a = 1;\nconst b = 2;\n');
    },
  };
  const session = { provider, api };
  await assert.rejects(measureRepo(repo, { session, conn }), (err) => err.step === 'download'); // the first pass reports it
  const m = await measureRepo(repo, { session, conn, method: 'auto' });
  assert.equal(m.readVia, 'files');
  assert.equal(m.languages.JavaScript.files, 2); // a.js read, big.js counted by size
  assert.ok(calls.includes('blobs/b1') && !calls.includes('blobs/b2') && !calls.includes('blobs/b3'));
  const lines = await measureRepo(repo, { session, conn, method: 'tree', assumeFrequency: 'month' });
  assert.equal(lines.assumedFrequency, 'month');
  assert.equal(lines.commits, null);
  const report = buildReport(normalizeConfig({ connections: [] }), [{ ...repo, connection: 'dev.azure.com', ...lines, analyzedAt: new Date().toISOString() }]);
  assert.ok(report.notes.some((n) => n.id === 'assumed'));
  assert.match(report.repos[0].frequencyLabel, /assumed/);
});

test('Bitbucket Cloud is read file by file through its API (its archive host refuses pages)', async () => {
  const provider = PROVIDERS.find((p) => p.id === 'bitbucket');
  const repo = { fullName: 'ws/repo one', org: 'ws', name: 'repo one', provider: 'bitbucket', defaultBranch: 'main' };
  const calls = [];
  const api = {
    async get(url) {
      calls.push(url);
      if (/\/commits\//.test(url)) return { values: [] };
      if (/\/refs\/branches\/main$/.test(url)) return { target: { hash: 'h1' } };
      throw new Error(`unexpected ${url}`);
    },
    async paginate(url, { items, next }) {
      calls.push(url);
      const pages = [{ values: [{ type: 'commit_directory', path: 'src' }, { type: 'commit_file', path: 'src/a b.js', size: 26 }], next: 'p2' }, { values: [{ type: 'commit_file', path: 'big.js', size: 9e6 }, { type: 'commit_file', path: 'logo.png', size: 9 }] }];
      assert.equal(next(pages[0]), 'p2');
      return pages.flatMap(items);
    },
    async download(url) {
      calls.push(url);
      if (/\/get\//.test(url)) throw new Error('the archive host must not be used');
      return new Response('const a = 1;\nconst b = 2;\n');
    },
  };
  const m = await measureRepo(repo, { session: { provider, api }, conn: { provider: 'bitbucket' } });
  assert.equal(m.readVia, 'files');
  assert.equal(m.treeFiles, 3);
  assert.equal(m.languages.JavaScript.files, 2);
  assert.ok(calls.includes('/repositories/ws/repo%20one/src/h1/src/a%20b.js'));
  assert.ok(calls.some((u) => /\/src\/h1\/\?pagelen=100&max_depth=100$/.test(u)));
});
