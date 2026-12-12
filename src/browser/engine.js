// Measuring a repository from a web page (the standalone HTML): the same as the API engine
// (src/apiengine.js), on the browser's own streams and decompression. Lines of code come from the
// default branch's archive, read and counted in memory; commits come from the platform's API.
//
// When the platform does not let a page download its archives (GitHub's archive host may refuse
// cross-origin downloads), lines of code are estimated from the platform's per-language byte
// counts instead, and the repository is marked as estimated.
import { TarParser, stripTop, concatBytes } from '../tar.js';
import { makeSelector, LocTally } from '../loc.js';
import { statsFromCommits } from '../commits.js';
import { languageByName, VCS_DIRS } from '../languages.js';
import { pool } from '../pool.js';
import { isTransient } from '../gate.js';

const DAY = 86400000;
/** Bytes of source per counted line, for the estimate (measured on real code: 45–55). */
export const BYTES_PER_LINE = 45;

export { isTransient };

const tooBig = (limit) => new Error(`the archive is larger than ${Math.round(limit / 1048576)} MB uncompressed (raise the limit, or use the cloc-fusion app)`);

/** Read a .tar.gz response body into the tar parser, bounded by `maxArchiveBytes` uncompressed. */
export async function readTarGzWeb(body, { onEntry, onFile, maxFileBytes, maxArchiveBytes, signal }) {
  const parser = new TarParser({ onEntry, onFile, maxFileBytes });
  const reader = body.pipeThrough(new DecompressionStream('gzip')).getReader();
  let seen = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw new Error('stopped');
      const { value, done } = await reader.read();
      if (done) break;
      seen += value.length;
      if (seen > maxArchiveBytes) throw tooBig(maxArchiveBytes);
      parser.push(value);
      if (parser.done) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return { entries: parser.entries };
}

/** Whether this runtime can inflate raw deflate data (every current browser; Node 21.2+). */
export const canInflateRaw = (() => {
  try {
    new DecompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
})();

async function inflateRaw(bytes, limit) {
  if (!canInflateRaw) return null; // the entry is skipped, as an unreadable one would be
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return concatBytes(parts.length ? parts : [new Uint8Array(0)]);
}

/** Read a .zip held in memory (Azure DevOps). Same callbacks and limits as the CLI's reader. */
export async function readZipBytes(buf, { onEntry, onFile, maxFileBytes, maxArchiveBytes }) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const size = buf.length;
  let eocd = -1;
  for (let i = size - 22; i >= Math.max(0, size - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip64 archives are not supported here: use the cloc-fusion app for this repository');
  if (cdOffset + cdSize > size || count > 1000000) throw new Error('corrupt zip archive');
  const utf8 = new TextDecoder();
  const offsets = new Set();
  let p = cdOffset;
  let entries = 0;
  let inflated = 0;
  for (let n = 0; n < count && p + 46 <= cdOffset + cdSize; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    entries++;
    const e = { path: name, size: usize };
    if (!onEntry(e) || usize > maxFileBytes) continue;
    if (method !== 0 && method !== 8) continue;
    if (csize > maxFileBytes * 2 + 1024 || offsets.has(local)) continue;
    offsets.add(local);
    if (local + 30 > size || dv.getUint32(local, true) !== 0x04034b50) throw new Error('corrupt zip entry');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (start + csize > size) throw new Error('corrupt zip entry');
    const data = buf.subarray(start, start + csize);
    const content = method === 0 ? data : await inflateRaw(data, maxFileBytes);
    if (!content) continue;
    inflated += content.length;
    if (inflated > maxArchiveBytes) throw tooBig(maxArchiveBytes);
    onFile(e, content);
  }
  return { entries };
}

async function readAll(body, limit, signal) {
  const reader = body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    if (signal?.aborted) throw new Error('stopped');
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      reader.cancel().catch(() => {});
      throw tooBig(limit);
    }
    parts.push(value);
  }
  return concatBytes(parts.length ? parts : [new Uint8Array(0)]);
}

