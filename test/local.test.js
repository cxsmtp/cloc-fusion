// Code that is not in Git: folders and archives measured as projects (cloc-fusion folder, and the
// standalone page's "No Git?" card), each at an assumed change frequency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findProjects, measureLocal, scanLocal, parseFrequency } from '../src/local.js';
import { measureLocalProject, projectsFromFolder } from '../src/browser/engine.js';
import { normalizeConfig } from '../src/config.js';
import { tar } from '../bench/mock-github.js';
import { zip } from './zip.js';

const JS = 'const a = 1;\n// note\n\nconst b = 2;\n'; // 2 code lines
const PY = 'def f():\n    return 1\n'; // 2 code lines

async function estate() {
  const root = await mkdtemp(join(tmpdir(), 'cloc-fusion-local-'));
  const put = async (rel, text) => {
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), text);
  };
  await put('code/payments/src/a.js', JS);
  await put('code/payments/node_modules/lib/i.js', 'x = 1;\n'.repeat(50)); // dependency: not counted
  await put('code/payments/.svn/pristine/a.js', JS); // version control: not counted
  await put('code/payments/README.md', '# Payments\n');
  await writeFile(join(root, 'code/web.zip'), zip([{ path: 'web/app/m.py', content: PY }, { path: 'web/.hg/store/x.py', content: PY }, { path: 'web/dist/bundle.js', content: JS }]));
  await writeFile(join(root, 'code/infra.tgz'), gzipSync(tar([{ path: 'infra/main.tf', content: 'resource "x" "y" {}\n' }])));
  await put('code/notes.txt', 'loose file at the top: belongs to no project\n');
  return root;
}

test('frequencies: ids, short names and everyday words; anything else is refused with the choices', () => {
  assert.equal(parseFrequency(undefined), 'month');
  assert.equal(parseFrequency('Monthly'), 'month');
  assert.equal(parseFrequency('2 weeks'), '2-weeks');
  assert.equal(parseFrequency('weekly'), 'more-5-week');
  assert.equal(parseFrequency('quarterly'), '3-months');
  assert.equal(parseFrequency('1-5-week'), '1-5-week');
  assert.equal(parseFrequency('Dormant'), 'rare');
  assert.throws(() => parseFrequency('sometimes'), /unknown frequency "sometimes": use one of more-5-week/);
});

