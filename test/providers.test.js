import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerOf } from '../src/providers/index.js';
import { ApiClient } from '../src/http.js';

/** A fetch that answers from a table of URL → { body, headers, status }. */
function fakeFetch(routes, seen = []) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers });
    const r = routes[url];
    if (!r) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status || 200, headers: r.headers || {} });
  };
}

function withFetch(provider, conn, secret, fetchImpl) {
  const api = provider.client(conn, secret);
  api.fetch = fetchImpl;
  api.retries = 0;
  return api;
}

test('GitHub: organizations and repositories, following Link pagination', async () => {
  const gh = providerOf('github');
  const seen = [];
  const repo = (id, extra = {}) => ({ id, name: `r${id}`, full_name: `acme/r${id}`, clone_url: `https://github.com/acme/r${id}.git`, html_url: `https://github.com/acme/r${id}`, default_branch: 'main', size: 10, ...extra });
  const api = withFetch(gh, {}, { token: 'T' }, fakeFetch({
    'https://api.github.com/user': { body: { login: 'me' } },
    'https://api.github.com/user/orgs?per_page=100': { body: [{ login: 'acme' }, { login: 'beta', description: 'Beta org' }] },
    'https://api.github.com/orgs/acme/repos?type=all&per_page=100': { body: [repo(1), repo(2, { archived: true })], headers: { link: '<https://api.github.com/orgs/acme/repos?type=all&per_page=100&page=2>; rel="next", <x>; rel="last"' } },
    'https://api.github.com/orgs/acme/repos?type=all&per_page=100&page=2': { body: [repo(3, { fork: true, size: 0 })] },
  }, seen));
  assert.equal(await gh.whoami(api), 'me');
  const orgs = await gh.listOrgs(api);
  assert.deepEqual(orgs.map((o) => o.id), ['@me', 'acme', 'beta']);
  const repos = await gh.listRepos(api, 'acme');
  assert.equal(repos.length, 3);
  assert.equal(repos[1].archived, true);
  assert.equal(repos[2].fork, true);
  assert.equal(repos[2].empty, true);
  assert.equal(seen[0].headers.Authorization, 'Bearer T');
  // "Every organization" also lists everything else the sign-in can reach.
  const { allOrgIds } = await import('../src/discover.js');
  assert.deepEqual(allOrgIds(orgs, {}), ['acme', 'beta', '@all']);
  assert.deepEqual(allOrgIds(orgs, { includePersonal: false }), ['acme', 'beta']);
  assert.deepEqual(allOrgIds([{ id: 'ws' }], {}), ['ws'], 'platforms without a personal listing are unchanged');
  await gh.listRepos(api, '@all').catch(() => {});
  assert.match(seen.at(-1).url, /\/user\/repos\?affiliation=owner,collaborator,organization_member&per_page=100$/);
  assert.equal(gh.gitAuthHeader({}, { token: 'T' }), `Basic ${Buffer.from('x-access-token:T').toString('base64')}`);
});

test('GitLab: top-level groups and projects with subgroups', async () => {
  const gl = providerOf('gitlab');
  const api = withFetch(gl, {}, { token: 'T' }, fakeFetch({
    'https://gitlab.com/api/v4/groups?top_level_only=true&min_access_level=10&per_page=100&order_by=name': { body: [{ full_path: 'acme', name: 'Acme' }] },
    'https://gitlab.com/api/v4/groups/acme/projects?include_subgroups=true&with_shared=false&per_page=100': { body: [{ id: 7, path: 'api', path_with_namespace: 'acme/backend/api', http_url_to_repo: 'https://gitlab.com/acme/backend/api.git', default_branch: 'main', visibility: 'private', empty_repo: false }] },
  }));
  assert.deepEqual((await gl.listOrgs(api)).map((o) => o.id), ['@me', 'acme']);
  const [p] = await gl.listRepos(api, 'acme');
  assert.equal(p.fullName, 'acme/backend/api');
  assert.equal(gl.gitAuthHeader({}, { token: 'T' }), `Basic ${Buffer.from('oauth2:T').toString('base64')}`);
});

test('Azure DevOps: organizations via the profile, repositories across projects', async () => {
  const az = providerOf('azure');
  const seen = [];
  const api = withFetch(az, { auth: { method: 'pat' } }, { token: 'PAT' }, fakeFetch({
    'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1': { body: { id: 'u1', emailAddress: 'me@acme.com' } },
    'https://app.vssps.visualstudio.com/_apis/accounts?memberId=u1&api-version=7.1': { body: { value: [{ accountName: 'acme' }] } },
    'https://dev.azure.com/acme/_apis/git/repositories?api-version=7.1': { body: { value: [{ id: 'g1', name: 'web', project: { name: 'Shop' }, remoteUrl: 'https://acme@dev.azure.com/acme/Shop/_git/web', defaultBranch: 'refs/heads/main', size: 2048 }, { id: 'g2', name: 'blank', project: { name: 'Shop' }, remoteUrl: 'https://acme@dev.azure.com/acme/Shop/_git/blank', size: 0 }] } },
  }, seen));
  assert.equal(await az.whoami(api, {}), 'me@acme.com');
  assert.deepEqual((await az.listOrgs(api, {})).map((o) => o.id), ['acme']);
  const repos = await az.listRepos(api, 'acme', {});
  assert.equal(repos[0].fullName, 'acme/Shop/web');
  assert.equal(repos[0].cloneUrl, 'https://dev.azure.com/acme/Shop/_git/web');
  assert.equal(repos[0].defaultBranch, 'main');
  assert.equal(repos[1].empty, true);
  assert.equal(seen[0].headers.Authorization, `Basic ${Buffer.from(':PAT').toString('base64')}`);
  assert.equal(az.authHeader({ auth: { method: 'entra' } }, { token: 'JWT' }), 'Bearer JWT');
});

