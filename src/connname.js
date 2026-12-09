// A connection is named after what it connects to: github.com, gitlab.com, dev.azure.com,
// bitbucket.org, or a self-hosted server's host; -2, -3 … keep names unique.

/** The site a connection points at: its API address, else the platform's, else its first clone URL. */
export function siteName(conn, defaultApiUrl) {
  const first = Array.isArray(conn?.repos) ? conn.repos[0] : null;
  const url = conn?.apiUrl || defaultApiUrl || (typeof first === 'string' ? first : first?.url) || '';
  try {
    const host = new URL(url).host.replace(/^api\./, '');
    if (host) return host;
  } catch {}
  return conn?.provider || 'git';
}

/** A unique name for a connection, after its site. */
export function connectionName(conn, defaultApiUrl, taken = []) {
  const base = siteName(conn, defaultApiUrl);
  const used = new Set(taken);
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}-${i}`;
  return name;
}

/** Was this name given automatically, so it may follow the connection's platform and address? */
export function isAutoName(name, conn, defaultApiUrl) {
  if (!name || /^connection-\d+$/.test(name)) return true;
  const site = siteName(conn, defaultApiUrl);
  return name === site || (name.startsWith(`${site}-`) && /^\d+$/.test(name.slice(site.length + 1)));
}
