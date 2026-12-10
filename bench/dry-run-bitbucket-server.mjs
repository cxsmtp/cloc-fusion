#!/usr/bin/env node
// Dry run of the Bitbucket Data Center integration, with no server of your own: starts the
// stand-in in bench/mock-bitbucket-server.js (real git repositories behind Bitbucket's REST API
// and /scm clones) and scans it with both engines.   node bench/dry-run-bitbucket-server.mjs
import { startMockBitbucketServer } from './mock-bitbucket-server.js';
import { normalizeConfig } from '../src/config.js';
import { scan } from '../src/scan.js';

const mock = await startMockBitbucketServer();
process.env.CLOC_FUSION_DRY_RUN_TOKEN = mock.token;
let ok = true;
try {
  console.log(`Stand-in Bitbucket Data Center at ${mock.url}: projects PAY and OPS, a personal project ~ALICE, one empty repository.\n`);
  const results = {};
  for (const engine of ['api', 'git']) {
    const cfg = normalizeConfig({ engine, connections: [{ name: 'bitbucket-dc', provider: 'bitbucket-server', apiUrl: mock.url, auth: { method: 'http-token', token: { env: 'CLOC_FUSION_DRY_RUN_TOKEN' } }, orgs: 'all' }], fusion: { models: [{ id: 'm', name: 'M', creditsPer10k: 1 }] } });
    const r = await scan(cfg, { log: () => {} });
    results[engine] = r;
    console.log(`${engine === 'api' ? 'Platform API' : 'git clones  '}: ${r.counts.discovered} found, ${r.counts.measured} measured, ${r.counts.failed} failed`);
    for (const x of [...r.repos].sort((a, b) => a.fullName.localeCompare(b.fullName))) console.log(`  ${x.fullName.padEnd(16)} ${String(x.loc ?? '-').padStart(3)} lines  ${String(x.commits ?? '-').padStart(2)} commits  ${x.empty ? '(empty)' : ''}${x.error ? `ERROR ${x.error}` : ''}`);
    if (r.counts.failed || r.counts.discovered !== 5) ok = false;
  }
  const lines = (r) => Object.fromEntries(r.repos.map((x) => [x.fullName, x.loc]));
  if (JSON.stringify(lines(results.api), Object.keys(lines(results.api)).sort()) !== JSON.stringify(lines(results.git), Object.keys(lines(results.api)).sort())) ok = false;
  console.log(`\n${ok ? 'PASS: both engines found every repository, failed none, and agree on every line count.' : 'FAIL: see above.'}`);
} finally {
  await mock.close();
}
process.exit(ok ? 0 : 1);
