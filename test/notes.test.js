// "Why numbers may differ": every place two figures can look inconsistent is explained in the report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, reprice } from '../src/report/build.js';
import { normalizeConfig } from '../src/config.js';
import { toHtml } from '../src/report/html.js';
import { toMarkdown, consoleSummary } from '../src/report/text.js';
import { looksAutomated } from '../src/report/notes.js';
import { isBot } from '../src/commits.js';

const at = new Date().toISOString();
const C = (email, name, commits, bot = false) => ({ email, name, commits, lastCommitAt: at, bot });
const repo = (fullName, extra) => ({ fullName, org: 'acme', connection: 'gh', provider: 'github', analyzedAt: at, loc: 20000, commits: 300, ...extra });

function sample() {
  const cfg = normalizeConfig({ connections: [], windowDays: 365 });
  return buildReport(cfg, [
    repo('acme/api', { contributors90: [C('bhawani@corp.test', 'Bhawani Singh', 40), C('copilot@corp.test', 'GitHub Copilot', 100), C('noreply@anthropic.com', 'Claude', 50), C('1+dependabot[bot]@users.noreply.github.com', 'dependabot[bot]', 3, true)] }),
    repo('acme/web', { locEstimated: true, contributors90: [C('123+bhawani@users.noreply.github.com', 'Bhawani Singh', 2), C('bhawani@corp.test', 'Bhawani Singh', 5)] }),
    repo('acme/docs', { locEstimated: true }), // history not read
    { fullName: 'acme/broken', org: 'acme', connection: 'gh', provider: 'github', error: 'HTTP 500' },
  ]);
}

test('the notes explain every difference, with the numbers', () => {
  const r = sample();
  const by = Object.fromEntries(r.notes.map((x) => [x.id, x]));
  assert.ok(by['loc-estimated'].title.includes('2 repositories'));
  assert.deepEqual([...by['loc-estimated'].items].sort(), ['acme/docs', 'acme/web']);
  assert.match(by['loc-estimated'].detail, /not an error/);
  assert.match(by['commit-windows'].detail, /"Commits" \(900\) counts the last 365 days/);
  assert.match(by['commit-windows'].detail, /last 90 days only \(200\)/);
  assert.equal(r.developers.total, 3); // two addresses for Bhawani, and Copilot
  assert.match(by['same-name'].detail, /3 developers may be 2 people/);
  assert.deepEqual(by['same-name'].items, ['Bhawani Singh: bhawani@corp.test, 123+bhawani@users.noreply.github.com']);
  assert.deepEqual(by.automation.items, ['GitHub Copilot <copilot@corp.test>: 100 commits']);
  assert.ok(by.bots);
  assert.match(by['dev-overlap'].detail, /\(4 in all\).*\(3\)/);
  assert.equal(by['dev-coverage'].title, 'Developers come from 2 of 3 repositories');
  assert.deepEqual(by['dev-coverage'].items, ['acme/docs']);
  assert.deepEqual(by.failed.items, ['acme/broken: HTTP 500']);
  assert.equal(by.failed.level, 'warn');
});

test('the notes reach every output, and a repriced report keeps them', () => {
  const r = sample();
  assert.match(toHtml(r), /Why numbers may differ · \d+ notes/);
  assert.match(toMarkdown(r), /## Why numbers may differ[\s\S]*Bhawani Singh/);
  assert.match(consoleSummary(r), /Why numbers may differ[\s\S]*! Lines of code for 2 repositories are estimated/);
  assert.equal(JSON.parse(JSON.stringify(r)).notes.length, r.notes.length);
  assert.equal(reprice(r, {}).notes.length, r.notes.length);
});

test('Claude is a bot by default; a bot listed in the settings is no longer counted, and the automation note goes', () => {
  assert.ok(isBot('noreply@anthropic.com', 'Claude'));
  assert.ok(!isBot('claude.dupont@corp.test', 'Claude Dupont')); // a person named Claude is not
  const cfg = normalizeConfig({ connections: [], windowDays: 90, bots: ['copilot@corp.test'] });
  const r = buildReport(cfg, [repo('acme/api', { commits: 140, contributors90: [C('ana@corp.test', 'Ana', 40), C('copilot@corp.test', 'GitHub Copilot', 100)] })]);
  assert.equal(r.developers.total, 1);
  assert.ok(!r.notes.some((x) => x.id === 'automation'));
  assert.ok(!r.notes.some((x) => x.id === 'commit-windows')); // same window, same total: nothing to explain
  assert.ok(looksAutomated({ name: 'GitHub Copilot' }));
  assert.ok(!looksAutomated({ name: 'Ana Ruiz', email: 'ana@corp.test' }));
});
