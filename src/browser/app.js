// The standalone page: cloc-fusion as one HTML file, opened straight from disk. It signs in to the
// platforms with a token, discovers and measures every repository from the browser
// (src/browser/engine.js), prices Fusion with the same code as the CLI, and builds the same report.
// Nothing is installed or hosted; tokens stay in this page's memory and are gone when it closes.
import { PROVIDERS, providerOf } from '../providers/index.js';
import { tokenPageUrl } from '../tokenpages.js';
import { overrideMatcher, buildReport, reprice } from '../report/build.js';
import { classifyRepos, dedupeRepos, allOrgIds } from '../discover.js';
import { measureRepo, measureLocalProject, projectsFromFolder } from './engine.js';
import { diagnose, FIX_LABELS } from './diagnose.js';
import { AdaptiveGate, parallelPlan, isTransient } from '../gate.js';
import { pool } from '../pool.js';
import { toHtml } from '../report/html.js';
import { toCsv, toContributorsCsv } from '../report/csv.js';
import { FREQUENCIES, suggestedScans } from '../fusion.js';
import { UI_DEFAULTS } from '../ui/defaults.js';
import { VERSION } from '../version.js';
import { renameLegacyConnections, offerNewModels } from '../legacy.js';
import { connectionName, isAutoName } from '../connname.js';
import { ACCESS, READ_ONLY } from '../providers/access.js';

const D = document;
const $ = (s) => D.querySelector(s);
const STORE = 'cloc-fusion:standalone';
const SUPPORTED = ['github', 'gitlab', 'azure', 'bitbucket', 'bitbucket-server'];
const PLATFORMS = PROVIDERS.filter((p) => SUPPORTED.includes(p.id));
const clone = (o) => JSON.parse(JSON.stringify(o));
const fmt = (n, d = 0) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d }));
const store = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};

const ICON = {
  plus: 'M12 5v14M5 12h14',
  play: 'M7 4.5v15l12-7.5z',
  stop: 'M7 7h10v10H7z',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  up: 'M6 15l6-6 6 6',
  trash: 'M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  key: 'M15 7a4 4 0 1 1-3.5 6L5 19.5V22H2v-3l7-7A4 4 0 0 1 15 7Z',
  report: 'M6 3h9l4 4v14H6zM9 12h6M9 16h6M9 8h3',
  download: 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14',
  upload: 'M12 20V9m0 0-4.5 4.5M12 9l4.5 4.5M5 5h14',
};
function icon(name) {
  const s = D.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const p = D.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICON[name]);
  s.append(p);
  return s;
}
// Links and sources accept only web, blob and in-page addresses: never javascript: or data: URLs.
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href']);
function safeUrl(v) {
  const s = String(v).trim();
  if (/^(https?:|blob:|mailto:)/i.test(s) || /^[#/?]/.test(s) || !/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  return null;
}
// A tiny element builder: properties, events, and children as nodes or text (never HTML).
function h(tag, props, ...kids) {
  const el = D.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'disabled', 'hidden', 'selected', 'open'].includes(k)) el[k] = v;
    else if (URL_ATTRS.has(k)) {
      const safe = safeUrl(v);
      if (safe) el.setAttribute(k, safe);
    } else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : D.createTextNode(String(kid)));
  return el;
}
let toastTimer;
function toast(text, err = false) {
  const t = $('#toast');
  t.textContent = text;
  t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), 4200);
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  D.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * A render that may be asked for again while it runs: replacing a focused field fires its change
 * handler, which renders again. The inner request waits for the outer render to finish.
 */
function guarded(fn) {
  let busy = false;
  let again = false;
  const run = () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      fn();
    } finally {
      busy = false;
    }
    if (again) {
      again = false;
      queueMicrotask(run);
    }
  };
  return run;
}

// ---------- settings ----------
/** The page's settings: the defaults, the file's own settings, or what was saved in this browser. */
function startingSettings() {
  const base = clone(UI_DEFAULTS);
  base.maxArchiveBytes = 1024 ** 3; // held in the page's memory
  base.parallel = 'auto';
  for (const c of base.connections) c.auth = { method: 'pat' };
  try {
    const saved = JSON.parse(store.get(STORE) || 'null');
    if (saved && Array.isArray(saved.connections) && saved.fusion) return offerNewModels({ ...base, ...saved, connections: renameLegacyConnections(saved.connections) });
  } catch {}
  return base;
}
let cfg = startingSettings();
const secrets = Object.create(null); // connection name → { token, username }, in memory only
const sessions = Object.create(null); // connection name → { provider, api, who }
const status = Object.create(null); // connection name → { state: 'checking'|'ok'|'bad', who, error, orgs }
const open = Object.create(null);
const locals = []; // projects picked from this computer (folders, archives): in memory only
let localEach = false;
let job = null; // { running, done, total, log, abort, current }
let report = null; // the last report
// The last scan's repositories and results, kept so failed ones can be measured again and the report rebuilt.
let scan = null; // { repos, results: Map, problems, started, localFiles: Map, gates: Map, failures: Map, timings: Map }
// Saved settings never hold a token or password: those stay in memory for this tab only.
function save() {
  store.set(STORE, JSON.stringify({ ...cfg, connections: (cfg.connections || []).map((c) => ({ ...c, auth: { method: c.auth?.method || 'pat', ...(c.auth?.username ? { username: String(c.auth.username) } : {}) } })) }));
}
function set(path, value) {
  let o = cfg;
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]] ??= typeof path[i + 1] === 'number' ? [] : {};
  o[path[path.length - 1]] = value;
  save();
}
const get = (path) => path.reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), cfg);
const field = (label, control, note) => h('label', { class: 'field' }, h('span', null, label), control, note ? h('small', null, note) : null);
const num = (path, opts = {}) =>
  h('input', {
    type: 'number',
    min: opts.min ?? 0,
    max: opts.max,
    step: opts.step ?? 1,
    value: get(path) ?? '',
    placeholder: opts.placeholder,
    oninput: (e) => {
      set(path, e.target.value === '' ? null : Number(e.target.value));
      opts.after?.();
    },
  });
const toggle = (path, label, after) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: Boolean(get(path)), onchange: (e) => (set(path, e.target.checked), after?.()) }), label);
function seg(path, options, after) {
  const box = h('div', { class: 'seg', role: 'group' });
  const draw = () => box.replaceChildren(...options.map(([v, label]) => h('button', { type: 'button', class: get(path) === v ? 'on' : '', 'aria-pressed': String(get(path) === v), onclick: () => (set(path, v), draw(), after?.()) }, label)));
  draw();
  return box;
}
const methodOf = (conn) => (conn.provider === 'bitbucket' ? (secrets[conn.name]?.username ? 'api-token' : 'access-token') : conn.provider === 'bitbucket-server' ? 'http-token' : 'pat');

