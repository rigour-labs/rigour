import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { discoverPublishedWorkspacePackages } from './npm-release-readiness.mjs';

const root = process.cwd();
const dirs = ['rigour-core', 'rigour-cli', 'rigour-mcp'];

test('no published package ships its compiled tests', () => {
  const published = new Set(discoverPublishedWorkspacePackages(root));
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'));
    assert.ok(published.has(pkg.name), `${pkg.name} is published`);
    for (const pattern of ['!dist/**/*.test.js', '!dist/**/*.test.d.ts', '!dist/**/*.test.js.map']) {
      assert.ok(pkg.files.includes(pattern), `${pkg.name} excludes ${pattern}`);
    }
    // With a build present, what npm would publish is checked directly.
    if (!existsSync(join(root, 'packages', dir, 'dist'))) continue;
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const [packed] = JSON.parse(execFileSync(npm, ['pack', '--dry-run', '--json'], { cwd: join(root, 'packages', dir), encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'] }));
    const tests = packed.files.map(f => f.path).filter(path => /\.test\./.test(path));
    assert.deepEqual(tests, [], `${pkg.name} would publish ${tests.length} test file(s)`);
  }
});

test('core ships the Python parser its AST check runs', () => {
  const dir = join(root, 'packages', 'rigour-core');
  // Without the build there is nothing to check.
  if (!existsSync(join(dir, 'dist'))) return;
  assert.ok(existsSync(join(dir, 'dist', 'gates', 'ast-handlers', 'python_parser.py')), 'dist/gates/ast-handlers/python_parser.py is built');
});

test('every published package ships a README and points npm at its own folder', () => {
  const packagesDir = join(root, 'packages');
  const published = new Set(discoverPublishedWorkspacePackages(root));
  const dirs = readdirSync(packagesDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  let checked = 0;
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(join(packagesDir, dir, 'package.json'), 'utf8'));
    if (!published.has(pkg.name)) continue;
    checked++;
    assert.ok(pkg.files.includes('README.md'), `${pkg.name} lists README.md in files`);
    const readme = join(packagesDir, dir, 'README.md');
    assert.ok(existsSync(readme) && readFileSync(readme, 'utf8').trim().length > 0, `${pkg.name} has a README.md`);
    assert.equal(pkg.repository?.url, 'https://github.com/rigour-labs/rigour', `${pkg.name} repository.url`);
    assert.equal(pkg.repository?.directory, `packages/${dir}`, `${pkg.name} repository.directory`);
    assert.equal(pkg.bugs?.url, 'https://github.com/rigour-labs/rigour/issues', `${pkg.name} bugs.url`);
    assert.ok(pkg.description && pkg.license === 'MIT' && pkg.homepage, `${pkg.name} has a description, MIT license and homepage`);
  }
  assert.equal(checked, published.size);
});
