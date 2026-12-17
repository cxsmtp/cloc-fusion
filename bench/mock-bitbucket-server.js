// A Bitbucket Data Center stand-in for tests and dry runs: the REST API 1.0 calls cloc-fusion makes,
// answered the way Bitbucket answers them, over real git repositories.
//   - Bearer token auth; X-AUSERNAME on every answer, as Bitbucket sends it.
//   - /projects, /projects/{key}/repos and /repos paged with isLastPage / nextPageStart (1 per page,
//     so paging is always exercised); personal projects (~USER) only in /repos, as in Bitbucket.
//   - default-branch: 204 No Content for a repository without commits.
//   - archive?format=tgz&at=…: files at the top level unless ?prefix= is given (Bitbucket's default).
//   - commits?until=…&start=…: newest first, millisecond timestamps.
//   - git clones over smart HTTP at /scm/{key}/{slug}.git (git http-backend), same token.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const DAY = 86400000;

/** The sample estate: projects, repositories, files and commits (days ago, author). */
export const ESTATE = {
  PAY: {
    name: 'Payments',
    repos: {
      api: {
        files: {
          'src/app.js': '// entry\nconst a = 1;\nconst b = 2;\nmodule.exports = { a, b };\n',
          'node_modules/lib/x.js': 'var x = 1;\n'.repeat(50),
          'README.md': '# api\nThe payments API.\n',
        },
        commits: [
          [400, 'old@acme.test', 'Old Timer'],
          [40, 'ana@acme.test', 'Ana'],
          [20, 'ben@acme.test', 'Ben'],
          [5, 'ana@acme.test', 'Ana'],
        ],
      },
      web: { files: { 'index.html': '<!doctype html>\n<p>hi</p>\n', 'app.ts': 'export const x = 1;\nexport const y = 2;\n' }, commits: [[10, 'cy@acme.test', 'Cy']] },
    },
  },
  OPS: {
    name: 'Operations',
    repos: {
      infra: { files: { 'main.tf': 'resource "x" "y" {\n  a = 1\n}\n' }, commits: [[3, 'ops@acme.test', 'Ops']] },
      empty: { files: null, commits: [] },
    },
  },
  '~ALICE': { name: 'Alice', personal: true, repos: { sandbox: { files: { 'try.py': 'print(1)\nprint(2)\n' }, commits: [[1, 'alice@acme.test', 'Alice']] } } },
};

const git = (cwd, args, env = {}) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