/** Lines of code estimated from GitHub's per-language bytes (when its archive can't be read here). */
export async function estimateFromLanguages(api, repo, { countCategories = ['code', 'markup', 'iac'] } = {}) {
  const bytes = (await api.get(`/repos/${repo.fullName}/languages`, { allow404: true })) || {};
  const cats = new Set(countCategories);
  const languages = Object.create(null);
  let loc = 0;
  let top = null;
  for (const [name, b] of Object.entries(bytes)) {
    const lang = languageByName(name);
    if (!lang || !Number.isFinite(b)) continue;
    const code = Math.round(b / BYTES_PER_LINE);
    const t = (languages[lang.name] ||= { category: lang.category, files: 0, code: 0, comment: 0, blank: 0 });
    t.code += code;
    if (!cats.has(lang.category)) continue;
    loc += code;
    if (!top || code > languages[top].code) top = lang.name;
  }
  return { loc, files: 0, code: loc, comment: 0, blank: 0, byCategory: {}, languages, mainLanguage: top };
}

/** Files read per GitLab GraphQL request: GitLab caps a query's complexity at 250, about 115 files. */
export const GITLAB_BATCH = 100;
const BLOBS_QUERY = 'query($p:ID!,$paths:[String!]!,$ref:String){project(fullPath:$p){repository{blobs(paths:$paths,ref:$ref){nodes{path rawSize rawTextBlob}}}}}';

/**
 * Count a GitLab repository without its archive, which GitLab refuses to web pages (406).
 * The file list comes from the tree API (100 entries a request); the files themselves from GraphQL,
 * 100 per request. GitLab.com's free plan allows 100 requests a minute: with the tree requests that is
 * roughly 5,000 files a minute, where one request per file read 100. A server without GraphQL blobs (old
 * self-managed GitLab) is read one file per request, as before.
 */
export async function readGitLabTree(api, repo, { select, tally, maxFileBytes, signal, concurrency = 2, onProgress = () => {} }) {
  const id = encodeURIComponent(repo.id);
  const ref = repo.defaultBranch;
  const items = await api.paginate(`/projects/${id}/repository/tree?recursive=true&per_page=100&pagination=keyset&ref=${encodeURIComponent(ref)}`);
  const blobs = items.filter((it) => it.type === 'blob');
  const wanted = blobs.map((it) => [it, select(it.path)]).filter(([, lang]) => lang);
  let done = 0;
  const count = (lang, text, size) => {
    if (size > maxFileBytes) tally.addBySize(lang, size); // too big to read whole: counted like a dense file
    else if (!text.slice(0, 8000).includes('\0')) tally.add(lang, text);
  };
  const one = async ([it, lang]) => {
    const res = await api.download(`/projects/${id}/repository/blobs/${encodeURIComponent(it.id)}/raw`, { retries: 6 });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxFileBytes) tally.addBySize(lang, bytes.length);
    else tally.add(lang, bytes);
  };
  const graphql = api.url('/projects').replace(/\/api\/v4\/projects$/, '/api/graphql');
  const batches = [];
  for (let i = 0; i < wanted.length; i += GITLAB_BATCH) batches.push(wanted.slice(i, i + GITLAB_BATCH));
  // Only ever POST to GitLab's GraphQL endpoint (it reads); an unusual API address reads file by file.
  let noGraphql = !graphql.endsWith('/api/graphql');
  const batch = async (group) => {
    if (signal?.aborted) return;
    if (!noGraphql) {
      let nodes = null;
      try {
        const data = await api.get(graphql, { method: 'POST', body: { query: BLOBS_QUERY, variables: { p: repo.fullName, paths: group.map(([it]) => it.path), ref } } });
        nodes = data?.data?.project?.repository?.blobs?.nodes ?? null;
        if (!nodes && data?.errors?.length) throw new Error(data.errors[0].message);
      } catch (err) {
        // A 404, or a schema without blobs: an older server. Anything else (a too-big answer, a
        // timeout) is retried as two halves, down to single files.
        if (err.status === 404 || /doesn't exist on type|Field 'blobs'/i.test(err.message)) noGraphql = true;
        // Refused (sign-in, permission, or rate limit after http.js waited it out): splitting sends more.
        else if (err.status && err.status < 500) throw err;
        else if (group.length > 1) {
          const half = Math.ceil(group.length / 2);
          await batch(group.slice(0, half));
          return batch(group.slice(half));
        } else throw err;
      }
      if (nodes) {
        const byPath = new Map(nodes.map((n) => [n.path, n]));
        for (const entry of group) {
          const n = byPath.get(entry[0].path);
          if (n && typeof n.rawTextBlob === 'string') count(entry[1], n.rawTextBlob, Number(n.rawSize) || 0);
          else if (n && Number(n.rawSize) > maxFileBytes) tally.addBySize(entry[1], Number(n.rawSize));
          else await one(entry); // not returned as text: read it raw
          onProgress(++done, wanted.length);
        }
        return;
      }
    }
    await pool(group, 3, async (entry) => {
      if (signal?.aborted) return;
      await one(entry);
      onProgress(++done, wanted.length);
    });
  };
  await pool(batches, concurrency, batch);
  return blobs.length;
}

