/**
 * The order @rigour-labs/* packages are published in: a package after the packages of this repository it depends on.
 */

/**
 * The publishable @rigour-labs/* packages (not private), each after the @rigour-labs/* packages it depends on.
 * `packages` is a list of { dir, manifest }.
 */
export function publishOrder(packages) {
  const ours = packages.filter(p => p.manifest.name?.startsWith('@rigour-labs/') && !p.manifest.private);
  const byName = new Map(ours.map(p => [p.manifest.name, p]));
  const ordered = [];
  const placed = new Set();
  const visit = (pkg, path = []) => {
    const name = pkg.manifest.name;
    if (placed.has(name)) return;
    if (path.includes(name)) throw new Error(`Dependency cycle: ${[...path, name].join(' -> ')}`);
    const deps = { ...pkg.manifest.dependencies, ...pkg.manifest.optionalDependencies, ...pkg.manifest.peerDependencies };
    for (const dep of Object.keys(deps).sort()) if (byName.has(dep)) visit(byName.get(dep), [...path, name]);
    placed.add(name);
    ordered.push(pkg);
  };
  for (const pkg of [...ours].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))) visit(pkg);
  return ordered;
}