async function buildRepos(root, now) {
  for (const [key, p] of Object.entries(ESTATE)) {
    for (const [slug, r] of Object.entries(p.repos)) {
      const bare = join(root, key, `${slug}.git`);
      await mkdir(bare, { recursive: true });
      git(bare, ['init', '--bare', '-q', '-b', 'master']);
      git(bare, ['config', 'uploadpack.allowFilter', 'true']);
      git(bare, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
      git(bare, ['config', 'http.receivepack', 'false']);
      if (!r.files) continue;
      const work = await mkdtemp(join(tmpdir(), 'cf-bbs-work-'));
      git(work, ['init', '-q', '-b', 'master']);
      for (const [i, [daysAgo, email, name]] of r.commits.entries()) {
        // The files land with the first commit; later commits touch a changelog.
        if (i === 0) for (const [path, text] of Object.entries(r.files)) {
          await mkdir(join(work, path, '..'), { recursive: true });
          await writeFile(join(work, path), text);
        } else await writeFile(join(work, '.log'), `${i}\n`);
        const when = new Date(now - daysAgo * DAY).toISOString();
        git(work, ['add', '-A']);
        git(work, ['-c', `user.email=${email}`, '-c', `user.name=${name}`, 'commit', '-q', '-m', `change ${i}`], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
      }
      git(work, ['push', '-q', bare, 'master']);
      await rm(work, { recursive: true, force: true });
    }
  }
}

export async function startMockBitbucketServer({ token = randomBytes(16).toString('hex'), user = 'alice' } = {}) {
  const now = Date.now();
  const root = await mkdtemp(join(tmpdir(), 'cf-bbs-'));
  await buildRepos(root, now);
  const stats = { requests: 0, unauthorized: 0, clones: 0, archives: 0 };
  const bareOf = (key, slug) => join(root, key, `${slug}.git`);
  const hasCommits = (key, slug) => Boolean(ESTATE[key]?.repos[slug]?.files);
  let base = '';
  const repoJson = (key, slug, i) => ({
    slug,
    id: i,
    name: slug,
    project: { key, name: ESTATE[key].name, type: ESTATE[key].personal ? 'PERSONAL' : 'NORMAL' },
    public: false,
    archived: false,
    links: { clone: [{ name: 'http', href: `${base.replace('://', `://${user}@`)}/scm/${key.toLowerCase()}/${slug}.git` }], self: [{ href: `${base}/projects/${key}/repos/${slug}/browse` }] },
  });
  const all = () => Object.entries(ESTATE).flatMap(([key, p]) => Object.keys(p.repos).map((slug) => [key, slug]));
  const page = (res, url, values) => {
    const start = Number(url.searchParams.get('start') || 0);
    const limit = 1; // one per page: paging is always exercised
    const slice = values.slice(start, start + limit);
    const last = start + limit >= values.length;
    send(res, 200, { size: slice.length, limit, start, isLastPage: last, values: slice, ...(last ? {} : { nextPageStart: start + limit }) });
  };
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-ausername': user });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    stats.requests++;
    if (req.headers.authorization !== `Bearer ${token}`) {
      stats.unauthorized++;
      res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Basic realm="Bitbucket"' });
      return res.end('{"errors":[{"message":"Authentication failed."}]}');
    }
    const url = new URL(req.url, base);
    const p = url.pathname;
    let m;
    // git smart HTTP for the git engine.
    if ((m = p.match(/^\/scm\/([^/]+)\/([^/]+)\.git(\/.*)$/))) {
      const key = Object.keys(ESTATE).find((k) => k.toLowerCase() === m[1]);
      // Only repositories of the fixture estate: the name never reaches the file system unchecked.
      if (!key || !Object.hasOwn(ESTATE[key].repos, m[2]) || !existsSync(bareOf(key, m[2]))) return send(res, 404, { errors: [{ message: 'Repository not found' }] });
      if (m[3] === '/git-upload-pack') stats.clones++;
      const cgi = spawn('git', ['http-backend'], {
        env: { ...process.env, GIT_PROJECT_ROOT: join(root, key), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: `/${m[2]}.git${m[3]}`, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] || '', GIT_PROTOCOL: req.headers['git-protocol'] || '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] || '', REMOTE_USER: user, GIT_CONFIG_NOSYSTEM: '1' },
      });
      req.pipe(cgi.stdin);
      let head = Buffer.alloc(0);
      let headerDone = false;
      cgi.stdout.on('data', (chunk) => {
        if (headerDone) return res.write(chunk);
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        headerDone = true;
        const headers = {};
        let status = 200;
        for (const line of head.subarray(0, end).toString().split('\r\n')) {
          const i = line.indexOf(':');
          const k = line.slice(0, i).trim();
          const v = line.slice(i + 1).trim();
          if (k.toLowerCase() === 'status') status = parseInt(v, 10);
          else headers[k] = v;
        }
        res.writeHead(status, headers);
        res.write(head.subarray(end + 4));
      });
      cgi.on('close', () => res.end());
      return;
    }
    if (!p.startsWith('/rest/api/1.0/')) return send(res, 404, { errors: [{ message: 'Not found' }] });
    const rest = p.slice('/rest/api/1.0'.length);
    if (rest === '/projects') return page(res, url, Object.entries(ESTATE).filter(([, x]) => !x.personal).map(([key, x], i) => ({ key, id: i, name: x.name, type: 'NORMAL' })));
    if (rest === '/repos') return page(res, url, all().map(([k, s], i) => repoJson(k, s, i)));
    if ((m = rest.match(/^\/projects\/([^/]+)\/repos$/))) {
      const key = decodeURIComponent(m[1]);
      if (!ESTATE[key]) return send(res, 404, { errors: [{ message: `Project ${key} does not exist.` }] });
      return page(res, url, Object.keys(ESTATE[key].repos).map((s, i) => repoJson(key, s, i)));
    }
    if ((m = rest.match(/^\/projects\/([^/]+)\/repos\/([^/]+)\/(default-branch|archive|commits)$/))) {
      const key = decodeURIComponent(m[1]);
      const slug = decodeURIComponent(m[2]);
      if (!Object.hasOwn(ESTATE, key) || !Object.hasOwn(ESTATE[key].repos, slug)) return send(res, 404, { errors: [{ message: 'Repository not found' }] });
      if (m[3] === 'default-branch') return hasCommits(key, slug) ? send(res, 200, { id: 'refs/heads/master', displayId: 'master', type: 'BRANCH', isDefault: true }) : send(res, 204);
      const at = url.searchParams.get('at') || url.searchParams.get('until') || 'refs/heads/master';
      if (!hasCommits(key, slug) || at !== 'refs/heads/master') return send(res, 404, { errors: [{ message: `Commit '${at}' does not exist in repository '${slug}'.` }] });
      if (m[3] === 'archive') {
        stats.archives++;
        const prefix = url.searchParams.get('prefix');
        const out = execFileSync('git', ['archive', '--format=tar.gz', ...(prefix ? [`--prefix=${prefix.replace(/\/?$/, '/')}`] : []), 'master'], { cwd: bareOf(key, slug) });
        res.writeHead(200, { 'content-type': 'application/x-gzip', 'x-ausername': user });
        return res.end(out);
      }
      const log = git(bareOf(key, slug), ['log', '--format=%H%x09%ae%x09%an%x09%at%x09%P', 'master'])
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [id, email, name, at2, parents] = l.split('\t');
          return { id, displayId: id.slice(0, 11), author: { name: email.split('@')[0], emailAddress: email, displayName: name }, authorTimestamp: Number(at2) * 1000, committerTimestamp: Number(at2) * 1000, parents: parents ? parents.split(' ').map((x) => ({ id: x })) : [] };
        });
      return page(res, url, log);
    }
    send(res, 404, { errors: [{ message: 'Not found' }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    url: base,
    token,
    user,
    stats,
    async close() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await rm(root, { recursive: true, force: true });
    },
  };
}
