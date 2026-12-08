import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

// Resolves the release configuration exactly as semantic-release does (its own config loader, from the repository
// root, plugins loaded) for a push to `branch`, in a fresh process because the config reads the branch on import.
const RESOLVE = `
import getConfig from 'semantic-release/lib/get-config.js';
const silent = { log() {}, error() {}, success() {}, warn() {} };
const { options } = await getConfig({ cwd: process.cwd(), env: process.env, logger: silent });
const names = options.plugins.map((p) => [].concat(p)[0]);
const notes = [].concat(options.plugins.find((p) => [].concat(p)[0] === '@semantic-release/release-notes-generator'))[1];
const groups = [{ title: 'Reverts' }, { title: 'Bug Fixes' }, { title: 'Features' }];
const sorted = notes?.writerOpts ? groups.sort(notes.writerOpts.commitGroupsSort).map((g) => g.title) : null;
process.stdout.write(JSON.stringify({ names, sorted, issuePrefixes: notes?.parserOpts?.issuePrefixes ?? null }));
`;

function resolveFor(branch) {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', RESOLVE], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REF: `refs/heads/${branch}` },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('a release candidate on next publishes to npm and creates no GitHub release', () => {
  const { names } = resolveFor('next');
  assert.ok(names.includes('@semantic-release/exec'), 'npm publishing runs through the exec plugin');
  assert.ok(!names.includes('@semantic-release/github'), `next must not load @semantic-release/github: ${names}`);
});

test('a beta on dev creates no GitHub release either', () => {
  assert.ok(!resolveFor('dev').names.includes('@semantic-release/github'));
});

test('a stable release on main keeps its GitHub release', () => {
  assert.ok(resolveFor('main').names.includes('@semantic-release/github'));
});

test('release notes list features first and take only numbered issue references', () => {
  const { sorted, issuePrefixes } = resolveFor('main');
  assert.deepEqual(sorted, ['Features', 'Bug Fixes', 'Reverts']);
  assert.ok(issuePrefixes, 'the notes generator sets its own issue prefixes');
  const prefix = new RegExp(issuePrefixes[0]);
  assert.ok(prefix.test('closes #346'));
  assert.ok(!prefix.test('#internal'));
  assert.ok(!prefix.test('&#64;'));
});