// ---------- connections ----------
async function signIn(conn, token, username) {
  const name = conn.name;
  if (!token) return toast('Paste the token first', true);
  status[name] = { state: 'checking' };
  renderConnections();
  try {
    secrets[name] = { token: token.trim(), username: (username || '').trim() };
    conn.auth = { method: methodOf(conn), ...(conn.provider === 'bitbucket' && username ? { username: username.trim() } : {}) };
    const provider = providerOf(conn.provider);
    const api = provider.client(conn, secrets[name]);
    let who;
    try {
      who = await provider.whoami(api, conn);
    } catch (err) {
      // Azure DevOps' profile service may refuse a web page: listing one organization's repositories proves the token
      // too, with only Code (Read).
      if (conn.provider !== 'azure' || !Array.isArray(conn.orgs) || !conn.orgs[0] || conn.orgs[0] === '@me') throw err;
      await api.get(`/${encodeURIComponent(conn.orgs[0])}/_apis/git/repositories?api-version=7.1`);
      who = 'signed in';
    }
    sessions[name] = { provider, api, who };
    status[name] = { state: 'ok', who };
    // Signed in: fold the card, unless something is still to pick (which organizations to scan).
    const hasOrgs = () => conn.orgs === 'all' || (Array.isArray(conn.orgs) && conn.orgs.length > 0);
    const fold = () => (open[cfg.connections.indexOf(conn)] = false);
    if (hasOrgs()) fold();
    save();
    provider
      .listOrgs(api, conn)
      .then((orgs) => {
        if (status[name]?.state === 'ok') status[name].orgs = orgs;
        // Nothing picked yet: everything this token can see (Edit narrows it).
        if (!hasOrgs() && orgs.length) {
          conn.orgs = 'all';
          save();
          fold();
          renderPlan();
        }
        renderConnections();
      })
      .catch(() => {});
  } catch (err) {
    delete sessions[name];
    // Azure DevOps answers a token it refuses with no CORS headers, so the browser can only say it "could not reach" it.
    const azureRefused = conn.provider === 'azure' && /could not reach app\.vssps|HTTP 40[13]/.test(err.message);
    status[name] = {
      state: 'bad',
      error: azureRefused
        ? 'Azure DevOps did not accept this token for your profile. It is probably limited to one organization: type that organization\'s name under Organizations, then sign in again (or create the token for "All accessible organizations", with Code read and User Profile read).'
        : /could not reach/.test(err.message)
          ? `${err.message}. The platform may not allow sign-in from a page opened from disk (CORS); use the cloc-fusion app for it.`
          : err.message,
    };
  }
  renderConnections();
  renderPlan();
}
function signOut(conn) {
  delete secrets[conn.name];
  delete sessions[conn.name];
  delete status[conn.name];
  renderConnections();
  renderPlan();
}
function statusPill(name) {
  const st = status[name];
  if (st?.state === 'checking') return h('span', { class: 'status wait' }, 'Checking…');
  if (st?.state === 'ok') return h('span', { class: 'status ok' }, `Signed in${st.who ? ` as ${st.who}` : ''}`);
  if (st?.state === 'bad') return h('span', { class: 'status bad', title: st.error || '' }, 'Sign-in failed');
  return h('span', { class: 'status bad' }, 'Not signed in');
}
function orgsEditor(conn, i) {
  const p = providerOf(conn.provider);
  const all = conn.orgs === 'all';
  const list = Array.isArray(conn.orgs) ? conn.orgs : [];
  const input = h('input', {
    type: 'text',
    'data-focus': `orgs-${i}`,
    placeholder: list.length ? 'add another…' : `type ${/^[aeiou]/i.test(p.orgNoun) ? 'an' : 'a'} ${p.orgNoun} and press Enter`,
    onkeydown: (e) => {
      if (e.key !== 'Enter' && e.key !== ',') return;
      e.preventDefault();
      const v = e.target.value.trim();
      if (v && !list.includes(v)) set(['connections', i, 'orgs'], [...list, v]);
      renderConnections();
    },
  });
  const found = status[conn.name]?.orgs || [];
  return h(
    'div',
    { class: 'field' },
    h('span', null, `${p.orgNoun}s to scan`),
    h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: all, onchange: (e) => (set(['connections', i, 'orgs'], e.target.checked ? 'all' : []), renderConnections()) }), `Everything this token can see: every ${p.orgNoun} and your own repositories`),
    all ? null : h('div', { class: 'tags' }, list.map((o) => h('span', { class: 'tag' }, o === '@me' ? 'my own' : o, h('button', { type: 'button', 'aria-label': `Remove ${o}`, onclick: () => (set(['connections', i, 'orgs'], list.filter((x) => x !== o)), renderConnections()) }, '×'))), input),
    !all && found.length
      ? h(
          'div',
          { class: 'pills' },
          h('small', { class: 'muted' }, 'Found: '),
          found.map((o) => {
            const on = list.includes(o.id);
            return h('button', { type: 'button', class: `pill-btn${on ? ' on' : ''}`, title: o.label, onclick: () => (set(['connections', i, 'orgs'], on ? list.filter((x) => x !== o.id) : [...list, o.id]), renderConnections()) }, o.id === '@me' ? 'My own repositories' : o.id);
          }),
        )
      : null,
  );
}
function accessBox(acc, readOnly) {
  // What the connection's token must be allowed to do, by platform (src/providers/access.js).
  if (!acc) return null;
  return h(
    'div',
    { class: 'access' },
    h('b', null, 'Access this token needs'),
    h('ul', null, acc.items.map((it) => h('li', null, h('code', null, it.need), ` ${it.why}`, it.optional ? h('span', { class: 'opt' }, ` Optional: ${it.optional}.`) : null))),
    ...acc.notes.map((n) => h('small', null, n)),
    h('small', { class: 'ro' }, readOnly),
  );
}
/** GitLab.com's free plan allows 100 API requests a minute per user; the page reads GitLab files 100 per request. */
const isGitLabCom = (conn) => conn.provider === 'gitlab' && (!conn.apiUrl || /(^|\/\/|\.)gitlab\.com(\/|$)/i.test(conn.apiUrl));
function gitlabFreeNote(conn) {
  if (!isGitLabCom(conn)) return null;
  return h(
    'div',
    { class: 'note gl-free' },
    h(
      'div',
      null,
      h('b', null, 'On the GitLab.com free plan? '),
      'GitLab allows free accounts 100 requests a minute. The page reads 100 files per request, so it measures roughly 5,000 files a minute, and waits whenever GitLab asks it to slow down. Very large groups are quicker in the cloc-fusion app or command line, which download each repository in one go.',
    ),
  );
}
/** Whether a connection's server address must be typed: no default (Bitbucket Data Center), or already set. */
const needsAddress = (conn) => conn.provider !== 'generic' && (Boolean(conn.apiUrl) || !providerOf(conn.provider)?.defaultApiUrl);
function signInPanel(conn) {
  const p = providerOf(conn.provider);
  const url = tokenPageUrl(conn);
  const needsUser = conn.provider === 'bitbucket';
  const user = h('input', { type: 'text', placeholder: 'Atlassian email (optional)', autocomplete: 'off', value: conn.auth?.username || '' });
  const tok = h('input', { type: 'password', placeholder: 'Paste the token', autocomplete: 'off', spellcheck: 'false', onkeydown: (e) => e.key === 'Enter' && signIn(conn, tok.value, user.value) });
  return h(
    'div',
    { class: 'method' },
    h('h4', null, `Sign in to ${p.label.replace(/ \(.*/, '')}`),
    h('p', null, 'Create a token with the access listed above, then paste it here. It stays in this page’s memory only: nothing is saved, and it is gone when you close the page.'),
    h('div', { class: 'row' }, url ? h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('ext'), 'Create a token') : null),
    needsUser ? user : null,
    tok,
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => signIn(conn, tok.value, user.value) }, icon('key'), 'Sign in'), status[conn.name]?.state === 'ok' ? h('button', { type: 'button', class: 'ghost', onclick: () => signOut(conn) }, 'Sign out') : null),
    status[conn.name]?.state === 'bad' ? h('div', { class: 'warn-box' }, status[conn.name].error) : null,
  );
}
const renderConnections = guarded(function renderConnections() {
  const box = $('#connections');
  // A focused field fires its change handler when it is removed: let it fire first, then put the
  // focus back on the same field in the new rendering.
  const active = box.contains(D.activeElement) ? D.activeElement : null;
  const refocus = active?.dataset?.focus;
  active?.blur();
  box.replaceChildren(
    ...cfg.connections.map((conn, i) => {
      const p = providerOf(conn.provider);
      const isOpen = open[i] ?? status[conn.name]?.state !== 'ok';
      const orgs = conn.orgs === 'all' ? `every ${p.orgNoun} and your own repositories` : Array.isArray(conn.orgs) && conn.orgs.length ? conn.orgs.map((o) => (o === '@me' ? 'my own repositories' : o)).join(', ') : `no ${p.orgNoun}s yet`;
      return h(
        'div',
        { class: `conn${status[conn.name]?.state === 'ok' ? ' ok' : ''}` },
        h(
          'div',
          { class: 'conn-top' },
          h('span', { class: 'badge' }, { github: 'GH', gitlab: 'GL', azure: 'AZ', bitbucket: 'BB', 'bitbucket-server': 'BS' }[conn.provider] || 'G'),
          h('div', { style: 'flex:1;min-width:180px' }, h('div', { class: 'conn-name' }, conn.name), h('div', { class: 'conn-sub' }, `${p.label} · ${orgs}`)),
          statusPill(conn.name),
          h('button', { type: 'button', class: 'sm', 'aria-expanded': String(isOpen), title: isOpen ? 'Minimize this connection' : 'Edit this connection', onclick: () => ((open[i] = !isOpen), renderConnections()) }, icon(isOpen ? 'up' : 'edit'), isOpen ? 'Minimize' : 'Edit'),
          h('button', { type: 'button', class: 'sm danger', 'aria-label': 'Remove connection', onclick: () => (signOut(conn), cfg.connections.splice(i, 1), save(), renderConnections(), renderPlan()) }, icon('trash')),
        ),
        isOpen
          ? h(
              'div',
              { class: 'editor' },
              h('div', { class: 'grid' }, field('Platform', h('select', { onchange: (e) => (siteChange(i, () => (signOut(conn), set(['connections', i, 'provider'], e.target.value), set(['connections', i, 'apiUrl'], undefined), set(['connections', i, 'orgs'], []))), renderConnections()) }, PLATFORMS.map((x) => h('option', { value: x.id, selected: x.id === conn.provider }, x.label)))), needsAddress(conn) ? field('API address', h('input', { type: 'url', value: conn.apiUrl || '', placeholder: p.defaultApiUrl || 'https://bitbucket.example.com', onchange: (e) => (siteChange(i, () => (signOut(conn), set(['connections', i, 'apiUrl'], e.target.value.trim() || undefined))), renderConnections()) }), p.apiUrlHint) : null),
              accessBox(ACCESS[conn.provider], READ_ONLY),
              gitlabFreeNote(conn),
              orgsEditor(conn, i),
              signInPanel(conn),
              h('details', { class: 'more', style: 'margin-top:10px' }, h('summary', null, needsAddress(conn) ? 'Name' : 'Name and server address (GitHub Enterprise, self-managed GitLab, Azure DevOps Server)'), h('div', { class: 'grid', style: 'margin-top:12px' }, field('Name', h('input', { type: 'text', value: conn.name, onchange: (e) => {
                  const v = e.target.value.trim();
                  if (!v || cfg.connections.some((c, j) => j !== i && c.name === v)) return toast('Pick a unique name', true);
                  renameConnection(i, v);
                  renderConnections();
                } })), needsAddress(conn) ? null : field('API address', h('input', { type: 'url', value: conn.apiUrl || '', placeholder: p.defaultApiUrl || 'https://bitbucket.example.com', onchange: (e) => (siteChange(i, () => (signOut(conn), set(['connections', i, 'apiUrl'], e.target.value.trim() || undefined))), renderConnections()) }), p.apiUrlHint))),
              h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:10px' }, h('button', { type: 'button', class: 'sm ghost', title: 'Minimize this connection', onclick: () => ((open[i] = false), renderConnections()) }, icon('up'), 'Minimize')),
            )
          : null,
      );
    }),
    h(
      'button',
      {
        type: 'button',
        onclick: () => {
          cfg.connections.push({ name: connectionName({ provider: 'github' }, providerOf('github').defaultApiUrl, cfg.connections.map((c) => c.name)), provider: 'github', auth: { method: 'pat' }, orgs: [] });
          open[cfg.connections.length - 1] = true;
          save();
          renderConnections();
          renderPlan();
        },
      },
      icon('plus'),
      'Add a connection',
    ),
  );
  if (refocus) box.querySelector(`[data-focus="${refocus}"]`)?.focus();
});

