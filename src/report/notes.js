// "Why numbers may differ": plain explanations, computed from the report itself, for every place
// where two figures in the report (or a figure and a download) can look inconsistent. Pure, so the
// CLI, the web app and the standalone page show the same notes, and the JSON report carries them.

const n = (v) => Number(v || 0).toLocaleString('en-US');
const plural = (count, one, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
const PROVIDER = { github: 'GitHub', gitlab: 'GitLab', azure: 'Azure DevOps', bitbucket: 'Bitbucket', 'bitbucket-dc': 'Bitbucket Data Center', git: 'Git' };

// Accounts of AI coding assistants and automation that commit under their own name or address.
const AI_NAME = /\b(claude|copilot|codex|devin|cursor|chatgpt|openai|gemini|aider|sweep|codegen|autofix)\b/i;
const AI_EMAIL = /@(anthropic\.com|openai\.com|cursor\.(sh|com)|devin\.ai)$/i;
export const looksAutomated = (c) => AI_NAME.test(String(c.name || '')) || AI_EMAIL.test(String(c.email || ''));

/**
 * Notes for a built report: [{ id, level: 'info' | 'warn', title, detail, items? }]. Only notes that
 * apply are returned, each with the numbers it is about.
 */
export function reportNotes(report) {
  const notes = [];
  const add = (id, level, title, detail, items) => notes.push({ id, level, title, detail, ...(items?.length ? { items } : {}) });
  const repos = report.repos || [];
  const measured = repos.filter((r) => r.analyzedAt && !r.error);
  const local = (r) => r.engine === 'local' || r.provider === 'local';
  const git = measured.filter((r) => !local(r));
  const people = (report.contributors || []).filter((c) => !c.bot);
  const bots = (report.contributors || []).filter((c) => c.bot);
  const dev = report.developers;
  const k = report.counts || {};
  const windowDays = Number(report.settings?.windowDays) || 365;

  if (report.partial) add('partial', 'warn', 'The scan was stopped before the end', `Only the ${plural(k.measured, 'repository', 'repositories')} measured before it stopped are in these figures.`);

  // Lines of code that are estimated, not counted.
  const est = measured.filter((r) => r.locEstimated);
  if (est.length) {
    const by = [...new Set(est.map((r) => PROVIDER[r.provider] || r.provider || 'Git'))].join(', ');
    const reasons = [...new Set(est.map((r) => r.estimateReason).filter(Boolean))];
    const why = reasons.length
      ? `They could not be read file by file (${reasons.join('; ')}), so their lines were estimated from ${by}'s language statistics (bytes of code per language).`
      : `${by} would not let this page download ${est.length === 1 ? 'that repository' : 'those repositories'}, so ${est.length === 1 ? 'its' : 'their'} lines were estimated from ${by}'s language statistics (bytes of code per language).`;
    add(
      'loc-estimated',
      'warn',
      `Lines of code for ${plural(est.length, 'repository', 'repositories')} are estimated, not counted`,
      `${why} This is not an error, but the figure is approximate.${measured.length > est.length ? ` The other ${plural(measured.length - est.length, 'repository was', 'repositories were')} counted file by file.` : ''} Scan again later (the limit resets within the hour), or run the cloc-fusion app or command line, for exact counts.`,
      est.map((r) => r.fullName),
    );
  }

  // The commits tile and the contributors file use different windows.
  if (dev && people.length + bots.length && git.length) {
    const recent = [...people, ...bots].reduce((s, c) => s + (c.commits || 0), 0);
    if (windowDays !== dev.windowDays || recent !== report.totals?.commits)
      add(
        'commit-windows',
        'info',
        'Commits: the total and the contributors file count different periods',
        `"Commits" (${n(report.totals?.commits)}) counts the last ${n(windowDays)} days, which sets each repository's change frequency. The contributors file counts commits in the last ${n(dev.windowDays)} days only (${n(recent)}), because it shows who is active now. Both count commits on each repository's default branch.`,
      );
  }

  // Developers are counted by email address: one person with several addresses counts more than once.
  const byName = new Map();
  for (const c of people) {
    const key = String(c.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!key) continue;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(c);
  }
  const twins = [...byName.values()].filter((l) => l.length > 1);
  if (twins.length) {
    const extra = twins.reduce((s, l) => s + l.length - 1, 0);
    add(
      'same-name',
      'info',
      `${plural(twins.length, 'name appears', 'names appear')} with more than one email address`,
      `Developers are counted once per email address, so the ${n(dev?.total)} developers may be ${n((dev?.total || 0) - extra)} people. Each address is its own row in the contributors file. If these are the same people, the true count is lower.`,
      twins.map((l) => `${l[0].name}: ${l.map((c) => c.email || '(no email)').join(', ')}`),
    );
  }

  // AI assistants and automation that commit under their own identity are counted as developers.
  const auto = people.filter(looksAutomated);
  if (auto.length)
    add(
      'automation',
      'info',
      `${plural(auto.length, 'account looks', 'accounts look')} like an AI assistant or automation, and ${auto.length === 1 ? 'is' : 'are'} counted as ${auto.length === 1 ? 'a developer' : 'developers'}`,
      `To leave ${auto.length === 1 ? 'it' : 'them'} out of the developer count, add the email address to "bots" in the settings (for example "bots": ["${auto[0].email || auto[0].name}"]).`,
      auto.map((c) => `${c.name || '(no name)'} <${c.email || 'no email'}>: ${n(c.commits)} commits`),
    );

  if (bots.length)
    add('bots', 'info', `${plural(bots.length, 'bot', 'bots')} not counted as developers`, `They committed in the last ${n(dev?.windowDays || 90)} days, so they are in the contributors file, marked "Bot", but they are not in the developer count.`, bots.map((c) => c.name || c.email));

  // Per-repository and per-organization developer counts add up to more than the total.
  const sumRepo = git.reduce((s, r) => s + (r.devs90 || 0), 0);
  if (dev && sumRepo > dev.total)
    add('dev-overlap', 'info', 'Developer counts per repository add up to more than the total', `A developer who committed to several repositories is counted in each of them (${n(sumRepo)} in all), but only once in the total (${n(dev.total)}).`);

  // Contributors come only from repositories whose history was read.
  if (dev && git.length && dev.repos < git.length)
    add('dev-coverage', 'info', `Developers come from ${n(dev.repos)} of ${plural(git.length, 'repository', 'repositories')}`, `The commit authors of the other ${plural(git.length - dev.repos, 'repository', 'repositories')} could not be read, so their developers are not in the count.`, git.filter((r) => !Array.isArray(r.contributors90)).map((r) => r.fullName).slice(0, 50));
  if (dev && dev.coveredDays < dev.windowDays)
    add('dev-window', 'info', `Developers cover ${n(dev.coveredDays)} days, not ${n(dev.windowDays)}`, `The commit window is ${n(windowDays)} days, so commits older than that were not read.`);

  const assumed = git.filter((r) => r.assumedFrequency);
  if (assumed.length)
    add('assumed', 'warn', `${plural(assumed.length, 'repository has', 'repositories have')} an assumed change frequency`, 'Their commit history could not be read, so their lines of code were counted but their Fusion cadence is assumed (as chosen when fixing them), not measured. Retry them later to measure it.', assumed.map((r) => `${r.fullName}: ${r.frequencyLabel}`));

  const folders = measured.filter(local);
  if (folders.length && git.length)
    add('folders', 'info', `${plural(folders.length, 'project')} from folders or archives have no history`, 'They add lines of code and scans (at the assumed change frequency) but no commits or developers.');

  if (k.failed) add('failed', 'warn', `${plural(k.failed, 'repository', 'repositories')} could not be measured`, 'They are not in any total. The report lists each with the reason.', repos.filter((r) => r.error).map((r) => `${r.fullName}: ${r.error}`).slice(0, 50));
  if (k.skipped) add('skipped', 'info', `${plural(k.skipped, 'repository', 'repositories')} skipped`, 'Skipped by your rules (archived, forks, too large or excluded), so they are not in any total.');
  if (k.empty) add('empty', 'info', `${plural(k.empty, 'repository', 'repositories')} are empty`, 'They have no code, so they need no scans.');
  if (report.problems?.length) add('problems', 'warn', `${plural(report.problems.length, 'problem')} while listing repositories`, 'Repositories in these places may be missing from the totals.', report.problems.map((p) => `${p.connection}${p.org ? ` / ${p.org}` : ''}: ${p.error}`).slice(0, 50));
  return notes;
}
