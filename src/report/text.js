// The console summary and the Markdown report.
import { num, status, modelName } from './format.js';

function creditsLine(report) {
  const c = report.credits;
  if (!c.known) return `Fusion credits: not priced — set "creditsPer10k" for your Fusion model(s) (block-scans: ${num(report.totals.unitScans)})`;
  const extra = c.settings.extraPercent ? ` + ${num(c.settings.extraPercent, 2)}% extra = ${num(c.total, 1)}` : '';
  return `Fusion credits over ${report.settings.fusion.periodMonths} months: ${num(c.base, 1)}${extra} → ${num(c.bundles)} bundle(s) of ${num(c.settings.bundleCredits)}`;
}

function pad(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((v, i) => (i === 0 ? String(v).padEnd(widths[i]) : String(v).padStart(widths[i]))).join('  ')).join('\n');
}

export function consoleSummary(report, { top = 15 } = {}) {
  const t = report.totals;
  const k = report.counts;
  const out = [];
  // Folders and archives only (cloc-fusion folder): projects, and no history to report.
  const local = report.repos.length > 0 && report.repos.every((r) => r.engine === 'local' || r.provider === 'local');
  const noun = local ? 'projects' : 'repositories';
  out.push('');
  out.push(`${local ? 'Projects' : 'Repositories'}: ${num(k.discovered)} found, ${num(k.measured)} measured, ${num(k.skipped)} skipped, ${num(k.failed)} failed`);
  out.push(`Lines of code: ${num(t.lines)} in ${num(t.repos)} ${noun} (${num(t.units)} blocks of 10,000 lines, each ${local ? 'project' : 'repository'} rounded up)`);
  if (!local) out.push(`Commits in the window: ${num(t.commits)}`);
  if (report.developers && !local) out.push(`Contributing developers, last 90 days: ${num(report.developers.total)} unique (plus ${num(report.developers.bots || 0)} bots, listed separately)`);
  out.push(`Suggested Fusion scans over ${report.settings.fusion.periodMonths} months: ${num(t.scans)} (priced as ${num(t.unitScans)} block-scans: each scan × its repository's blocks of 10,000 lines)`);
  out.push(creditsLine(report));
  out.push('');
  const freq = report.byFrequency.filter((f) => f.repos);
  if (freq.length) {
    out.push(pad([['Change frequency', 'Repos', 'LOC', 'Scans', 'Credits'], ...freq.map((f) => [f.label, num(f.repos), num(f.lines), num(f.scans), report.credits.known ? num(f.credits, 1) : '—'])]));
    out.push('');
  }
  const rows = report.repos.filter((r) => r.included && r.units).slice(0, top);
  if (rows.length) {
    out.push(local ? `Projects${report.repos.filter((r) => r.included && r.units).length > rows.length ? ` (first ${rows.length}, by name)` : ''}:` : `Busiest ${rows.length} repositories:`);
    out.push(pad([[local ? 'Project' : 'Repository', 'LOC', ...(local ? [] : ['Commits/wk']), 'Scans', 'Credits'], ...rows.map((r) => [r.fullName.length > 50 ? '…' + r.fullName.slice(-49) : r.fullName, num(r.lines), ...(local ? [] : [num(r.commitsPerWeek, 1)]), num(r.scans), r.credits === null ? '—' : num(r.credits, 1)])]));
  }
  const notes = report.notes || [];
  if (notes.length) {
    out.push('', `Why numbers may differ (details in the HTML and JSON reports):`);
    for (const x of notes) out.push(`  ${x.level === 'warn' ? '!' : '•'} ${x.title}`);
  }
  return out.join('\n');
}