// ---------- code that is not in Git ----------
const LOCAL_ARCHIVE = /\.(zip|tar\.gz|tgz)$/i;
const localFrequency = () => (FREQUENCIES.some((f) => f.id === cfg.localFrequency) ? cfg.localFrequency : 'month');
function addLocal(projects) {
  const taken = new Set(locals.map((p) => p.name));
  for (const p of projects) {
    let name = p.name;
    for (let n = 2; taken.has(name); n++) name = `${p.name} (${n})`;
    taken.add(name);
    locals.push({ ...p, name });
  }
  renderLocal();
  renderPlan();
}
const renderLocal = guarded(function renderLocal() {
  const box = $('#local');
  if (!box) return;
  const folder = h('input', { type: 'file', webkitdirectory: '', multiple: '', hidden: true, onchange: (e) => {
    const found = projectsFromFolder(e.target.files, { each: localEach });
    if (!found.length) toast(localEach ? 'No folders or archives inside that folder' : 'That folder is empty', true);
    addLocal(found);
    e.target.value = '';
  } });
  const archives = h('input', { type: 'file', multiple: '', accept: '.zip,.tgz,.gz', hidden: true, onchange: (e) => {
    const files = [...e.target.files].filter((f) => LOCAL_ARCHIVE.test(f.name));
    if (files.length < e.target.files.length) toast('Only .zip, .tar.gz and .tgz files are read', true);
    addLocal(files.map((file) => ({ kind: /\.zip$/i.test(file.name) ? 'zip' : 'tgz', name: file.name.replace(LOCAL_ARCHIVE, ''), org: 'folders', file })));
    e.target.value = '';
  } });
  const bytes = (n) => (n < 1048576 ? `${fmt(Math.max(1, Math.round(n / 1024)))} KB` : `${fmt(n / 1048576, 1)} MB`);
  const size = (p) => (p.kind === 'dir' ? `${fmt(p.files.length)} files` : `${bytes(p.file.size)} ${p.kind === 'zip' ? 'zip' : 'tar.gz'}`);
  box.replaceChildren(
    h('details', { class: 'more local', open: locals.length > 0 || cfg.connections.length === 0 },
      h('summary', null, h('b', null, 'No Git? '), 'Measure folders or zip files from this computer'),
      h('p', { class: 'lede', style: 'margin-top:10px' }, 'For code kept outside Git, or exported from SVN, TFVC, Perforce or a file share. Each folder or archive is one project. Files are read in this page only: nothing is uploaded. There is no commit history, so each project is planned at the change frequency you pick below.'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:10px' },
        h('button', { type: 'button', onclick: () => folder.click() }, icon('plus'), 'Add a folder'),
        h('button', { type: 'button', onclick: () => archives.click() }, icon('plus'), 'Add .zip or .tar.gz files'),
        h('label', { class: 'toggle', title: 'Pick one folder that holds many projects' }, h('input', { type: 'checkbox', checked: localEach, onchange: (e) => (localEach = e.target.checked) }), 'Each folder or archive inside the folder I pick is its own project'),
        folder,
        archives,
      ),
      field('Assumed change frequency', h('select', { onchange: (e) => (set(['localFrequency'], e.target.value), repriceLocal()) }, FREQUENCIES.map((f) => h('option', { value: f.id, selected: f.id === localFrequency() }, `${f.label} (${suggestedScans(f.id, cfg.fusion.periodMonths)} scans)`))), 'How often this code changes sets how often Fusion scans it.'),
      locals.length
        ? h('ul', { class: 'local-list' }, locals.map((p, i) => h('li', null, h('span', null, p.org === 'folders' ? p.name : `${p.org}/${p.name}`), h('small', { class: 'muted' }, ` ${size(p)}`), h('button', { type: 'button', class: 'sm danger', 'aria-label': `Remove ${p.name}`, onclick: () => (locals.splice(i, 1), renderLocal(), renderPlan()) }, icon('trash')))))
        : null,
    ),
  );
});
/** A new assumed frequency applies to the last report at once, without reading the files again. */
function repriceLocal() {
  if (report && !job?.running) {
    const f = localFrequency();
    report = { ...report, repos: report.repos.map((r) => (r.engine === 'local' ? { ...r, assumedFrequency: f } : r)) };
    repriceNow();
  }
}

