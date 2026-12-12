// What went wrong with a repository, in plain words, and what can be done about it. Pure, so the
// standalone page, its log file and the tests share it.

const PLATFORM = { github: 'GitHub', gitlab: 'GitLab', azure: 'Azure DevOps', bitbucket: 'Bitbucket', 'bitbucket-server': 'Bitbucket Data Center' };
const STEP = { history: 'reading the commit history', download: 'downloading the code archive', 'files one by one': 'reading the files one by one', files: 'reading the files', estimate: 'reading the language statistics', listing: 'listing repositories' };

/**
 * { cause, title, explain, step, status, path, transient, fixes } for an error from measuring `repo`.
 * `fixes` are the options that can help, best first: 'retry', 'files' (read file by file),
 * 'zip' (measure a zip you download), 'assume' (lines only, assumed change frequency), 'exclude'.
 */
export function diagnose(err, repo = {}) {
  const msg = String(err?.message || err || 'unknown error');
  const platform = PLATFORM[repo.provider] || 'The platform';
  const step = err?.step || null;
  const status = err?.status ?? (Number(/HTTP (\d{3})/.exec(msg)?.[1]) || null);
  let path = null;
  try {
    if (err?.url) path = new URL(err.url).pathname;
  } catch {}
  const canFiles = ['azure', 'bitbucket'].includes(repo.provider) && step !== 'history';
  const base = ['retry', ...(canFiles ? ['files'] : []), 'zip', ...(step === 'history' ? ['assume'] : []), 'exclude'];
  const out = (cause, title, explain, transient, fixes = base) => ({ cause, title, explain, step, stepText: STEP[step] || null, status, path, transient, fixes, message: msg });

  if (/failed to fetch|load failed|networkerror when attempting/i.test(msg) && /could not reach/i.test(msg))
    return out(
      'no-readable-answer',
      `${platform} gave the browser no answer it could read`,
      `The request left the browser but no usable answer came back. ${platform === 'Azure DevOps' ? 'Azure DevOps sends some of its error answers (too many requests at once, a repository this token cannot read, a branch that no longer exists) without the headers a browser needs, so the page only sees "Failed to fetch".' : 'The platform may have refused it without the headers a browser needs.'} It can also be a network, VPN, proxy or browser extension blocking the request. Most often it is throttling during a large scan: retrying a few at a time, after a pause, usually fixes it.`,
      true,
    );
  if (/network ?error|terminated|connection (reset|closed)|ERR_/i.test(msg))
    return out('connection-dropped', 'The connection dropped during the download', `The download started but the connection was cut before it finished. Large repositories, throttling, or a slow or filtered network (VPN, proxy, antivirus) cause this.${canFiles ? ' Reading the files one by one avoids the single large download.' : ''}`, true);
  if (/timed out/i.test(msg)) return out('timeout', 'The request took too long', `${platform} did not answer in time, often because the repository is large or the platform is busy.`, true);
  if (status === 429) return out('throttled', `${platform} asked the page to slow down`, 'Too many requests in a short time. Retrying a few at a time, after a pause, usually works.', true);
  if (status >= 500) return out('server-error', `${platform} had a server error`, 'A temporary problem on the platform. Retrying later usually works.', true);
  if (status === 401 || status === 403)
    return out('no-access', 'The token cannot read this repository', `The token signed in, but ${platform} refused it for this repository. ${repo.provider === 'azure' ? 'Give the token the Code (Read) scope for this organization, or check that the account can open the repository.' : 'Give the token read access to this repository.'}`, false, ['zip', ...(step === 'history' ? ['assume'] : []), 'exclude', 'retry']);
  if (status === 404 || /not found/i.test(msg)) return out('not-found', 'The repository or its default branch was not found', 'It may have been renamed, deleted, emptied, or its default branch removed since it was listed.', false, ['retry', 'zip', 'exclude']);
  if (/larger than \d+ MB/i.test(msg)) return out('too-large', 'The repository is larger than the page reads in one go', `${canFiles ? 'Reading the files one by one avoids the size limit; or raise' : 'Raise'} the archive limit in Advanced settings, or use the cloc-fusion app.`, false, [...(canFiles ? ['files'] : []), 'zip', 'exclude']);
  if (/stopped/i.test(msg)) return out('stopped', 'The scan was stopped', 'Stopped before this repository was finished.', true, ['retry', 'exclude']);
  return out('other', 'Something else went wrong', msg, false);
}

export const FIX_LABELS = {
  retry: 'Retry',
  files: 'Read file by file',
  zip: 'Measure a zip I download',
  assume: 'Count lines, assume the change frequency',
  exclude: 'Leave it out',
};