test('projects: a folder or archive is one; --each makes each folder and archive inside one', async () => {
  const root = await estate();
  try {
    const one = await findProjects([join(root, 'code/payments'), join(root, 'code/web.zip')]);
    assert.deepEqual(one.map((p) => [p.name, p.kind]), [['payments', 'dir'], ['web', 'zip']]);
    const each = await findProjects([join(root, 'code')], { each: true });
    assert.deepEqual(each.map((p) => [p.org, p.name, p.kind]), [['code', 'infra', 'tgz'], ['code', 'payments', 'dir'], ['code', 'web', 'zip']]);
    // Same name twice stays two projects.
    const twice = await findProjects([join(root, 'code/payments'), join(root, 'code/payments')]);
    assert.deepEqual(twice.map((p) => p.name), ['payments', 'payments (2)']);
    await assert.rejects(findProjects([join(root, 'missing')]), /no such folder or file/);
    await assert.rejects(findProjects([join(root, 'code/notes.txt')]), /not a folder, \.zip, \.tar\.gz or \.tgz/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('measuring: same counting rules as a repository, no history, an assumed frequency', async () => {
  const root = await estate();
  try {
    const [payments, web, infra] = await Promise.all(
      [
        { path: join(root, 'code/payments'), kind: 'dir' },
        { path: join(root, 'code/web.zip'), kind: 'zip' },
        { path: join(root, 'code/infra.tgz'), kind: 'tgz' },
      ].map((p) => measureLocal(p, { frequency: '2-weeks' })),
    );
    assert.equal(payments.loc, 2, 'node_modules and .svn are not counted');
    assert.equal(payments.languages.JavaScript.files, 1);
    assert.equal(web.loc, 2, '.hg and dist are not counted');
    assert.equal(web.mainLanguage, 'Python');
    assert.equal(infra.loc, 1);
    assert.equal(payments.commits, null);
    assert.equal(payments.assumedFrequency, '2-weeks');
    assert.equal(payments.engine, 'local');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the report: the assumed frequency sets the cadence, and no local path is in it', async () => {
  const root = await estate();
  try {
    const projects = await findProjects([join(root, 'code')], { each: true });
    const cfg = normalizeConfig({ fusion: { models: [{ id: 'm', name: 'Fusion', creditsPer10k: 2 }] } });
    const report = await scanLocal(cfg, projects, { frequency: 'month' });
    assert.equal(report.counts.measured, 3);
    assert.equal(report.totals.lines, 5);
    for (const r of report.repos) {
      assert.equal(r.frequency, 'month');
      assert.match(r.frequencyLabel, /About once a month \(assumed: no history\)/);
      assert.equal(r.scans, 6);
      assert.equal(r.commitsPerWeek, null);
      assert.equal(r.path, undefined);
    }
    // 3 projects × 1 unit × 6 scans × 2 credits.
    assert.equal(report.credits.base, 36);
    assert.ok(!JSON.stringify(report).includes(root), 'the folders’ location stays on this computer');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cloc-fusion folder: end to end, with no configuration file', async () => {
  const root = await estate();
  try {
    const bin = fileURLToPath(new URL('../bin/cloc-fusion.js', import.meta.url));
    const out = join(root, 'out');
    const r = spawnSync(process.execPath, [bin, 'folder', join(root, 'code'), '--each', '--frequency', 'quarterly', '--out', out, '--format', 'json'], { cwd: root, encoding: 'utf8', env: { ...process.env, CLOC_FUSION_NO_UPDATE_CHECK: '1', NO_COLOR: '1' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /3 projects to measure; no commit history, so each is priced as changing about once in 3 months/);
    assert.match(r.stdout, /Projects: 3 found, 3 measured/);
    const report = JSON.parse(await readFile(join(out, 'cloc-fusion-report.json'), 'utf8'));
    assert.deepEqual(report.repos.map((x) => x.fullName).sort(), ['code/infra', 'code/payments', 'code/web']);
    assert.ok(report.repos.every((x) => x.frequency === '3-months' && x.scans === 4));
    const bad = spawnSync(process.execPath, [bin, 'folder'], { cwd: root, encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /name at least one folder or archive/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the page: a picked folder becomes projects, measured in the browser like the CLI', async () => {
  const file = (path, text) => Object.assign(new Blob([text]), { name: path.split('/').pop(), webkitRelativePath: path });
  const picked = [
    file('code/payments/src/a.js', JS),
    file('code/payments/node_modules/lib/i.js', 'x = 1;\n'),
    file('code/payments/.svn/pristine/a.js', JS),
    file('code/web.zip', zip([{ path: 'web/app/m.py', content: PY }])),
    file('code/infra.tgz', gzipSync(tar([{ path: 'infra/main.tf', content: 'resource "x" "y" {}\n' }]))),
    file('code/notes.txt', 'loose'),
  ];
  const whole = projectsFromFolder(picked);
  assert.deepEqual(whole.map((p) => [p.name, p.kind, p.files.length]), [['code', 'dir', 6]]);
  const each = projectsFromFolder(picked, { each: true });
  assert.deepEqual(each.map((p) => [p.org, p.name, p.kind]), [['code', 'infra', 'tgz'], ['code', 'payments', 'dir'], ['code', 'web', 'zip']]);
  const [infra, payments, web] = await Promise.all(each.map((p) => measureLocalProject(p, { frequency: 'year' })));
  assert.equal(payments.loc, 2, 'node_modules and .svn are not counted');
  assert.equal(web.loc, 2);
  assert.equal(infra.loc, 1);
  assert.equal(web.assumedFrequency, 'year');
});