// ---------- pricing ----------
function freqGrid({ f, frequencies, suggestedOf, reposOf, modelOptions, changed, reset }) {
  // One compact strip: the change frequencies across, Fusion scans below (suggested unless changed,
  // changed ones highlighted) and, only with more than one model, the model for each.
  const multi = (f.models || []).length > 1;
  const own = (id) => f.byFrequency?.[id]?.scans !== undefined && f.byFrequency?.[id]?.scans !== null;
  const put = (id, k, v) => set(['fusion', 'byFrequency', id], { ...(f.byFrequency?.[id] || {}), [k]: v });
  // The first option names the default model in full; in a narrow column, just "Default".
  const short = (opts) => (opts[0] && ((opts[0].title = opts[0].textContent), (opts[0].textContent = 'Default')), opts);
  const row = (label, cell) => h('tr', null, h('th', { scope: 'row' }, label), frequencies.map((fr) => h('td', null, cell(fr))));
  return h(
    'div',
    { class: 'fq' },
    h(
      'div',
      { class: 'fq-head' },
      h('h3', null, 'Fusion scans by how often a repository changes'),
      h('small', { class: 'muted' }, `per ${f.periodMonths || 12} months`),
      h('button', { type: 'button', class: 'sm fq-reset', hidden: !frequencies.some((fr) => own(fr.id)), onclick: reset }, 'Reset to suggested'),
    ),
    h(
      'div',
      { class: 'fq-scroll' },
      h(
        'table',
        { class: 'fq-table' },
        h('thead', null, h('tr', null, h('th', null, ''), frequencies.map((fr) => h('th', { title: fr.label }, fr.short || fr.label)))),
        h(
          'tbody',
          null,
          reposOf ? row('Repositories', (fr) => h('span', { class: 'muted' }, String(reposOf(fr)))) : null,
          row('Scans', (fr) =>
            h('input', {
              type: 'number',
              min: 0,
              class: own(fr.id) ? 'own' : '',
              value: f.byFrequency?.[fr.id]?.scans ?? suggestedOf(fr),
              title: `${fr.label}: suggested ${suggestedOf(fr)}`,
              'aria-label': `Fusion scans for ${fr.label}`,
              oninput: (e) => {
                put(fr.id, 'scans', e.target.value === '' ? null : Number(e.target.value));
                e.target.classList.toggle('own', e.target.value !== '');
                const box = e.target.closest('.fq');
                box.querySelector('.fq-reset').hidden = !box.querySelector('input.own');
                changed();
              },
            }),
          ),
          multi ? row('Model', (fr) => h('select', { 'aria-label': `Model for ${fr.label}`, onchange: (e) => (put(fr.id, 'model', e.target.value || null), changed()) }, short(modelOptions(f.byFrequency?.[fr.id]?.model)))) : null,
        ),
      ),
    ),
  );
}
/** Renames a connection, carrying its token, sign-in and status over. */
function renameConnection(i, name) {
  const old = cfg.connections[i].name;
  for (const m of [secrets, sessions, status]) if (m[old]) (m[name] = m[old]), delete m[old];
  set(['connections', i, 'name'], name);
}
/** Changes a connection's platform or address; a name given automatically follows the new site. */
function siteChange(i, change) {
  const before = cfg.connections[i];
  const auto = isAutoName(before.name, before, providerOf(before.provider)?.defaultApiUrl);
  change();
  const conn = cfg.connections[i];
  if (auto) renameConnection(i, connectionName(conn, providerOf(conn.provider)?.defaultApiUrl, cfg.connections.filter((_, j) => j !== i).map((c) => c.name)));
}
const renderPricing = guarded(function renderPricing() {
  const f = cfg.fusion;
  f.models ||= [];
  const after = () => (renderPlan(), repriceNow());
  const defaultName = () => {
    const m = f.models.find((x) => x.id === (f.defaultModel || f.models[0]?.id));
    return m ? `Default: ${m.name || 'unnamed'}${m.creditsPer10k != null && m.creditsPer10k !== '' ? ` · ${m.creditsPer10k}` : ''}` : '(default model)';
  };
  const modelOptions = (selected) => [h('option', { value: '' }, defaultName()), ...f.models.map((m) => h('option', { value: m.id, selected: m.id === selected }, `${m.name || m.id}${m.creditsPer10k != null && m.creditsPer10k !== '' ? ` · ${m.creditsPer10k}` : ''}`))];
  const repos = (id, key) => report?.[key]?.find((b) => String(b.id) === String(id))?.repos;
  $('#pricing').replaceChildren(
    h(
      'div',
      { class: 'grid' },
      field('Projection period (months)', num(['fusion', 'periodMonths'], { min: 1, max: 60, after: () => (renderPricing(), after()) })),
      field('Extra credits on top (%)', num(['totals', 'extraPercent'], { max: 500, step: 0.5, after })),
      field('Credits per bundle', num(['totals', 'bundleCredits'], { min: 1, after })),
    ),
    h('h3', { style: 'margin:22px 0 8px;font-size:14px' }, 'Fusion models'),
    h(
      'table',
      null,
      h('thead', null, h('tr', null, h('th', null, 'Model'), h('th', { class: 'n' }, 'Credits per 10K LOC'), h('th', { class: 'n' }, 'Default'), h('th', null, ''))),
      h(
        'tbody',
        null,
        f.models.map((m, i) =>
          h(
            'tr',
            null,
            h('td', null, h('input', { type: 'text', value: m.name || '', placeholder: 'Model name, as Checkmarx One shows it', oninput: (e) => (set(['fusion', 'models', i, 'name'], e.target.value), after()), onchange: renderPricing })),
            h('td', { class: 'n' }, h('input', { type: 'number', min: 0, step: 0.01, value: m.creditsPer10k ?? '', style: 'max-width:140px;margin-left:auto', oninput: (e) => (set(['fusion', 'models', i, 'creditsPer10k'], e.target.value === '' ? null : Number(e.target.value)), after()), onchange: renderPricing })),
            h('td', { class: 'n' }, h('input', { type: 'radio', name: 'default-model', checked: (f.defaultModel || f.models[0]?.id) === m.id, onchange: () => (set(['fusion', 'defaultModel'], m.id), renderPricing(), after()) })),
            h('td', { class: 'n' }, h('button', { type: 'button', class: 'sm danger', 'aria-label': 'Remove model', onclick: () => (f.models.splice(i, 1), f.defaultModel === m.id && (f.defaultModel = f.models[0]?.id), save(), renderPricing(), after()) }, icon('trash'))),
          ),
        ),
      ),
    ),
    h('button', { type: 'button', class: 'sm', style: 'margin-top:10px', onclick: () => (f.models.push({ id: `model-${Date.now().toString(36)}`, name: '', creditsPer10k: null }), save(), renderPricing()) }, icon('plus'), 'Add a model'),
    h(
      'div',
      { class: 'rules-grid', style: 'margin-top:22px' },
      freqGrid({
        f,
        frequencies: FREQUENCIES,
        suggestedOf: (fr) => suggestedScans(fr.id, f.periodMonths || 12),
        reposOf: report ? (fr) => repos(fr.id, 'byFrequency') ?? 0 : null,
        modelOptions,
        changed: after,
        reset: () => (set(['fusion', 'byFrequency'], Object.fromEntries(Object.entries(f.byFrequency || {}).map(([k, v]) => [k, { ...v, scans: null }]))), renderPricing(), after()),
      }),
    ),
  );
});