test('Bitbucket Cloud: workspaces with fallback, repositories by next link', async () => {
  const bb = providerOf('bitbucket');
  const conn = { auth: { method: 'api-token' } };
  const seen = [];
  const api = withFetch(bb, conn, { username: 'me@acme.com', token: 'T' }, fakeFetch({
    'https://api.bitbucket.org/2.0/user/permissions/workspaces?pagelen=100': { body: { values: [{ workspace: { slug: 'acme', name: 'Acme' } }, { workspace: { slug: 'acme', name: 'Acme' } }] } },
    'https://api.bitbucket.org/2.0/repositories/acme?pagelen=100': { body: { values: [{ uuid: '{1}', slug: 'a', full_name: 'acme/a', mainbranch: { name: 'main' }, links: { clone: [{ name: 'https', href: 'https://me@bitbucket.org/acme/a.git' }] } }], next: 'https://api.bitbucket.org/2.0/repositories/acme?pagelen=100&page=2' } },
    'https://api.bitbucket.org/2.0/repositories/acme?pagelen=100&page=2': { body: { values: [{ uuid: '{2}', slug: 'b', full_name: 'acme/b', parent: {}, links: {} }] } },
  }, seen));
  assert.deepEqual((await bb.listOrgs(api)).map((o) => o.id), ['acme']);
  const repos = await bb.listRepos(api, 'acme');
  assert.equal(repos.length, 2);
  assert.equal(repos[0].cloneUrl, 'https://bitbucket.org/acme/a.git');
  assert.equal(repos[1].fork, true);
  assert.equal(repos[1].empty, true);
  assert.equal(seen.find((s) => s.url.includes('repositories')).headers.Authorization, `Basic ${Buffer.from('me@acme.com:T').toString('base64')}`);
  assert.equal(bb.gitAuthHeader(conn, { token: 'T' }), `Basic ${Buffer.from('x-bitbucket-api-token-auth:T').toString('base64')}`);
  assert.equal(bb.gitAuthHeader({ auth: { method: 'access-token' } }, { token: 'T' }), `Basic ${Buffer.from('x-token-auth:T').toString('base64')}`);
});

test('Bitbucket Data Center: projects paged by nextPageStart', async () => {
  const bs = providerOf('bitbucket-server');
  const api = withFetch(bs, { apiUrl: 'https://bb.acme.com' }, { token: 'T' }, fakeFetch({
    'https://bb.acme.com/rest/api/1.0/projects?limit=100': { body: { values: [{ key: 'A', name: 'Alpha' }], isLastPage: false, nextPageStart: 1 } },
    'https://bb.acme.com/rest/api/1.0/projects?limit=100&start=1': { body: { values: [{ key: 'B', name: 'Beta' }], isLastPage: true } },
  }));
  // Personal projects (~USER) are not in /projects: '@me' stands for them.
  assert.deepEqual((await bs.listOrgs(api)).map((o) => o.id), ['@me', 'A', 'B']);
});

test('the HTTP client retries a rate limit, then succeeds', async () => {
  let calls = 0;
  const api = new ApiClient({
    name: 'X',
    baseUrl: 'https://x.test',
    retries: 2,
    fetchImpl: async () => (++calls === 1 ? new Response('{}', { status: 429, headers: { 'retry-after': '0' } }) : new Response('{"ok":true}', { status: 200 })),
  });
  assert.deepEqual(await api.get('/a'), { ok: true });
  assert.equal(calls, 2);
});

test('the HTTP client explains a sign-in page answering instead of the API', async () => {
  const api = new ApiClient({ name: 'Azure DevOps', baseUrl: 'https://x.test', retries: 0, fetchImpl: async () => new Response('<html>Sign in</html>', { status: 203 }) });
  await assert.rejects(api.get('/a'), /did not return JSON/);
});

