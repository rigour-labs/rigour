import assert from 'node:assert/strict';
import test from 'node:test';

import { publishOrder } from './publish-order.mjs';
import { distTagFor } from './publish-packages.mjs';

test('a stable release waits under pending; a prerelease goes to its channel', () => {
  assert.equal(distTagFor('6.9.0', ''), 'pending');
  assert.equal(distTagFor('6.9.0', 'undefined'), 'pending'); // what an empty semantic-release channel renders as
  assert.equal(distTagFor('6.9.0-rc.1', 'next'), 'next');
  assert.equal(distTagFor('6.9.0-beta.3', 'beta'), 'beta');
  assert.equal(distTagFor('6.9.0-rc.2', ''), 'rc'); // no channel named: the prerelease's own name
  assert.equal(distTagFor('6.9.0-rc.2', 'null'), 'rc');
});

test('packages are published after the @rigour-labs packages they depend on, and private ones never', () => {
  const pkg = (name, deps = {}, extra = {}) => ({ dir: name, manifest: { name, version: '1.0.0', dependencies: deps, ...extra } });
  const order = publishOrder([
    pkg('@rigour-labs/cli', { '@rigour-labs/core': 'workspace:*', chalk: '^5' }),
    pkg('@rigour-labs/mcp', { '@rigour-labs/core': 'workspace:*' }),
    pkg('@rigour-labs/core', {}, { optionalDependencies: { '@rigour-labs/brain-linux-x64': 'workspace:*' } }),
    pkg('@rigour-labs/brain-linux-x64'),
    pkg('@rigour-labs/studio', {}, { private: true }),
    pkg('rigour-scan'),
  ]).map(p => p.manifest.name);
  assert.deepEqual(order, ['@rigour-labs/brain-linux-x64', '@rigour-labs/core', '@rigour-labs/cli', '@rigour-labs/mcp']);
});

test('the published tarball carries the README npm shows', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('./publish-packages.mjs', import.meta.url), 'utf8');
  // npm reads the README from a tarball it publishes; `pnpm publish` sent none to the registry.
  assert.match(source, /'pnpm', \['pack'/);
  assert.match(source, /'npm', \['publish', join\(packed, tarball\)/);
});