// ---------- scan settings and rules ----------
const renderSettings = guarded(function renderSettings() {
  const cats = [['code', 'Code'], ['markup', 'Markup (HTML, templates)'], ['iac', 'Infrastructure as code'], ['data', 'Data (JSON, YAML, XML)'], ['docs', 'Docs']];
  const chosen = new Set(cfg.countCategories || []);
  $('#settings').replaceChildren(
    h('div', { class: 'grid' }, field('Commit history window (days)', num(['windowDays'], { min: 1, max: 3650 })), field('Lines of code count', seg(['locBasis'], [['code', 'Code'], ['code+comments', '+ comments'], ['all', 'All lines']])), field('Repositories at once', h('select', { onchange: (e) => (set(['parallel'], e.target.value === 'auto' ? 'auto' : Number(e.target.value)), save()) }, h('option', { value: 'auto', selected: parallelSetting() === 'auto' }, 'Auto (recommended)'), Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: Number(parallelSetting()) === i + 1 }, `Up to ${i + 1}`))), 'Auto starts at a level safe for each platform and plan, goes faster while everything succeeds, and slows down as soon as the platform pushes back. A number is the most it uses; it still slows down when needed.')),
    h('div', { class: 'row', style: 'margin-top:14px;gap:22px' }, toggle(['includeArchived'], 'Include archived repositories'), toggle(['includeForks'], 'Include forks'), toggle(['includeMerges'], 'Count merge commits'), toggle(['countMinified'], 'Count minified files (*.min.js, *.min.css, *-bundle.js), sized by the dense-file rule')),
    h('div', { class: 'field', style: 'margin-top:14px' }, h('span', null, 'File types that count'), h('div', { class: 'pills' }, cats.map(([id, label]) => h('button', { type: 'button', class: `pill-btn${chosen.has(id) ? ' on' : ''}`, onclick: () => (chosen.has(id) ? chosen.delete(id) : chosen.add(id), set(['countCategories'], [...chosen]), renderSettings()) }, label)))),
  );
});
const renderOverrides = guarded(function renderOverrides() {
  cfg.overrides ||= {};
  const entries = Object.entries(cfg.overrides);
  const after = () => (save(), repriceNow());
  $('#overrides').replaceChildren(
    entries.length
      ? h(
          'table',
          null,
          h('thead', null, h('tr', null, h('th', null, 'Repository or pattern'), h('th', { class: 'n' }, 'Scans'), h('th', null, 'Model'), h('th', null, 'Skip'), h('th', null, ''))),
          h(
            'tbody',
            null,
            entries.map(([pattern, o]) =>
              h(
                'tr',
                null,
                h('td', null, h('input', { type: 'text', value: pattern, onchange: (e) => {
                  const v = e.target.value.trim();
                  if (!v) return;
                  const next = {};
                  for (const [k, val] of Object.entries(cfg.overrides)) next[k === pattern ? v : k] = val;
                  cfg.overrides = next;
                  after();
                  renderOverrides();
                } })),
                h('td', { class: 'n' }, h('input', { type: 'number', min: 0, value: o.scans ?? '', placeholder: 'auto', style: 'max-width:90px;margin-left:auto', oninput: (e) => ((o.scans = e.target.value === '' ? undefined : Number(e.target.value)), after()) })),
                h('td', null, h('select', { onchange: (e) => ((o.model = e.target.value || undefined), after()) }, h('option', { value: '' }, '(default)'), (cfg.fusion.models || []).map((m) => h('option', { value: m.id, selected: o.model === m.id }, m.name || m.id)))),
                h('td', null, h('input', { type: 'checkbox', checked: Boolean(o.exclude), onchange: (e) => ((o.exclude = e.target.checked || undefined), save()) })),
                h('td', { class: 'n' }, h('button', { type: 'button', class: 'sm danger', onclick: () => (delete cfg.overrides[pattern], after(), renderOverrides()) }, icon('trash'))),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted', style: 'margin:0 0 10px' }, 'No rules: every repository follows its change frequency.'),
    h('button', { type: 'button', class: 'sm', style: 'margin-top:10px', onclick: () => ((cfg.overrides[`org/repo-${entries.length + 1}`] = {}), save(), renderOverrides()) }, icon('plus'), 'Add a rule'),
  );
});

// ---------- the scan ----------
const keyOf = (r) => `${r.connection}|${r.fullName}`;
const stamp = () => new Date().toISOString().slice(11, 19);
/** Every line of the scan, with the time, for the log file (the panel shows the last 400). */
function logLine(line) {
  if (!job) return;
  job.log.push(line);
  if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
  job.full.push(`${stamp()}  ${line}`);
  if (job.full.length > 50000) job.full.splice(0, job.full.length - 50000);
  renderProgress();
}
const measureOpts = (signal) => ({ windowDays: cfg.windowDays, includeMerges: cfg.includeMerges, exclude: cfg.exclude, include: cfg.include, maxFileBytes: cfg.maxFileBytes, countMinified: Boolean(cfg.countMinified), maxArchiveBytes: Math.min(cfg.maxArchiveBytes || 1024 ** 3, 2 * 1024 ** 3), countCategories: cfg.countCategories, locBasis: cfg.locBasis, signal });
/** "Repositories at once": 'auto' (by platform, adjusted as it goes) or a number (the ceiling). */
const parallelSetting = () => cfg.parallel ?? 'auto';
function gateFor(connName) {
  if (!scan.gates.has(connName)) {
    const conn = cfg.connections.find((c) => c.name === connName) || { provider: 'local' };
    const plan = connName === 'folders' ? { start: 4, max: 4, why: 'files on this computer' } : parallelPlan(conn, parallelSetting());
    const gate = new AdaptiveGate({ ...plan, name: connName, onChange: (n, dir) => logLine(`${connName}: ${dir === 'down' ? `slowing down to ${n} at once (the platform pushed back)` : `${n} at once`}`) });
    gate.plan = plan;
    scan.gates.set(connName, gate);
    if (connName !== 'folders') logLine(`${connName}: starting with ${plan.start} at once, up to ${plan.max} (${plan.why})`);
  }
  return scan.gates.get(connName);
}

/** Measure one repository into the scan's results; a failure is diagnosed and kept with its options. */
async function measureOne(repo, { method = 'archive', assumeFrequency = null, zipFile = null, signal = job?.abort?.signal } = {}) {
  const key = keyOf(repo);
  const t0 = Date.now();
  const timing = {}; // waited for a free slot, history, lines (ms)
  const session = sessions[repo.connection];
  const conn = cfg.connections.find((c) => c.name === repo.connection);
  const opts = measureOpts(signal);
  const f = scan.failures.get(key);
  if (f) f.attempts.push({ at: new Date().toISOString(), method: zipFile ? 'zip' : assumeFrequency ? 'assume' : method });
  try {
    let m;
    if (scan.localFiles.has(key)) m = await measureLocalProject(scan.localFiles.get(key), { ...opts, frequency: localFrequency() });
    else if (zipFile) {
      // Lines from the zip the user downloaded; history from the platform if it answers.
      m = { ...(await measureLocalProject({ kind: 'zip', name: repo.name, file: zipFile }, { ...opts, frequency: localFrequency() })), readVia: 'zip you downloaded' };
      try {
        if (!session || !repo.defaultBranch) throw new Error('no history to read');
        const hist = await measureRepo(repo, { ...opts, session, conn, historyOnly: true });
        m = { ...m, ...hist, assumedFrequency: undefined, engine: 'local', readVia: 'zip you downloaded' };
      } catch (err) {
        logLine(`  ${repo.fullName}: history could not be read either (${err.message}); its change frequency is assumed`);
      }
    } else {
      if (!session) throw Object.assign(new Error(`${repo.connection} is not signed in`), { step: 'sign-in' });
      m = await gateFor(repo.connection).run(() => {
        timing.waited = Date.now() - t0;
        return measureRepo(repo, { ...opts, session, conn, method, assumeFrequency, timing });
      });
    }
    scan.results.set(key, { ...repo, ...m, analyzedAt: new Date().toISOString() });
    scan.timings.set(key, { ...timing, total: Date.now() - t0 });
    if (f) {
      f.fixed = `${{ archive: 'downloaded', files: 'read file by file', estimate: 'estimated from language statistics', 'zip you downloaded': 'measured from the zip you downloaded' }[m.readVia] || 'measured'}${m.assumedFrequency && !scan.localFiles.has(key) ? ', change frequency assumed' : ''}, on attempt ${f.attempts.length}`;
      logLine(`✓ ${repo.fullName}: fixed (${f.fixed})`);
      scan.failures.delete(key);
      scan.fixed.set(key, f);
    }
    return true;
  } catch (err) {
    scan.timings.set(key, { ...timing, total: Date.now() - t0 });
    const d = diagnose(err, repo);
    scan.results.set(key, { ...repo, error: err.message });
    const rec = f || { repo, attempts: [{ at: new Date(t0).toISOString(), method }] };
    rec.diag = d;
    rec.busy = false;
    scan.failures.set(key, rec);
    logLine(`✗ ${repo.fullName}: ${err.message}${d.stepText ? ` (while ${d.stepText})` : ''}`);
    return false;
  }
}

function rebuildReport({ quiet = false } = {}) {
  report = buildReport(cfg, scan.repos.map((r) => scan.results.get(keyOf(r)) || r), scan.problems, { started: scan.started, partial: Boolean(job?.abort?.signal.aborted) });
  report.estimatedRepos = report.repos.filter((r) => r.locEstimated).length;
  if (!quiet) renderAll();
}

// Mix the connections so one slow platform does not hold up the others.
function interleave(list) {
  const by = new Map();
  for (const r of list) by.set(r.connection, [...(by.get(r.connection) || []), r]);
  const out = [];
  for (let i = 0; out.length < list.length; i++) for (const l of by.values()) if (l[i]) out.push(l[i]);
  return out;
}

async function runScan(limit) {
  const started = Date.now();
  const abort = new AbortController();
  job = { running: true, done: 0, total: 0, log: [], full: [], current: 'discovering repositories', abort, estimated: 0 };
  scan = { repos: [], results: new Map(), problems: [], started, localFiles: new Map(), gates: new Map(), failures: new Map(), fixed: new Map(), timings: new Map() };
  const log = logLine;
  log(`cloc-fusion ${VERSION} · scan started ${new Date(started).toISOString()}`);
  renderPlan();
  renderProgress();
  const problems = scan.problems;
  const found = [];
  const overrideFor = overrideMatcher(cfg);
  for (const conn of cfg.connections) {
    const session = sessions[conn.name];
    if (!session) {
      if (locals.length) log(`${conn.name}: not signed in, left out`);
      continue;
    }
    let orgs = conn.orgs;
    try {
      if (orgs === 'all' || !Array.isArray(orgs) || !orgs.length) orgs = allOrgIds(await session.provider.listOrgs(session.api, conn), conn);
    } catch (err) {
      problems.push({ connection: conn.name, error: `could not list ${session.provider.orgNoun}s: ${err.message}` });
      log(`✗ ${conn.name}: ${err.message}`);
      continue;
    }
    await pool(orgs, 4, async (org) => {
      // Listing is retried once, after a pause, before it counts as a problem.
      for (let attempt = 0; ; attempt++) {
        try {
          const list = classifyRepos(cfg, conn, org, await session.provider.listRepos(session.api, org, conn), overrideFor);
          found.push(...list);
          log(`${conn.name} · ${org}: ${list.length} repositories (${list.filter((r) => !r.skip).length} to measure)`);
          return;
        } catch (err) {
          if (attempt < 1 && isTransient(err)) {
            log(`  ${conn.name} · ${org}: ${err.message}; trying again in 5 s`);
            await new Promise((r) => setTimeout(r, 5000));
            continue;
          }
          problems.push({ connection: conn.name, org, error: err.message });
          log(`✗ ${conn.name} · ${org}: ${err.message}`);
          return;
        }
      }
    });
  }
  // Folders and archives picked from this computer: one project each, at the assumed frequency.
  for (const p of locals) {
    const repo = { connection: 'folders', provider: 'local', org: p.org, name: p.name, fullName: p.org === 'folders' ? p.name : `${p.org}/${p.name}` };
    const o = overrideFor(repo);
    found.push({ ...repo, skip: o.exclude ? 'excluded by override' : null, criticality: o.criticality ?? null, scansOverride: o.scans ?? null, modelOverride: o.model ?? null, locOverride: o.loc ?? null });
    scan.localFiles.set(keyOf(repo), p);
  }
  if (locals.length) log(`folders: ${locals.length} project${locals.length === 1 ? '' : 's'} from this computer`);
  let repos = dedupeRepos(found);
  let toMeasure = repos.filter((r) => !r.skip);
  if (limit > 0 && toMeasure.length > limit) {
    toMeasure = toMeasure.slice(0, limit);
    const keep = new Set(toMeasure.map(keyOf));
    repos = repos.filter((r) => r.skip || keep.has(keyOf(r)));
  }
  scan.repos = repos;
  job.total = toMeasure.length;
  job.current = '';
  renderProgress();
  // Each connection has its own adaptive limit; this only bounds the page as a whole.
  await pool(interleave(toMeasure), 16, async (repo) => {
    if (abort.signal.aborted) return;
    job.current = repo.fullName;
    const ok = await measureOne(repo);
    if (ok && scan.results.get(keyOf(repo))?.locEstimated) job.estimated++;
    job.done++;
    renderSoon();
  });
  // Self-correcting: what failed for a passing reason is tried again after a pause, two at a time per connection;
  // an Azure DevOps archive that will not download is read file by file.
  for (const [round, wait] of [[1, 5], [2, 20]]) {
    const again = [...scan.failures.values()].filter((f) => f.diag.transient && !abort.signal.aborted).map((f) => f.repo);
    if (!again.length) break;
    log(`Retrying ${again.length} repositor${again.length === 1 ? 'y' : 'ies'} in ${wait} s, two at a time per connection (round ${round} of 2)…`);
    job.current = `retrying in ${wait} s`;
    renderProgress();
    await new Promise((r) => setTimeout(r, wait * 1000));
    // Gently: two at a time per connection (one, if the platform pushes back again).
    for (const g of scan.gates.values()) Object.assign(g, { limit: Math.min(2, g.max), max: Math.min(2, g.max) });
    await pool(interleave(again), 16, async (repo) => {
      if (abort.signal.aborted) return;
      job.current = `retrying ${repo.fullName}`;
      renderSoon();
      await measureOne(repo, { method: 'auto' });
    });
  }
  rebuildReport({ quiet: true });
  job.running = false;
  const left = scan.failures.size;
  log(`Done: ${report.counts.measured} repositories measured${report.estimatedRepos ? ` (${report.estimatedRepos} with estimated lines)` : ''}${scan.fixed.size ? `, ${scan.fixed.size} fixed by retrying` : ''}${left ? `, ${left} still need${left === 1 ? 's' : ''} attention` : ''}.`);
  renderAll();
  toast(abort.signal.aborted ? 'Scan stopped: the report covers what was measured' : left ? `Scan complete: ${left} repositor${left === 1 ? 'y needs' : 'ies need'} attention (see the options under the progress)` : 'Scan complete: the report is ready');
}

/** Apply one of the options to failed repositories, then rebuild the report. */
async function applyFix(keys, fix) {
  if (!scan || job?.running) return;
  const list = keys.map((k) => scan.failures.get(k)).filter(Boolean);
  if (!list.length) return;
  if (fix === 'zip') return pickZip(list[0]);
  if (fix === 'exclude') {
    for (const f of list) {
      cfg.overrides = { ...(cfg.overrides || {}), [`${f.repo.connection}:${f.repo.fullName}`]: { ...(cfg.overrides?.[`${f.repo.connection}:${f.repo.fullName}`] || {}), exclude: true } };
      scan.results.set(keyOf(f.repo), { ...f.repo, skip: 'excluded by override' });
      scan.failures.delete(keyOf(f.repo));
      logLine(`${f.repo.fullName}: left out (a rule was added; remove it under Rules to measure it again)`);
    }
    save();
    rebuildReport();
    return;
  }
  for (const f of list) f.busy = true;
  renderProgress();
  for (const g of scan.gates.values()) Object.assign(g, { limit: 1, max: 1 });
  const abort = new AbortController();
  for (const f of list) {
    logLine(`${f.repo.fullName}: ${FIX_LABELS[fix].toLowerCase()}…`);
    await measureOne(f.repo, { method: fix === 'files' ? 'tree' : 'auto', assumeFrequency: fix === 'assume' ? localFrequency() : null, signal: abort.signal });
  }
  rebuildReport();
}

/** "Measure a zip I download": the user downloads it signed in, then picks the file. */
function pickZip(f) {
  const input = h('input', { type: 'file', accept: '.zip,.tar.gz,.tgz', hidden: true });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    f.busy = true;
    renderProgress();
    logLine(`${f.repo.fullName}: measuring ${file.name} (${Math.round(file.size / 1024)} KB)…`);
    await measureOne(f.repo, { zipFile: file });
    rebuildReport();
  });
  document.body.append(input);
  input.click();
}
const zipLink = (repo) => {
  try {
    const conn = cfg.connections.find((c) => c.name === repo.connection);
    const p = providerOf(repo.provider);
    return p?.archive ? p.archive(repo, conn).url : repo.webUrl;
  } catch {
    return repo.webUrl;
  }
};

// ---------- the log file ----------
/** A plain-text log of the last scan: setup, timeline, every repository's outcome, and what failed, why, and what was tried. */
function buildLog() {
  const L = [];
  const r = report;
  const sec = (t) => L.push('', `== ${t} ${'='.repeat(Math.max(3, 70 - t.length))}`);
  L.push(`cloc-fusion ${VERSION} · diagnostic log · ${new Date().toISOString()}`);
  L.push(`Page: ${location.protocol === 'file:' ? 'opened from disk (file://)' : location.origin} · Browser: ${navigator.userAgent}`);
  L.push('No tokens or passwords are in this file.');
  sec('Settings');
  L.push(`Commit window ${cfg.windowDays} days · lines counted: ${cfg.locBasis} · file types: ${(cfg.countCategories || []).join(', ')} · archive limit ${Math.round((cfg.maxArchiveBytes || 0) / 1048576)} MB · repositories at once: ${parallelSetting()}`);
  sec('Connections');
  for (const c of cfg.connections) {
    const g = scan?.gates.get(c.name);
    L.push(`${c.name} · ${c.provider} · ${c.apiUrl || '(default address)'} · sign-in: ${status[c.name]?.state || 'not signed in'} · scope: ${Array.isArray(c.orgs) ? c.orgs.join(', ') : c.orgs || 'all'}${g ? ` · at once: started ${g.plan.start}, peak ${g.peak}, slowed down ${g.cuts}×, ceiling ${g.plan.max} (${g.plan.why})` : ''}`);
    const ts = scan ? [...scan.timings.entries()].filter(([k]) => scan.results.get(k)?.connection === c.name).map(([, t]) => t) : [];
    if (ts.length) {
      const med = (k) => {
        const v = ts.map((t) => t[k]).filter((x) => x != null).sort((a, b) => a - b);
        return v.length ? `${(v[Math.floor(v.length / 2)] / 1000).toFixed(1)} s` : 'n/a';
      };
      const slow = (k) => {
        const v = ts.map((t) => t[k]).filter((x) => x != null).sort((a, b) => a - b);
        return v.length ? `${(v[v.length - 1] / 1000).toFixed(1)} s` : 'n/a';
      };
      L.push(`  time per repository (typical / slowest): waited ${med('waited')} / ${slow('waited')} · history ${med('history')} / ${slow('history')} · lines ${med('lines')} / ${slow('lines')}`);
    }
  }
  if (locals.length) L.push(`folders · ${locals.length} project(s) from this computer`);
  if (r) {
    sec('Summary');
    L.push(`${r.counts.discovered} found · ${r.counts.measured} measured · ${r.counts.skipped} skipped · ${r.counts.failed} failed · ${r.counts.empty} empty`);
    L.push(`Lines of code ${fmt(r.totals.lines)} · commits ${fmt(r.totals.commits)} · developers (90 days) ${fmt(r.developers?.total)} · Fusion scans ${fmt(r.totals.scans)} · credits ${r.credits.known ? fmt(r.credits.total, 1) : 'not priced'}`);
    if (scan?.fixed.size) L.push(`Fixed automatically or by an option: ${scan.fixed.size}`);
  }
  if (scan?.failures.size) {
    sec(`Needs attention (${scan.failures.size})`);
    for (const f of scan.failures.values()) {
      const d = f.diag;
      L.push(`✗ ${f.repo.fullName}  [${f.repo.connection}]`);
      L.push(`  What happened: ${d.title}${d.stepText ? `, while ${d.stepText}` : ''}`);
      L.push(`  Error: ${d.message}`);
      if (d.status || d.path) L.push(`  Request: ${d.path || ''}${d.status ? ` → HTTP ${d.status}` : ''}`);
      L.push(`  Why: ${d.explain}`);
      L.push(`  Tried: ${f.attempts.map((a) => `${a.at.slice(11, 19)} ${a.method}`).join(' → ')}`);
      L.push(`  Options: ${d.fixes.map((x) => FIX_LABELS[x]).join(' · ')}`);
      L.push(`  Repository: default branch ${f.repo.defaultBranch || '(none)'}${f.repo.sizeKb != null ? ` · size ${fmt(f.repo.sizeKb)} KB` : ''}${f.repo.webUrl ? ` · ${f.repo.webUrl}` : ''}`);
    }
  }
  if (scan?.fixed.size) {
    sec(`Fixed (${scan.fixed.size})`);
    for (const f of scan.fixed.values()) L.push(`✓ ${f.repo.fullName}: first failed with "${f.diag.message}"${f.diag.stepText ? ` while ${f.diag.stepText}` : ''}; ${f.fixed}`);
  }
  if (r) {
    sec('Every repository');
    // Seconds: waiting for a free slot on the connection, then the history and the lines (read at
    // the same time, so the repository's own time is the longer of the two, not their sum).
    L.push('Seconds: "Waited" is time queued behind other repositories on the same connection; "History" and "Lines" run at the same time.');
    L.push(['Repository', 'Connection', 'Status', 'Read via', 'Waited (s)', 'History (s)', 'Lines (s)', 'Lines of code', 'Commits', 'Developers (90 d)', 'Change frequency'].join('\t'));
    const sec1 = (ms) => (ms == null ? '' : (ms / 1000).toFixed(1));
    for (const x of r.repos) {
      const t = scan?.timings.get(keyOf(x)) || {};
      L.push([x.fullName, x.connection, x.error ? `failed: ${x.error}` : x.skip ? `skipped: ${x.skip}` : x.empty ? 'empty' : 'measured', x.readVia || x.engine || '', sec1(t.waited), sec1(t.history), sec1(t.lines), x.lines ?? x.loc ?? '', x.commits ?? '', x.devs90 ?? '', x.frequencyLabel || ''].join('\t'));
    }
    if (r.notes?.length) {
      sec('Why numbers may differ');
      for (const n of r.notes) {
        L.push(`${n.level === 'warn' ? '!' : '•'} ${n.title}: ${n.detail}`);
        for (const i of n.items || []) L.push(`    - ${i}`);
      }
    }
    if (r.problems?.length) {
      sec('Listing problems');
      for (const p of r.problems) L.push(`✗ ${p.connection}${p.org ? ` / ${p.org}` : ''}: ${p.error}`);
    }
  }
  sec('Timeline');
  L.push(...(job?.full || []));
  return L.join('\n') + '\n';
}
const downloadLog = () => download(`cloc-fusion-log-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.txt`, buildLog(), 'text/plain');
function repriceNow() {
  if (!report || job?.running) return renderEstimate();
  const estimated = report.estimatedRepos;
  report = reprice(report, { fusion: cfg.fusion, totals: cfg.totals, overrides: cfg.overrides });
  report.estimatedRepos = estimated;
  renderEstimate();
}

// ---------- the side column ----------
const allSignedIn = () => cfg.connections.length > 0 && cfg.connections.every((c) => status[c.name]?.state === 'ok');
// Ready to scan: every connection signed in, or folders picked (connections not signed in are left out).
const canScan = () => allSignedIn() || (locals.length > 0 && !job?.running);
function renderPlan() {
  const box = $('#plan');
  const ok = cfg.connections.filter((c) => status[c.name]?.state === 'ok').length;
  const priced = (cfg.fusion.models || []).some((m) => Number(m.creditsPer10k) > 0);
  const limit = h('input', { type: 'number', min: 0, placeholder: 'all', id: 'limit', style: 'max-width:110px' });
  const running = job?.running;
  box.replaceChildren(
    h('div', { class: 'eyebrow' }, 'Ready check'),
    cfg.connections.length || !locals.length ? h('div', { class: `check${allSignedIn() ? ' ok' : ''}` }, h('i', null, allSignedIn() ? '✓' : '1'), `${ok} of ${cfg.connections.length} connection${cfg.connections.length === 1 ? '' : 's'} signed in`) : '', // replaceChildren would print null
    locals.length ? h('div', { class: 'check ok' }, h('i', null, '✓'), `${locals.length} project${locals.length === 1 ? '' : 's'} from folders or archives`) : '',
    h('div', { class: `check${priced ? ' ok' : ''}` }, h('i', null, priced ? '✓' : '2'), priced ? 'Fusion pricing set' : 'Set credits per 10K LOC'),
    h(
      'div',
      { style: 'display:grid;gap:10px;margin-top:14px' },
      running
        ? h('button', { type: 'button', class: 'big danger', onclick: () => (job.abort.abort(), toast('Stopping after the repositories in progress…')) }, icon('stop'), 'Stop the scan')
        : h('button', { type: 'button', class: 'golden big', disabled: !canScan(), title: canScan() ? '' : 'Sign in to every connection, or add folders or zip files, first', onclick: () => runScan(Number(limit.value) || 0).catch((err) => ((job.running = false), toast(err.message, true), renderPlan())) }, icon('play'), 'Calculate Fusion credits'),
      running ? null : h('div', { class: 'row', style: 'justify-content:center' }, h('span', { class: 'unit' }, 'Try with the first'), limit, h('span', { class: 'unit' }, 'repositories')),
    ),
  );
}
/** Redraws the progress at most ten times a second: a large scan finishes many repositories a second. */
let renderTimer = null;
function renderSoon() {
  renderTimer ??= setTimeout(() => {
    renderTimer = null;
    renderProgress();
  }, 100);
}

function renderProgress() {
  const box = $('#progress');
  if (!job) return (box.hidden = true);
  box.hidden = false;
  const pct = job.total ? Math.floor((job.done / job.total) * 100) : job.running ? 0 : 100;
  box.replaceChildren(
    ...[
      h('div', { class: 'eyebrow' }, job.running ? 'Scanning' : 'Scan complete'),
      h('div', { class: 'row', style: 'justify-content:space-between;margin:10px 0 8px' }, h('div', { class: 'big-figure', style: 'font-size:30px' }, `${pct}%`), h('div', { class: 'unit' }, `${fmt(job.done)} / ${fmt(job.total)} repositories`)),
      h('div', { class: 'bar' }, h('span', { style: `width:${pct}%` })),
      job.running ? h('div', { class: 'unit', style: 'margin-top:8px' }, h('span', { class: 'spin' }), ` ${job.current || 'measuring…'}`) : null,
      job.running && cfg.connections.some(isGitLabCom) ? h('div', { class: 'unit', style: 'margin-top:6px' }, 'GitLab.com free plans allow 100 requests a minute: if GitLab asks the page to slow down, it waits and carries on.') : null,
      !job.running ? fixPanel() : null,
      !job.running && scan?.problems.length ? h('div', { class: 'warn-box' }, `${scan.problems.length} problem${scan.problems.length === 1 ? '' : 's'} while listing repositories:`, h('ul', null, scan.problems.slice(0, 5).map((p) => h('li', null, `${p.connection}${p.org ? ` · ${p.org}` : ''}: ${p.error}`)))) : null,
      h('details', { class: 'more', style: 'margin-top:10px', open: job.running }, h('summary', null, 'Activity'), h('div', { class: 'log', id: 'log' }, job.log.join('\n'))),
      h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { type: 'button', class: 'sm', onclick: downloadLog, title: 'Every step, every repository, and what failed, why and what was tried. No tokens.' }, icon('download'), 'Download the log')),
    ].filter(Boolean),
  );
  const log = $('#log');
  if (log) log.scrollTop = log.scrollHeight;
}
// Repositories that still failed after the automatic retries: why, and the options that can fix them.
function fixPanel() {
  if (!scan?.failures.size) return scan?.fixed.size ? h('div', { class: 'ok-box' }, `${scan.fixed.size} repositor${scan.fixed.size === 1 ? 'y' : 'ies'} failed at first and ${scan.fixed.size === 1 ? 'was' : 'were'} fixed by retrying. The log has the details.`) : null;
  const all = [...scan.failures.values()];
  const busy = all.some((f) => f.busy);
  const btn = (keys, fix, primary) => h('button', { type: 'button', class: `sm${primary ? ' primary' : ''}`, disabled: busy, onclick: () => applyFix(keys, fix) }, FIX_LABELS[fix]);
  return h(
    'div',
    { class: 'fix-box' },
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('b', null, `${all.length} repositor${all.length === 1 ? 'y needs' : 'ies need'} attention`), all.length > 1 ? btn(all.map((f) => keyOf(f.repo)), 'retry', true) : null),
    h('p', { class: 'unit', style: 'margin:4px 0 8px' }, 'Each was retried automatically. Pick an option for each: the report updates as soon as one works.'),
    h(
      'ul',
      null,
      all.map((f) => {
        const k = keyOf(f.repo);
        const d = f.diag;
        return h(
          'li',
          null,
          h('div', { class: 'fix-head' }, h('span', null, f.repo.fullName), f.busy ? h('span', { class: 'spin' }) : null),
          h('div', { class: 'fix-why' }, h('b', null, d.title), d.stepText ? ` while ${d.stepText}` : '', d.status ? ` (HTTP ${d.status})` : ''),
          h('details', null, h('summary', null, 'Why, and what the options do'), h('p', null, d.explain), h('p', { class: 'mono' }, d.message), d.fixes.includes('zip') ? h('p', null, 'Measure a zip I download: ', h('a', { href: zipLink(f.repo), target: '_blank', rel: 'noopener noreferrer' }, 'download the code'), ' (opens in your signed-in browser), then pick the file. History is still read from the platform if it answers.') : null, h('p', null, `Tried ${f.attempts.length}×: ${f.attempts.map((a) => a.method).join(', ')}.`)),
          h('div', { class: 'row fix-actions' }, d.fixes.map((x, i) => btn([k], x, i === 0))),
        );
      }),
    ),
  );
}
function renderEstimate() {
  const box = $('#estimate');
  if (!report) {
    box.replaceChildren(h('div', { class: 'eyebrow' }, 'Live estimate'), h('p', { class: 'unit', style: 'margin:10px 0 0' }, 'Run a scan: the credits appear here and follow every pricing change instantly.'));
    return;
  }
  const r = report;
  const known = r.credits.known;
  const name = `cloc-fusion-report-${r.generatedAt.slice(0, 10)}`;
  // Folders and archives only: projects, and no history to show.
  const onlyLocal = r.repos.length > 0 && r.repos.every((x) => x.engine === 'local' || x.provider === 'local');
  box.replaceChildren(
    h('div', { class: 'eyebrow' }, 'Live estimate'),
    h('div', { class: 'big-figure', style: 'margin:10px 0 4px' }, known ? fmt(r.credits.total, r.credits.total < 100 ? 1 : 0) : fmt(r.totals.unitScans)),
    h('div', { class: 'unit' }, known ? `Fusion credits · ${r.settings.fusion.periodMonths} months · ${fmt(r.credits.bundles)} bundle${r.credits.bundles === 1 ? '' : 's'}` : '10K-unit Fusion scans (set credits per 10K LOC)'),
    h('div', { class: 'tiles', style: 'margin-top:14px' }, h('div', { class: 'tile' }, h('span', null, onlyLocal ? 'Projects' : 'Repositories'), h('b', null, fmt(r.counts.measured))), h('div', { class: 'tile' }, h('span', null, 'Lines of code'), h('b', null, fmt(r.totals.lines))), h('div', { class: 'tile', style: onlyLocal ? 'grid-column:1/-1' : null }, h('span', null, 'Fusion scans'), h('b', null, fmt(r.totals.scans))), onlyLocal ? null : h('div', { class: 'tile' }, h('span', null, 'Commits'), h('b', null, fmt(r.totals.commits))), onlyLocal ? null : h('div', { class: 'tile', style: 'grid-column:1/-1', title: 'Unique across repositories, bots excluded' }, h('span', null, 'Contributing developers · last 90 days'), h('b', null, fmt(r.developers?.total)))),
    // The estimate is not an error: it and every other difference are explained in the notes below.
    h(
      'div',
      { class: 'row', style: 'margin-top:14px' },
      h('button', { type: 'button', class: 'primary', onclick: () => openReport() }, icon('report'), 'Open the full report'),
      h('button', { type: 'button', class: 'sm', onclick: () => download(`${name}.html`, toHtml(report), 'text/html') }, icon('download'), 'HTML'),
      h('button', { type: 'button', class: 'sm', onclick: () => download(`${name}.csv`, `﻿${toCsv(report)}`, 'text/csv') }, 'CSV'),
      h('button', { type: 'button', class: 'sm', onclick: () => download(`cloc-fusion-contributors-${r.generatedAt.slice(0, 10)}.csv`, toContributorsCsv(report), 'text/csv') }, 'Contributors'),
      h('button', { type: 'button', class: 'sm', onclick: () => download(`${name}.json`, JSON.stringify(report, null, 2), 'application/json') }, 'JSON'),
      scan ? h('button', { type: 'button', class: 'sm', onclick: downloadLog, title: 'A detailed log of the scan: every repository, what failed, why and what was tried' }, 'Log') : null,
    ),
    h('div', { class: 'unit', style: 'margin-top:10px' }, `Measured ${new Date(r.generatedAt).toLocaleString()} · cloc-fusion ${r.version}${r.partial ? ' · partial' : ''}`),
    notesBox(r.notes),
  );
}
// "Why numbers may differ": folded at the bottom of the estimate; the same notes are in every report.
function notesBox(notes) {
  if (!notes?.length) return '';
  const warn = notes.filter((x) => x.level === 'warn').length;
  return h(
    'details',
    { class: 'notes' },
    h('summary', null, `Why numbers may differ · ${notes.length} note${notes.length === 1 ? '' : 's'}`, warn ? h('span', { class: 'warn' }, ` (${warn} to check)`) : null),
    h('ol', null, notes.map((x) => h('li', null, h('b', null, x.title), h('p', null, x.detail), x.items?.length ? h('ul', null, [...x.items.slice(0, 10).map((i) => h('li', null, i)), x.items.length > 10 ? h('li', null, `…and ${x.items.length - 10} more (in the HTML and JSON reports)`) : null]) : null))),
  );
}
function openReport() {
  const url = URL.createObjectURL(new Blob([toHtml(report)], { type: 'text/html' }));
  const w = window.open(url, '_blank', 'noopener');
  if (!w) download(`cloc-fusion-report-${report.generatedAt.slice(0, 10)}.html`, toHtml(report), 'text/html');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function renderAll() {
  renderConnections();
  renderLocal();
  renderPricing();
  renderSettings();
  renderOverrides();
  renderPlan();
  renderProgress();
  renderEstimate();
}

// ---------- settings files ----------
function exportSettings() {
  const out = clone(cfg);
  for (const c of out.connections) c.auth = { method: c.auth?.method || 'pat', ...(c.auth?.username ? { username: c.auth.username } : {}) };
  download('cloc-fusion.config.json', JSON.stringify(out, null, 2), 'application/json');
}
async function importSettings(file) {
  try {
    if (file.size > 1048576) throw new Error('that file is too big for settings');
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== 'object') throw new Error('not a settings file');
    const src = data.tool === 'cloc-fusion' && data.settings ? data.settings : data; // a report's settings work too
    // Only known settings, each of the expected type, are taken from the file.
    const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const plain = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype'));
    if (obj(src.fusion)) {
      const f = plain(src.fusion);
      if (f.models !== undefined && !Array.isArray(f.models)) delete f.models;
      if (Array.isArray(f.models)) f.models = f.models.filter(obj).slice(0, 20).map((m, i) => ({ id: String(m.id ?? `model-${i + 1}`).slice(0, 60), name: String(m.name ?? '').slice(0, 80), creditsPer10k: Number.isFinite(Number(m.creditsPer10k)) && m.creditsPer10k !== null && m.creditsPer10k !== '' ? Number(m.creditsPer10k) : null }));
      for (const k of ['byFrequency', 'byCriticality']) if (f[k] !== undefined && !obj(f[k])) delete f[k];
      cfg.fusion = { ...cfg.fusion, ...f };
    }
    if (obj(src.totals)) for (const k of ['extraPercent', 'bundleCredits']) if (Number.isFinite(Number(src.totals[k]))) cfg.totals[k] = Number(src.totals[k]);
    if (obj(src.overrides)) cfg.overrides = { ...(cfg.overrides || {}), ...Object.fromEntries(Object.entries(plain(src.overrides)).filter(([, v]) => obj(v))) };
    const types = { windowDays: 'number', includeArchived: 'boolean', includeForks: 'boolean', includeMerges: 'boolean', countMinified: 'boolean', locBasis: 'string', maxFileBytes: 'number' };
    for (const [k, t] of Object.entries(types)) if (typeof src[k] === t) cfg[k] = src[k];
    for (const k of ['countCategories', 'exclude', 'include', 'bots']) if (Array.isArray(src[k])) cfg[k] = src[k].map(String).slice(0, 200);
    if (Array.isArray(src.connections)) {
      for (const c of src.connections) {
        if (!c || !SUPPORTED.includes(c.provider) || !c.name || cfg.connections.some((x) => x.name === c.name)) continue;
        cfg.connections.push({ name: String(c.name), provider: c.provider, apiUrl: typeof c.apiUrl === 'string' ? c.apiUrl : undefined, orgs: c.orgs === 'all' ? 'all' : Array.isArray(c.orgs) ? c.orgs.map(String) : [], ...(c.includePersonal === false ? { includePersonal: false } : {}), include: c.include, exclude: c.exclude, auth: { method: 'pat' } });
      }
    }
    save();
    renderAll();
    repriceNow();
    toast('Settings imported');
  } catch (err) {
    toast(`Could not import: ${err.message}`, true);
  }
}

// ---------- start ----------
function setTheme(t) {
  if (t === 'dark') D.documentElement.setAttribute('data-theme', 'dark');
  else D.documentElement.setAttribute('data-theme', 'light');
  store.set('cf-theme', t);
}
export function start() {
  $('#version').textContent = `v${VERSION}`;
  // Light unless this browser chose dark.
  setTheme(store.get('cf-theme') === 'dark' ? 'dark' : 'light');
  $('#theme').addEventListener('click', () => setTheme(D.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'));
  $('#export').addEventListener('click', exportSettings);
  $('#import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) importSettings(f);
  });
  $('#reset').addEventListener('click', () => {
    if (!confirm('Reset every setting to the defaults? Connections you added are removed too.')) return;
    for (const c of cfg.connections) signOut(c);
    try {
      localStorage.removeItem(STORE);
    } catch {}
    cfg = startingSettings();
    report = null;
    job = null;
    renderAll();
  });
  addEventListener('beforeunload', (e) => {
    if (job?.running) e.preventDefault();
  });
  renderAll();
}