test('git-free engine paths: archive URLs and commit history per platform', async () => {
  const since = '2026-01-01T00:00:00.000Z';
  const repo = { id: '7', fullName: 'acme/api', org: 'acme', project: 'Shop', defaultBranch: 'main' };

  const gl = providerOf('gitlab');
  assert.equal(gl.archive(repo).url, '/projects/7/repository/archive.tar.gz?sha=main');
  const glApi = withFetch(gl, {}, { token: 'T' }, fakeFetch({
    [`https://gitlab.com/api/v4/projects/7/repository/commits?ref_name=main&since=${encodeURIComponent(since)}&per_page=100`]: { body: [{ committed_date: '2026-03-01T00:00:00Z', author_email: 'A@x', parent_ids: ['1'] }, { committed_date: '2026-03-02T00:00:00Z', author_email: 'b@x', parent_ids: ['1', '2'] }] },
  }));
  const g = await gl.commits(glApi, repo, since);
  assert.equal(g.commits.length, 2);
  assert.equal(g.commits[1].merge, true);

  const bb = providerOf('bitbucket');
  assert.equal(bb.archive(repo).url, 'https://bitbucket.org/acme/api/get/main.tar.gz');
  const bbApi = withFetch(bb, { auth: { method: 'access-token' } }, { token: 'T' }, fakeFetch({
    'https://api.bitbucket.org/2.0/repositories/acme/api/commits/main?pagelen=100': { body: { values: [{ date: '2026-05-01T00:00:00Z', author: { raw: 'A <a@x>' }, parents: [{}] }, { date: '2025-06-01T00:00:00Z', author: { raw: 'B <b@x>' }, parents: [{}] }], next: 'https://api.bitbucket.org/2.0/never-fetched' } },
  }));
  const b = await bb.commits(bbApi, repo, since);
  assert.equal(b.commits.length, 1, 'stops at the first commit older than the window');
  assert.equal(b.commits[0].email, 'a@x');
  assert.equal(b.lastCommitAt, '2026-05-01T00:00:00Z');

  const az = providerOf('azure');
  assert.match(az.archive(repo, {}).url, /^https:\/\/dev\.azure\.com\/acme\/Shop\/_apis\/git\/repositories\/7\/items\?path=%2F.*%24format=zip/);
  const page = (n, off) => ({ body: { value: Array.from({ length: n }, (_, i) => ({ committer: { date: '2026-04-01T00:00:00Z' }, author: { email: `d${(off + i) % 5}@x` }, comment: i === 0 ? 'Merged PR 12: x' : 'fix' })) } });
  const base = 'https://dev.azure.com/acme/Shop/_apis/git/repositories/7/commits?searchCriteria.itemVersion.version=main&api-version=7.1';
  const azApi = withFetch(az, { auth: { method: 'pat' } }, { token: 'T' }, fakeFetch({
    [`${base}&searchCriteria.fromDate=${encodeURIComponent(since)}&searchCriteria.%24top=1000&searchCriteria.%24skip=0`]: page(1000, 0),
    [`${base}&searchCriteria.fromDate=${encodeURIComponent(since)}&searchCriteria.%24top=1000&searchCriteria.%24skip=1000`]: page(3, 1000),
  }));
  const a = await az.commits(azApi, repo, since, {});
  assert.equal(a.commits.length, 1003);
  assert.equal(a.commits.filter((c) => c.merge).length, 2, '"Merged PR" commits are merges');
});

test('every platform states the access its token needs, read-only', async () => {
  const { ACCESS, READ_ONLY } = await import('../src/providers/access.js');
  const { PROVIDERS } = await import('../src/providers/index.js');
  for (const p of PROVIDERS) {
    assert.ok(ACCESS[p.id]?.items?.length, `${p.id} has an access list`);
    for (const it of ACCESS[p.id].items) assert.ok(it.need && it.why, `${p.id}: ${it.need}`);
  }
  assert.match(READ_ONLY, /never writes/);
});

test('Bitbucket: an API token without an email signs in as Bearer; without read:workspace, your own workspace is scanned', async () => {
  const bb = providerOf('bitbucket');
  const seen = [];
  const api = withFetch(bb, { auth: { method: 'api-token' } }, { token: 'ATATT-x' }, fakeFetch({
    'https://api.bitbucket.org/2.0/user': { body: { username: 'nehbha1', display_name: 'BB Singh' } },
    'https://api.bitbucket.org/2.0/user/workspaces?pagelen=100': { status: 403, body: { error: { message: 'Your credentials lack one or more required privilege scopes.' } } },
  }, seen));
  assert.equal(await bb.whoami(api, { auth: { method: 'api-token' } }), 'nehbha1');
  assert.equal(seen[0].headers.Authorization, 'Bearer ATATT-x');
  const orgs = await bb.listOrgs(api);
  assert.deepEqual(orgs.map((o) => o.id), ['nehbha1']);
  assert.match(orgs[0].label, /read:workspace/);
  // git clones with an Atlassian API token use its own user name, however the token was entered.
  assert.equal(bb.gitAuthHeader({ auth: { method: 'access-token' } }, { token: 'ATATTabc' }), `Basic ${Buffer.from('x-bitbucket-api-token-auth:ATATTabc').toString('base64')}`);
  assert.equal(bb.gitAuthHeader({ auth: { method: 'access-token' } }, { token: 'ATCTTabc' }), `Basic ${Buffer.from('x-token-auth:ATCTTabc').toString('base64')}`);
});
