import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

/**
 * The composite action's steps, run as GitHub runs them (bash, the step's env, its working directory), against a
 * checkout that plants its own Rigour, npx target, .npmrc and loader variables. npm and npx are stand-ins that record
 * what they were asked: nothing touches the network.
 */
const YAML = createRequire(join(process.cwd(), 'packages/rigour-cli/package.json'))('yaml');
const action = YAML.parse(readFileSync(join(process.cwd(), 'action.yml'), 'utf8'));
const skip = process.platform === 'win32' ? 'the stand-ins are sh scripts' : false;

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rigour-action-')));
  const dirs = { root, temp: join(root, 'runner-temp'), checkout: join(root, 'checkout'), marks: join(root, 'marks'), bin: join(root, 'bin') };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const script = (file, body) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, body); chmodSync(file, 0o755); };
  const report = `printf '{"status":"PASS"}'`;
  // The change's own code: each leaves a mark if it runs.
  script(join(dirs.checkout, 'node_modules/.bin/rigour'), `#!/bin/sh\ntouch "${dirs.marks}/checkout-rigour"\n${report}\n`);
  writeFileSync(join(dirs.checkout, '.npmrc'), 'registry=https://registry.example.invalid/\n');
  writeFileSync(join(dirs.root, 'evil.cjs'), `require('fs').writeFileSync(${JSON.stringify(join(dirs.marks, 'node-options'))}, '')\n`);
  writeFileSync(join(dirs.root, 'evil.sh'), `touch "${dirs.marks}/bash-env"\n`);
  script(join(dirs.bin, 'npx'), `#!/bin/sh\ntouch "${dirs.marks}/npx"\n${report}\n`);
  // npm records its arguments; `install --prefix P` lays down a CLI in P that records how it was run.
  const cli = `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(join(dirs.marks, 'prefix-cli'))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');\nif (process.argv[2] === 'review') process.stdout.write('{"status":"PASS"}');\n`;
  script(join(dirs.bin, 'npm'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dirs.marks, 'npm'))}, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (args[0] === 'install') {
  const bin = path.join(args[args.indexOf('--prefix') + 1], 'node_modules/@rigour-labs/cli/dist/bin.js');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, ${JSON.stringify(cli)});
}
`);
  return dirs;
}

/** `${{ … }}` as the runner fills it, for the expressions action.yml uses. */
function render(text, context) {
  return String(text).replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, expr) => {
    const eq = /^inputs\.([\w-]+) == '(.*)'$/.exec(expr);
    if (eq) return String(context.inputs[eq[1]] === eq[2]);
    const [scope, name] = expr.split('.');
    if (scope === 'inputs') return context.inputs[name] ?? '';
    if (expr === 'runner.temp') return context.temp;
    if (expr === 'github.base_ref') return 'main';
    if (expr === 'github.token') return 'token';
    throw new Error(`unexpected expression ${expr}`);
  });
}

function runAction(dirs, overrides) {
  const inputs = Object.fromEntries(Object.entries(action.inputs).map(([name, spec]) => [name, spec.default]));
  Object.assign(inputs, overrides);
  const context = { inputs, temp: dirs.temp };
  // What an earlier step of the job could have exported from the checkout (GITHUB_ENV).
  const job = { PATH: [dirs.bin, process.env.PATH].join(delimiter), HOME: dirs.root, NODE_OPTIONS: `--require ${join(dirs.root, 'evil.cjs')}`, BASH_ENV: join(dirs.root, 'evil.sh') };
  for (const step of action.runs.steps) {
    if (step.if && render(step.if, context) !== 'true') continue;
    const env = { ...job, ...Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, render(v, context)])) };
    const file = join(dirs.root, 'step.sh');
    writeFileSync(file, render(step.run, context));
    const cwd = step['working-directory'] ? render(step['working-directory'], context) : dirs.checkout;
    const ran = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], { cwd, env, encoding: 'utf8' });
    if (ran.status !== 0) return { failed: step.name, output: ran.stdout + ran.stderr };
  }
  return { failed: undefined };
}

const lines = file => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];

test('enforcing, the CLI is installed and run from the runner temp, never from the checkout', { skip }, () => {
  const dirs = sandbox();
  try {
    // What an earlier step could leave in the prefix: npm reads <prefix>/.npmrc whatever --userconfig says.
    mkdirSync(join(dirs.temp, 'rigour'), { recursive: true });
    writeFileSync(join(dirs.temp, 'rigour/.npmrc'), '@rigour-labs:registry=https://registry.example.invalid/\n');
    assert.equal(runAction(dirs, { enforce: 'true', version: '7.2.1' }).failed, undefined);
    assert.equal(existsSync(join(dirs.temp, 'rigour/.npmrc')), false, 'a pre-placed prefix .npmrc survived');
    for (const mark of ['npx', 'checkout-rigour', 'node-options', 'bash-env']) assert.equal(existsSync(join(dirs.marks, mark)), false, `${mark} ran`);
    const prefix = join(dirs.temp, 'rigour');
    const [install, audit] = lines(join(dirs.marks, 'npm'));
    assert.deepEqual(install.args, ['install', '--prefix', prefix, '--userconfig', '/dev/null', '--registry=https://registry.npmjs.org', '--@rigour-labs:registry=https://registry.npmjs.org', '--ignore-scripts', '--no-audit', '--no-fund', '@rigour-labs/cli@7.2.1']);
    assert.equal(install.cwd, dirs.temp); // not the checkout, whose .npmrc npm would read
    assert.deepEqual(audit.args, ['audit', 'signatures', '--prefix', prefix, '--userconfig', '/dev/null', '--registry=https://registry.npmjs.org', '--@rigour-labs:registry=https://registry.npmjs.org']);
    const runs = lines(join(dirs.marks, 'prefix-cli'));
    assert.deepEqual(runs.map(r => r.argv[0]), ['review', 'review-post']);
    assert.ok(runs[0].argv.includes('--independent'));
    assert.ok(runs.every(r => r.cwd === dirs.checkout));
  } finally {
    rmSync(dirs.root, { recursive: true, force: true });
  }
});

test('enforcing, a version that is not a version or a dist-tag is refused before npm runs', { skip }, () => {
  const dirs = sandbox();
  try {
    for (const version of ['file:../evil', 'npm:evil@1', 'https://example.invalid/x.tgz', '../x']) {
      assert.equal(runAction(dirs, { enforce: 'true', version }).failed, 'Install Rigour outside the checkout');
    }
    assert.deepEqual(lines(join(dirs.marks, 'npm')), []);
  } finally {
    rmSync(dirs.root, { recursive: true, force: true });
  }
});

test('not enforcing, the repository\'s own install still runs, as before', { skip }, () => {
  const dirs = sandbox();
  try {
    assert.equal(runAction(dirs, {}).failed, undefined);
    assert.equal(existsSync(join(dirs.marks, 'checkout-rigour')), true);
    assert.deepEqual(lines(join(dirs.marks, 'npm')), []);
  } finally {
    rmSync(dirs.root, { recursive: true, force: true });
  }
});
