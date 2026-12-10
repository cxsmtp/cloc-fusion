// Connection names that earlier versions shipped as defaults, renamed when saved settings load
// (the standalone page's browser storage, the web app's and the CLI's configuration file).
// The old name is kept as formerName so a token saved under it is still found.
const RENAMED = { 'cxsmtp-git': 'github.com' };

/** Renames legacy default connections in place, unless the new name is already taken. */
// Fusion models added to the defaults after a release: offered once to saved settings that predate
// them. Recorded in fusion.offered, so a model someone deletes is not added again.
export const NEW_DEFAULT_MODELS = [
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', creditsPer10k: 18 },
  { id: 'mythos', name: 'Mythos', creditsPer10k: 10 },
];

/** Adds the newer default models to saved settings once; returns the same settings. */
export function offerNewModels(cfg) {
  const f = cfg?.fusion;
  if (!f || !Array.isArray(f.models)) return cfg;
  const offered = new Set(Array.isArray(f.offered) ? f.offered : []);
  for (const m of NEW_DEFAULT_MODELS) {
    if (offered.has(m.id)) continue;
    offered.add(m.id);
    if (!f.models.some((x) => x.id === m.id || String(x.name || '').toLowerCase() === m.name.toLowerCase())) f.models.push({ ...m });
  }
  f.offered = [...offered];
  return cfg;
}

export function renameLegacyConnections(connections) {
  if (!Array.isArray(connections)) return connections;
  const taken = new Set(connections.map((c) => c?.name));
  for (const c of connections) {
    const to = c && Object.hasOwn(RENAMED, c.name) ? RENAMED[c.name] : null;
    if (!to || taken.has(to)) continue;
    taken.delete(c.name);
    taken.add(to);
    c.formerName = c.name;
    c.name = to;
  }
  return connections;
}
