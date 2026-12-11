// How many repositories to read at once from one connection, adjusted as the scan runs: start at a
// level that is safe for the platform (and its plan, where the address tells it), add one after a
// run of successes, halve at the first sign of throttling or a dropped connection. A paid or
// self-hosted platform that never pushes back climbs to the ceiling; a free plan settles low.

/** A failure that may pass on another try: no answer, a dropped connection, a timeout, throttling, a server error. */
export const isTransient = (err) => /could not reach|network ?error|failed to fetch|load failed|timed out|terminated|socket hang up|ECONNRESET|HTTP (429|5\d\d)/i.test(String(err?.message || err));

const host = (url) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Starting level, ceiling and the reason, for a connection. `setting` is the configured
 * "repositories at once": 'auto' (or empty) picks by platform; a number is used as the ceiling.
 */
export function parallelPlan(conn, setting = 'auto', { browser = true } = {}) {
  const h = host(conn.apiUrl || '');
  const cap = browser ? 12 : 32;
  let p;
  if (conn.provider === 'github') p = !h || h === 'api.github.com' ? { start: 6, max: 12, why: 'GitHub.com allows 5,000 requests an hour per token' } : { start: 8, max: cap, why: 'GitHub Enterprise Server: your own server' };
  else if (conn.provider === 'gitlab') p = !h || h === 'gitlab.com' ? { start: 2, max: 8, why: 'GitLab.com free plans allow 100 requests a minute; paid plans climb higher on their own' } : { start: 6, max: cap, why: 'GitLab self-managed: your own server' };
  else if (conn.provider === 'azure') p = !h || h === 'dev.azure.com' || h.endsWith('.visualstudio.com') ? { start: 4, max: 10, why: 'Azure DevOps slows down busy users; it climbs while it does not' } : { start: 6, max: cap, why: 'Azure DevOps Server: your own server' };
  else if (conn.provider === 'bitbucket') p = { start: 3, max: 6, why: 'Bitbucket Cloud allows about 1,000 requests an hour' };
  else p = { start: 6, max: cap, why: 'your own server' };
  const n = Number(setting);
  if (setting !== 'auto' && Number.isFinite(n) && n >= 1) {
    const fixed = Math.min(cap, Math.round(n));
    return { start: fixed, max: fixed, why: `set to ${fixed} (it still slows down if the platform pushes back)`, fixed: true };
  }
  return { ...p, max: Math.min(p.max, cap) };
}

export class AdaptiveGate {
  constructor({ start = 4, min = 1, max = 12, name = '', onChange = () => {} } = {}) {
    Object.assign(this, { limit: Math.max(min, Math.min(start, max)), min, max, name, onChange });
    this.active = 0;
    this.queue = [];
    this.streak = 0;
    this.lastCut = 0;
    this.peak = this.limit;
    this.cuts = 0;
  }

  async acquire() {
    while (this.active >= this.limit) await new Promise((r) => this.queue.push(r));
    this.active++;
  }

  release() {
    this.active--;
    this.wake();
  }

  /** Let waiting tasks re-check the limit (each waits again if there is still no room). */
  wake() {
    const n = Math.max(0, this.limit - this.active);
    for (const r of this.queue.splice(0, n)) r();
  }

  /** A success: after twice `limit` in a row, one more at once. */
  ok() {
    if (++this.streak >= this.limit * 2 && this.limit < this.max) {
      this.limit++;
      this.peak = Math.max(this.peak, this.limit);
      this.streak = 0;
      this.onChange(this.limit, 'up');
      this.wake();
    }
  }

  /** Throttled or dropped: half as many at once (at most once every 5 s, so one burst counts once). */
  slow() {
    this.streak = 0;
    if (Date.now() - this.lastCut < 5000 || this.limit <= this.min) return;
    this.lastCut = Date.now();
    this.limit = Math.max(this.min, Math.floor(this.limit / 2));
    this.cuts++;
    this.onChange(this.limit, 'down');
  }

  /** Run `fn` within the limit; its outcome adjusts the limit. */
  async run(fn) {
    await this.acquire();
    try {
      const out = await fn();
      this.ok();
      return out;
    } catch (err) {
      if (isTransient(err)) this.slow();
      throw err;
    } finally {
      this.release();
    }
  }
}