const GH_BATCH = 100;
const GH_BATCH_BYTES = 1500000;
/** GraphQL for up to 100 files of one repository at one commit: each file's text, size and flags. */
const ghQuery = (n) =>
  `query($o:String!,$n:String!${Array.from({ length: n }, (_, i) => `,$e${i}:String!`).join('')}){rateLimit{remaining resetAt}repository(owner:$o,name:$n){${Array.from({ length: n }, (_, i) => `f${i}:object(expression:$e${i}){...on Blob{byteSize isBinary isTruncated text}}`).join(' ')}}}`;

/**
 * A GitHub repository read exactly, file by file, through the API (api.github.com allows pages;
 * the archive host codeload.github.com only allows GitHub's own site). One request lists every
 * file (the recursive tree); GraphQL then reads 100 files a request, which costs one point of the
 * 5,000 an hour. Without GraphQL (an older server, or refused) files are read one REST request
 * each, for repositories small enough to stay within the hourly limit. Throws `budget` when the
 * limit would run out, so the caller can estimate instead.
 */
export async function readGitHubTree(api, repo, { select, tally, maxFileBytes, signal, session = {}, restMax = 400 }) {
  const [owner, name] = repo.fullName.split('/');
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  // A repository with no commits answers 409 ("Git Repository is empty"): no files.
  const tree = await api.get(`${base}/git/trees/${encodeURIComponent(repo.defaultBranch)}?recursive=1`, { emptyOn: [409] });
  if (!tree) return 0;
  if (tree?.truncated) throw Object.assign(new Error('more than 100,000 files: too many to list in one go'), { budget: true });
  const blobs = (tree?.tree || []).filter((e) => e.type === 'blob');
  const wanted = [];
  const big = [];
  for (const e of blobs) {
    const lang = select(e.path);
    if (!lang) continue;
    if (e.size > maxFileBytes) big.push([e, lang]); // too big to read whole: counted by size
    else wanted.push([e, lang]);
  }
  const bySize = () => big.forEach(([e, lang]) => tally.addBySize(lang, e.size));
  bySize();
  const countText = (lang, text) => {
    if (!text.slice(0, 8000).includes('\0')) tally.add(lang, text);
  };
  const rest = async ([e, lang]) => {
    const res = await api.download(`${base}/git/blobs/${e.sha}`, { retries: 6, timeoutMs: 120000, accept: 'application/vnd.github.raw' });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.subarray(0, 8000).includes(0)) tally.add(lang, bytes);
  };
  const graphql = api.url('/graphql').replace(/\/api\/v3\/graphql$/, '/api/graphql');
  if (!session.noGraphql) {
    // Batches by count and size, so an answer stays small enough for GitHub to send in time.
    const batches = [];
    let cur = [];
    let bytes = 0;
    for (const w of wanted) {
      if (cur.length && (cur.length >= GH_BATCH || bytes + w[0].size > GH_BATCH_BYTES)) batches.push(cur), (cur = []), (bytes = 0);
      cur.push(w);
      bytes += w[0].size;
    }
    if (cur.length) batches.push(cur);
    const ref = repo.defaultBranch;
    const batch = async (group) => {
      if (signal?.aborted) throw new Error('stopped');
      if (session.graphqlLeft !== undefined && session.graphqlLeft < 25) throw Object.assign(new Error(`GitHub's hourly API limit is nearly used up (resets ${session.graphqlReset || 'within the hour'})`), { budget: true });
      let data;
      try {
        const variables = { o: owner, n: name };
        group.forEach(([e], i) => (variables[`e${i}`] = `${ref}:${e.path}`));
        data = await api.get(graphql, { method: 'POST', body: { query: ghQuery(group.length), variables } });
      } catch (err) {
        if (err.status && err.status < 500 && err.status !== 429) throw Object.assign(err, { graphql: true });
        if (group.length > 1) {
          const half = Math.ceil(group.length / 2);
          await batch(group.slice(0, half));
          return batch(group.slice(half));
        }
        throw err;
      }
      if (data?.errors?.length && !data?.data?.repository) throw Object.assign(new Error(data.errors[0].message), { graphql: true });
      if (data?.data?.rateLimit) Object.assign(session, { graphqlLeft: data.data.rateLimit.remaining, graphqlReset: data.data.rateLimit.resetAt });
      const r = data?.data?.repository || {};
      for (const [i, w] of group.entries()) {
        const b = r[`f${i}`];
        if (!b || b.isBinary) continue;
        if (b.isTruncated || typeof b.text !== 'string') await rest(w); // large file: read it whole
        else countText(w[1], b.text);
      }
    };
    try {
      await pool(batches, 2, batch);
      return blobs.length;
    } catch (err) {
      if (!err.graphql) throw err;
      // GraphQL refused (an older server, or a token it does not accept): REST, if the repository is small enough.
      session.noGraphql = true;
      tally.reset();
      bySize();
    }
  }
  if (wanted.length > restMax) throw Object.assign(new Error(`${wanted.length} files to read one request each would use too much of GitHub's hourly API limit`), { budget: true });
  await pool(wanted, 4, async (w) => {
    if (signal?.aborted) throw new Error('stopped');
    await rest(w);
  });
  return blobs.length;
}

