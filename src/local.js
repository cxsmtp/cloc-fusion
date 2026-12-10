// Code that is not in Git (or not reachable as Git): folders and archives on this computer, each
// measured as one project with the same counting rules as a repository. There is no commit history,
// so each project takes an assumed change frequency (Monthly unless set) for its Fusion cadence.
import { opendir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { LocTally, makeSelector } from './loc.js';
import { DEFAULT_EXCLUDED_DIRS, VCS_DIRS } from './languages.js';
import { FREQUENCIES } from './fusion.js';
import { readTarGz, readZipFile } from './archive.js';

/** The connection name local projects are reported under. */
export const LOCAL_CONNECTION = 'folders';
export const DEFAULT_LOCAL_FREQUENCY = 'month';

/** Version-control and tool folders never counted, and never walked into (speed). */
const SKIP_DIRS = new Set([...DEFAULT_EXCLUDED_DIRS, ...VCS_DIRS]);

const inVcs = (path) => path.split('/').slice(0, -1).some((d) => VCS_DIRS.has(d));
const ARCHIVE = /\.(zip|tar\.gz|tgz)$/i;
const kindOf = (name) => (/\.zip$/i.test(name) ? 'zip' : /\.(tar\.gz|tgz)$/i.test(name) ? 'tgz' : null);
const projectName = (name) => name.replace(ARCHIVE, '');

/**
 * A frequency id from what was typed: an id (month), its short name (Monthly, 2 weeks) or label,
 * any case. Throws with the choices when there is no match.
 */
export function parseFrequency(text) {
  if (text === undefined || text === null || text === '') return DEFAULT_LOCAL_FREQUENCY;
  const t = String(text).trim().toLowerCase().replace(/[\s_]+/g, ' ');
  const alias = { weekly: 'more-5-week', monthly: 'month', yearly: 'year', annually: 'year', dormant: 'rare', never: 'rare', quarterly: '3-months', 'bi-weekly': '2-weeks', biweekly: '2-weeks', fortnightly: '2-weeks' };
  const found = FREQUENCIES.find((f) => [f.id, f.short, f.label].some((s) => s.toLowerCase().replace(/[\s_]+/g, ' ').replace('–', '-') === t.replace('–', '-')));
  if (found) return found.id;
  if (alias[t]) return alias[t];
  throw new Error(`unknown frequency "${text}": use one of ${FREQUENCIES.map((f) => f.id).join(', ')} (or weekly, monthly, quarterly, yearly)`);
}

/**
 * The projects to measure from the paths given. A folder or archive is one project; with `each`,
 * every folder and archive directly inside a given folder is its own project (a folder of projects).
 * Returns [{ path, kind: 'dir'|'zip'|'tgz', name, org }], names made unique.
 */
export async function findProjects(paths, { each = false } = {}) {
  const out = [];
  for (const p of paths) {
    const abs = resolve(p);
    let s;
    try {
      s = await stat(abs);
    } catch {
      throw new Error(`${p}: no such folder or file`);
    }
    if (s.isFile()) {
      const kind = kindOf(abs);
      if (!kind) throw new Error(`${p}: not a folder, .zip, .tar.gz or .tgz`);
      out.push({ path: abs, kind, name: projectName(basename(abs)), org: LOCAL_CONNECTION });
    } else if (s.isDirectory()) {
      if (!each) {
        out.push({ path: abs, kind: 'dir', name: basename(abs) || abs, org: LOCAL_CONNECTION });
        continue;
      }
      const found = [];
      for await (const d of await opendir(abs)) {
        if (d.name.startsWith('.') || SKIP_DIRS.has(d.name)) continue;
        if (d.isDirectory()) found.push({ path: join(abs, d.name), kind: 'dir', name: d.name, org: basename(abs) || LOCAL_CONNECTION });
        else if (d.isFile() && kindOf(d.name)) found.push({ path: join(abs, d.name), kind: kindOf(d.name), name: projectName(d.name), org: basename(abs) || LOCAL_CONNECTION });
      }
      if (!found.length) throw new Error(`${p}: no folders or archives inside (without --each, the folder itself is one project)`);
      out.push(...found.sort((a, b) => a.name.localeCompare(b.name)));
    } else throw new Error(`${p}: not a folder or file`);
  }
  // Two projects with one name (app/ and app.zip, or the same name in two folders) stay apart.
  const seen = new Map();
  for (const pr of out) {
    const n = (seen.get(pr.name) || 0) + 1;
    seen.set(pr.name, n);
    if (n > 1) pr.name = `${pr.name} (${n})`;
  }
  return out;
}

/** Every file under a folder, as { rel, abs, size }, without following links or entering skipped folders. */
async function* walk(root, rel = '') {
  let dir;
  try {
    dir = await opendir(join(root, rel));
  } catch (err) {
    if (rel && (err.code === 'EACCES' || err.code === 'EPERM')) return; // an unreadable subfolder is left out
    throw err;
  }
  for await (const d of dir) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) {
      if (!SKIP_DIRS.has(d.name)) yield* walk(root, r);
    } else if (d.isFile()) {
      const abs = join(root, r);
      const s = await stat(abs).catch(() => null);
      if (s) yield { rel: r, abs, size: s.size };
    }
  }
}

