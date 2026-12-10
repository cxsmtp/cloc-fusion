// Bitbucket Data Center end to end against a stand-in that answers like Bitbucket (REST API 1.0
// paging, 204 for empty repositories, prefix-less archives, personal projects, /scm git clones).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockBitbucketServer } from '../bench/mock-bitbucket-server.js';
import { normalizeConfig } from '../src/config.js';
import { scan } from '../src/scan.js';

const config = (mock, engine) =>
  normalizeConfig({ engine, connections: [{ name: 'bitbucket-dc', provider: 'bitbucket-server', apiUrl: mock.url, auth: { method: 'http-token', token: { value: mock.token } }, orgs: 'all' }], fusion: { models: [{ id: 'm', name: 'M', creditsPer10k: 1 }] } });

test('Bitbucket Data Center: every repository, personal and empty ones included, the same by API and by git', async (t) => {
  const mock = await startMockBitbucketServer();
  t.after(() => mock.close());
  const by = {};
  for (const engine of ['api', 'git']) {
    const r = await scan(config(mock, engine), { log: () => {} });
    assert.equal(r.counts.failed, 0, `${engine}: ${JSON.stringify(r.repos.filter((x) => x.error).map((x) => x.error))}`);
    by[engine] = Object.fromEntries(r.repos.map((x) => [x.fullName, x]));
  }
  for (const repos of Object.values(by)) {
    assert.deepEqual(Object.keys(repos).sort(), ['OPS/empty', 'OPS/infra', 'PAY/api', 'PAY/web', '~ALICE/sandbox']);
    // Dependencies stay excluded although Bitbucket's archives have no top folder.
    assert.equal(repos['PAY/api'].loc, 3);
    assert.equal(repos['PAY/api'].commits, 3, 'the 400-day-old commit is outside the window');
    assert.equal(repos['PAY/api'].devs90, 2);
    assert.equal(repos['OPS/empty'].empty, true);
    assert.equal(repos['~ALICE/sandbox'].loc, 2);
  }
  for (const name of Object.keys(by.api)) assert.equal(by.api[name].loc, by.git[name].loc, name);
  assert.ok(mock.stats.clones > 0 && mock.stats.archives > 0);
  assert.equal(mock.stats.unauthorized, 0);
});

test('Bitbucket Data Center: a wrong token is refused clearly', async (t) => {
  const mock = await startMockBitbucketServer();
  t.after(() => mock.close());
  const cfg = config(mock, 'api');
  cfg.connections[0].auth.token = { value: 'wrong' };
  const r = await scan(cfg, { log: () => {} });
  assert.equal(r.counts.discovered, 0);
  assert.match(JSON.stringify(r.problems), /401|authentication|credentials/i);
});