/**
 * A Bitbucket Cloud repository read file by file through its API (api.bitbucket.org allows pages;
 * the archive host bitbucket.org does not send the CORS header a browser needs, so its archives
 * can never be read here). One listing request per 100 entries, then one request per counted file.
 */
export async function readBitbucketTree(api, repo, { select, tally, maxFileBytes, signal, concurrency = 3 }) {
  const base = `/repositories/${repo.fullName.split('/').map(encodeURIComponent).join('/')}`;
  const branch = await api.get(`${base}/refs/branches/${encodeURIComponent(repo.defaultBranch)}`);
  const hash = branch?.target?.hash;
  if (!hash) throw new Error(`branch ${repo.defaultBranch} not found`);
  const entries = await api.paginate(`${base}/src/${hash}/?pagelen=100&max_depth=100`, { items: (d) => d?.values || [], next: (d) => d?.next || null });
  const files = entries.filter((e) => e.type === 'commit_file');
  const wanted = files.map((e) => [e, select(e.path)]).filter(([, lang]) => lang);
  await pool(wanted, concurrency, async ([e, lang]) => {
    if (signal?.aborted) throw new Error('stopped');
    if (e.size > maxFileBytes) return tally.addBySize(lang, e.size); // too big to read whole: counted by size
    const res = await api.download(`${base}/src/${hash}/${e.path.split('/').map(encodeURIComponent).join('/')}`, { retries: 6, timeoutMs: 120000 });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.subarray(0, 8000).includes(0)) tally.add(lang, bytes);
  });
  return files.length;
}

/**
 * An Azure DevOps repository read file by file (refs → commit → recursive tree → each blob), for
 * when its zip archive cannot be downloaded (throttling, a dropped connection, a large repository).
 * Slower, but each request is small. Returns the number of files in the tree.
 */