async function readSmall(abs, max) {
  const chunks = [];
  let n = 0;
  for await (const c of createReadStream(abs, { highWaterMark: 256 * 1024 })) {
    n += c.length;
    if (n > max) break;
    chunks.push(c);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Measure one local project: lines of code by language, the same result shape as the Git engines,
 * with no commits and `assumedFrequency` for the Fusion cadence.
 */
export async function measureLocal(project, { frequency = DEFAULT_LOCAL_FREQUENCY, windowDays = 365, exclude = [], include = [], maxFileBytes = 2 * 1024 * 1024, countMinified = false, maxArchiveBytes = 4 * 1024 ** 3, countCategories, locBasis, onPhase = () => {} } = {}) {
  onPhase('count');
  const tally = new LocTally();
  const select = makeSelector({ exclude, include, maxFileBytes: Infinity, countMinified });
  let treeFiles = 0;
  if (project.kind === 'dir') {
    for await (const f of walk(project.path)) {
      treeFiles++;
      const lang = select(f.rel);
      if (!lang) continue;
      // Too big to read whole: counted from its size, like a dense (minified) file.
      if (f.size > maxFileBytes) tally.addBySize(lang, f.size);
      else tally.add(lang, await readSmall(f.abs, maxFileBytes));
    }
  } else {
    // Archive paths are kept as they are: exclusion rules match folders at any depth.
    const onEntry = (e) => {
      treeFiles++;
      e.lang = inVcs(e.path) ? null : select(e.path);
      if (e.lang && e.size > maxFileBytes) {
        tally.addBySize(e.lang, e.size);
        return false;
      }
      return Boolean(e.lang);
    };
    const onFile = (e, content) => tally.add(e.lang, content);
    if (project.kind === 'zip') await readZipFile(project.path, { onEntry, onFile, maxFileBytes, maxArchiveBytes });
    else await readTarGz(createReadStream(project.path), { onEntry, onFile, maxFileBytes, maxArchiveBytes });
  }
  return {
    headSha: null,
    branch: null,
    commits: null,
    authors: null,
    weekly: [],
    lastCommitAt: null,
    windowDays,
    treeFiles,
    engine: 'local',
    assumedFrequency: frequency,
    ...tally.summary({ countCategories, locBasis }),
  };
}

/**
 * Measure local projects and price Fusion for them: the report object, like a scan's. `cfg` is a
 * normalized configuration (pricing, counting rules, repository rules); its connections are not used.
 */
export async function scanLocal(cfg, projects, { frequency = DEFAULT_LOCAL_FREQUENCY, log = () => {}, progress = () => {}, signal = null } = {}) {
  const { buildReport, overrideMatcher } = await import('./report/build.js');
  const { pool } = await import('./pool.js');
  const started = Date.now();
  const overrideFor = overrideMatcher(cfg);
  const repos = projects.map((p) => {
    const repo = { connection: LOCAL_CONNECTION, provider: 'local', org: p.org, name: p.name, fullName: p.org === LOCAL_CONNECTION ? p.name : `${p.org}/${p.name}`, path: p.path, kind: p.kind };
    const o = overrideFor(repo);
    return { ...repo, skip: o.exclude ? 'excluded by override' : null, criticality: o.criticality ?? null, scansOverride: o.scans ?? null, modelOverride: o.model ?? null, locOverride: o.loc ?? null };
  });
  const todo = repos.filter((r) => !r.skip);
  const results = new Map();
  let done = 0;
  progress({ done, total: todo.length });
  await pool(todo, cfg.concurrency || 4, async (repo) => {
    if (signal?.aborted) return;
    try {
      const m = await measureLocal(repo, {
        frequency,
        windowDays: cfg.windowDays,
        exclude: cfg.exclude || [],
        include: cfg.include || [],
        maxFileBytes: cfg.maxFileBytes,
        countMinified: Boolean(cfg.countMinified),
        maxArchiveBytes: cfg.maxArchiveBytes,
        countCategories: cfg.countCategories,
        locBasis: cfg.locBasis,
        onPhase: (phase) => progress({ done, total: todo.length, current: repo.fullName, phase }),
      });
      results.set(repo.fullName, { ...repo, ...m, analyzedAt: new Date().toISOString() });
    } catch (err) {
      results.set(repo.fullName, { ...repo, error: err.message });
      log(`  ✗ ${repo.fullName}: ${err.message}`);
    }
    done++;
    progress({ done, total: todo.length, current: repo.fullName });
  });
  // Paths stay on this computer: the report names projects, not where they are.
  const rows = repos.map((r) => {
    const { path, ...rest } = results.get(r.fullName) || r;
    return rest;
  });
  return buildReport({ ...cfg, connections: [] }, rows, [], { started, partial: Boolean(signal?.aborted) });
}