const md = (s) =>
  String(s ?? '')
    .replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])
    .replace(/[|\\[\]*_`]/g, (c) => `\\${c}`)
    .replace(/[\r\n]+/g, ' ');

export function toMarkdown(report) {
  const t = report.totals;
  const k = report.counts;
  const f = report.settings.fusion;
  const L = [];
  L.push('# Fusion scan sizing report', '');
  L.push(`Generated ${report.generatedAt} by cloc-fusion ${report.version}. Commit window: ${report.settings.windowDays} days; projection: ${f.periodMonths} months.`, '');
  L.push('## Summary', '');
  L.push('| | |', '|---|---|');
  L.push(`| Repositories found / measured | ${num(k.discovered)} / ${num(k.measured)} (${num(k.skipped)} skipped, ${num(k.failed)} failed) |`);
  L.push(`| Lines of code | ${num(t.lines)} (${num(t.units)} blocks of 10,000 lines, each repository rounded up) |`);
  L.push(`| Commits in window | ${num(t.commits)} |`);
  if (report.developers) L.push(`| Contributing developers (90 days) | ${num(report.developers.total)} |`, `| Bots (90 days) | ${num(report.developers.bots || 0)} |`);
  L.push(`| Suggested Fusion scans | ${num(t.scans)} (priced as ${num(t.unitScans)} block-scans: each scan × its repository's blocks of 10,000 lines) |`);
  L.push(`| ${report.credits.known ? 'Fusion credits' : 'Fusion credits (not priced)'} | ${report.credits.known ? `${num(report.credits.total, 1)} → ${num(report.credits.bundles)} bundle(s)` : 'set credits per 10K LOC'} |`, '');
  L.push('## By change frequency', '');
  L.push('| Change frequency | Repos | LOC | Fusion scans each | Total scans | Credits |', '|---|--:|--:|--:|--:|--:|');
  for (const b of report.byFrequency) if (b.repos) L.push(`| ${b.label} | ${num(b.repos)} | ${num(b.lines)} | ${num(f.byFrequency[b.id]?.scans)} | ${num(b.scans)} | ${report.credits.known ? num(b.credits, 1) : '—'} |`);
  L.push('', '## By organization', '');
  L.push('| Connection | Organization | Repos | Measured | LOC | Commits | Devs (90 d) | Scans | Credits |', '|---|---|--:|--:|--:|--:|--:|--:|--:|');
  for (const o of report.byOrg) L.push(`| ${md(o.connection)} | ${md(o.org)} | ${num(o.repos)} | ${num(o.counted)} | ${num(o.lines)} | ${num(o.commits)} | ${num(o.devs90)} | ${num(o.scans)} | ${report.credits.known ? num(o.credits, 1) : '—'} |`);
  L.push('', '## Repositories', '');
  L.push('| Repository | Language | LOC | Commits | Commits/wk | Devs (90 d) | Frequency | Scans | Model | Credits | Status |', '|---|---|--:|--:|--:|--:|---|--:|---|--:|---|');
  for (const r of report.repos) {
    L.push(`| ${md(r.fullName)} | ${md(r.mainLanguage || '')} | ${num(r.lines ?? r.loc)} | ${num(r.commits)} | ${num(r.commitsPerWeek, 1)} | ${num(r.devs90)} | ${md(r.frequencyLabel || '')} | ${r.included ? num(r.scans) : ''} | ${r.included ? md(modelName(report, r.model)) : ''} | ${r.included && r.credits !== null ? num(r.credits, 1) : ''} | ${md(status(r))} |`);
  }
  if (report.problems?.length) {
    L.push('', '## Problems', '');
    for (const p of report.problems) L.push(`- ${md(p.connection)}${p.org ? ` / ${md(p.org)}` : ''}: ${md(p.error)}`);
  }
  if (report.contributors?.length) {
    const shown = report.contributors.slice(0, 200);
    L.push('', `## Contributors, last 90 days (${num(report.developers.total)} developers, ${num(report.developers.bots || 0)} bots)`, '');
    L.push('| Name | Email | Type | Repositories | Commits | Contributed to |', '|---|---|---|--:|--:|---|');
    for (const c of shown) L.push(`| ${md(c.name)} | ${md(c.email)} | ${c.bot ? 'Bot' : 'Developer'} | ${num(c.repos.length)} | ${num(c.commits)} | ${md(c.repos.slice(0, 5).join(', '))}${c.repos.length > 5 ? ` +${c.repos.length - 5} more` : ''} |`);
    if (report.contributors.length > shown.length) L.push('', `…and ${num(report.contributors.length - shown.length)} more: see cloc-fusion-contributors.csv.`);
  }
  if (report.notes?.length) {
    L.push('', '## Why numbers may differ', '');
    for (const x of report.notes) {
      L.push(`- **${md(x.title)}.** ${md(x.detail)}`);
      for (const i of (x.items || []).slice(0, 20)) L.push(`  - ${md(i)}`);
      if (x.items?.length > 20) L.push(`  - …and ${num(x.items.length - 20)} more (in the JSON report)`);
    }
  }
  return L.join('\n') + '\n';
}