export async function readAzureTree(api, repo, conn, provider, { select, tally, maxFileBytes, signal, concurrency = 4 }) {
  const base = provider.repoApi(repo, conn);
  const v = 'api-version=7.1';
  const ref = `refs/heads/${repo.defaultBranch}`;
  const refs = await api.get(`${base}/refs?filter=${encodeURIComponent(ref.slice(5))}&${v}`);
  const head = (refs?.value || []).find((r) => r.name === ref);
  if (!head) throw new Error(`branch ${repo.defaultBranch} not found`);
  const commit = await api.get(`${base}/commits/${head.objectId}?${v}`);
  const tree = await api.get(`${base}/trees/${commit.treeId}?recursive=true&${v}`);
  const blobs = (tree?.treeEntries || []).filter((e) => e.gitObjectType === 'blob');
  const wanted = blobs.map((e) => [e, select(e.relativePath)]).filter(([, lang]) => lang);
  await pool(wanted, concurrency, async ([e, lang]) => {
    if (signal?.aborted) throw new Error('stopped');
    if (e.size > maxFileBytes) return tally.addBySize(lang, e.size); // too big to read whole: counted by size
    const res = await api.download(`${base}/blobs/${e.objectId}?%24format=octetstream&${v}`, { retries: 6, timeoutMs: 120000 });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.subarray(0, 8000).includes(0)) tally.add(lang, bytes);
  });
  return blobs.length;
}

/**
 * Measure code picked from this computer (no Git): a folder's files ([{ path, file }], paths
 * relative to the project) or one archive File (.zip, .tar.gz). Nothing leaves the browser. There is
 * no history, so the result carries `assumedFrequency` for the Fusion cadence.
 */
export async function measureLocalProject(project, { frequency = 'month', windowDays = 365, exclude = [], include = [], maxFileBytes = 2 * 1024 * 1024, countMinified = false, maxArchiveBytes = 1024 ** 3, countCategories, locBasis, signal } = {}) {
  const tally = new LocTally();
  const select = makeSelector({ exclude, include, maxFileBytes: Infinity, countMinified });
  const pick = (path) => (path.split('/').slice(0, -1).some((d) => VCS_DIRS.has(d)) ? null : select(path));
  let treeFiles = 0;
  if (project.kind === 'dir') {
    for (const { path, file } of project.files) {
      if (signal?.aborted) throw new Error('stopped');
      treeFiles++;
      const lang = pick(path);
      if (!lang) continue;
      if (file.size > maxFileBytes) tally.addBySize(lang, file.size);
      else tally.add(lang, new Uint8Array(await file.arrayBuffer()));
    }
  } else {
    const onEntry = (e) => {
      treeFiles++;
      e.lang = pick(e.path);
      if (e.lang && e.size > maxFileBytes) {
        tally.addBySize(e.lang, e.size);
        return false;
      }
      return Boolean(e.lang);
    };
    const onFile = (e, content) => tally.add(e.lang, content);
    if (project.kind === 'zip') {
      if (project.file.size > maxArchiveBytes) throw tooBig(maxArchiveBytes);
      await readZipBytes(new Uint8Array(await project.file.arrayBuffer()), { onEntry, onFile, maxFileBytes, maxArchiveBytes });
    } else await readTarGzWeb(project.file.stream(), { onEntry, onFile, maxFileBytes, maxArchiveBytes, signal });
  }
  return { headSha: null, branch: null, commits: null, authors: null, weekly: [], lastCommitAt: null, windowDays, treeFiles, engine: 'local', assumedFrequency: frequency, ...tally.summary({ countCategories, locBasis }) };
}

/**
 * The projects in a folder picked in the page (each File's webkitRelativePath starts with the
 * folder's name): the folder itself, or with `each` every folder and archive directly inside it.
 */
export function projectsFromFolder(files, { each = false } = {}) {
  const list = [...files].map((file) => ({ file, parts: String(file.webkitRelativePath || file.name).split('/') }));
  if (!list.length) return [];
  const root = list[0].parts[0];
  if (!each) return [{ kind: 'dir', name: root, org: 'folders', files: list.map(({ file, parts }) => ({ file, path: parts.slice(1).join('/') })) }];
  const dirs = new Map();
  const out = [];
  for (const { file, parts } of list) {
    if (parts.length === 2) {
      const kind = /\.zip$/i.test(file.name) ? 'zip' : /\.(tar\.gz|tgz)$/i.test(file.name) ? 'tgz' : null;
      if (kind) out.push({ kind, name: file.name.replace(/\.(zip|tar\.gz|tgz)$/i, ''), org: root, file });
      continue; // loose files at the top belong to no project
    }
    const sub = parts[1];
    if (sub.startsWith('.')) continue;
    if (!dirs.has(sub)) dirs.set(sub, { kind: 'dir', name: sub, org: root, files: [] });
    dirs.get(sub).files.push({ file, path: parts.slice(2).join('/') });
  }
  return [...dirs.values(), ...out].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Measure one repository from the page. `session` is { provider, api }; options as the API engine's.
 * Returns the same shape as the CLI engines, plus `locEstimated` when lines are an estimate.
 */
export async function measureRepo(repo, { session, conn, windowDays = 365, includeMerges = false, exclude = [], include = [], maxFileBytes = 2 * 1024 * 1024, countMinified = false, maxArchiveBytes = 1024 ** 3, countCategories, locBasis, now = Date.now(), signal, onPhase = () => {}, method = 'archive', assumeFrequency = null, historyOnly = false, timing = {} }) {
  const { provider, api } = session;
  if (!provider.archive || !api) throw new Error(`${provider.label} is not supported in the standalone page`);
  if (!repo.defaultBranch) return { empty: true, commits: 0, authors: 0, devs90: 0, bots90: 0, contributors90: [], windowDays, weekly: [], loc: 0, files: 0, code: 0, comment: 0, blank: 0, languages: {}, mainLanguage: null, engine: 'browser' };
  const since = new Date(now - windowDays * DAY).toISOString();

  // Each step names itself on failure, so the page can say what failed and offer the right fix.
  // `timing` collects the milliseconds spent on the history and on the lines, for the log.
  const step = async (name, fn) => {
    onPhase(name);
    const t = Date.now();
    const part = name === 'history' ? 'history' : 'lines';
    try {
      return await fn();
    } catch (err) {
      err.step ??= name;
      throw err;
    } finally {
      timing[part] = (timing[part] || 0) + Date.now() - t;
    }
  };
  // With `assumeFrequency` the history is not read (it could not be): the cadence is assumed.
  // The history and the lines are read at the same time: each waits mostly on the network.
  const historyP = assumeFrequency
    ? Promise.resolve({ commits: null, authors: null, devs90: null, bots90: null, contributors90: undefined, weekly: [], lastCommitAt: null })
    : step('history', () => provider.commits(api, repo, since, conn)).then((history) => {
        const s = statsFromCommits(history.commits, { now, sinceT: Date.parse(since), includeMerges });
        s.lastCommitAt ??= history.lastCommitAt ? new Date(history.lastCommitAt).toISOString() : null;
        return s;
      });
  let effectiveWindow = windowDays;
  if (repo.createdAt) {
    const age = (now - Date.parse(repo.createdAt)) / DAY;
    if (Number.isFinite(age) && age > 0) effectiveWindow = Math.min(windowDays, Math.max(1, age));
  }

  // Only the history (the lines come from elsewhere, e.g. a zip the user downloaded).
  if (historyOnly) {
    const stats = await historyP;
    return { commits: stats.commits, authors: stats.authors, devs90: stats.devs90, bots90: stats.bots90, contributors90: stats.contributors90, weekly: stats.weekly, lastCommitAt: stats.lastCommitAt, windowDays: Math.round(effectiveWindow * 10) / 10, branch: repo.defaultBranch };
  }

  // Both are awaited; a history failure is reported first (its fix, "assume the frequency", differs).
  const [h, l] = await Promise.allSettled([historyP, readLines()]);
  if (h.status === 'rejected') throw h.reason;
  if (l.status === 'rejected') throw l.reason;
  const stats = h.value;
  return {
    headSha: null,
    branch: repo.defaultBranch,
    commits: stats.commits,
    authors: stats.authors,
    devs90: stats.devs90,
    bots90: stats.bots90,
    contributors90: stats.contributors90,
    weekly: stats.weekly,
    lastCommitAt: stats.lastCommitAt,
    windowDays: Math.round(effectiveWindow * 10) / 10,
    ...l.value,
    ...(assumeFrequency ? { assumedFrequency: assumeFrequency } : {}),
  };

  async function readLines() {
  onPhase('files');
  const tally = new LocTally();
  let treeFiles = 0;
  const select = makeSelector({ exclude, include, maxFileBytes, countMinified });
  const { url, format } = provider.archive(repo, conn);
  const onEntry = (e) => {
    treeFiles++;
    e.path = format === 'zip' ? e.path : stripTop(e.path);
    e.lang = select(e.path);
    // Too big to read whole: counted from its size, like a dense (minified) file.
    if (e.lang && e.size > maxFileBytes) {
      tally.addBySize(e.lang, e.size);
      return false;
    }
    return Boolean(e.lang);
  };
  const onFile = (e, content) => tally.add(e.lang, content);
  let sum;
  let locEstimated = false;
  if (provider.id === 'gitlab') {
    treeFiles = await step('files', () => readGitLabTree(api, repo, { select, tally, maxFileBytes, signal }));
    return finish(tally.summary({ countCategories, locBasis }), false, 'files');
  }
  if (provider.id === 'bitbucket') {
    treeFiles = await step('files', () => readBitbucketTree(api, repo, { select, tally, maxFileBytes, signal }));
    return finish(tally.summary({ countCategories, locBasis }), false, 'files');
  }
  const byFile = () => step('files one by one', () => readAzureTree(api, repo, conn, provider, { select, tally, maxFileBytes, signal }));
  if (method === 'tree' && provider.id === 'azure') {
    treeFiles = await byFile();
    return finish(tally.summary({ countCategories, locBasis }), false, 'files');
  }
  // GitHub: exact, file by file through the API (its archive host does not allow pages); estimated
  // from the language statistics only when the hourly API limit would not allow it.
  if (provider.id === 'github') {
    try {
      treeFiles = await step('files', () => readGitHubTree(api, repo, { select, tally, maxFileBytes, signal, session }));
      return { ...finish(tally.summary({ countCategories, locBasis }), false, 'files'), ...(treeFiles ? {} : { empty: true }) };
    } catch (err) {
      if (!err.budget) throw err;
      const est = await step('estimate', () => estimateFromLanguages(api, repo, { countCategories }));
      return finish({ ...est, estimateReason: err.message }, true);
    }
  }
  try {
    if (session.archiveBlocked) throw new Error('could not reach the archive host');
    // A refused download fails the same way every time: one retry, not five.
    const res = await step('download', () => api.download(url, { retries: 1 }));
    session.archiveTried = true;
    await step('download', async () => {
      onPhase('count');
      if (format === 'zip') await readZipBytes(await readAll(res.body, maxArchiveBytes, signal), { onEntry, onFile, maxFileBytes, maxArchiveBytes });
      else await readTarGzWeb(res.body, { onEntry, onFile, maxFileBytes, maxArchiveBytes, signal });
    });
    sum = tally.summary({ countCategories, locBasis });
  } catch (err) {
    // A download the browser refused (cross-origin) shows as "could not reach". GitHub has a
    // per-language byte count to fall back on; the other platforms allow their archives.
    if (provider.id === 'github' && /could not reach/.test(err.message)) {
      if (!session.archiveTried) session.archiveBlocked = true;
      sum = await step('estimate', () => estimateFromLanguages(api, repo, { countCategories }));
      locEstimated = true;
    } else if (provider.id === 'azure' && method === 'auto' && isTransient(err)) {
      // Self-correcting: an Azure DevOps archive that could not be downloaded is read file by file.
      const fresh = new LocTally();
      treeFiles = await step('files one by one', () => readAzureTree(api, repo, conn, provider, { select, tally: fresh, maxFileBytes, signal }));
      return finish(fresh.summary({ countCategories, locBasis }), false, 'files');
    } else throw err;
  }
  return finish(sum, locEstimated);
  function finish(sum, locEstimated, via = 'archive') {
    return {
      treeFiles,
      engine: locEstimated ? 'estimate' : 'browser',
      readVia: locEstimated ? 'estimate' : via,
      locEstimated,
      ...sum,
    };
  }
  }
}
