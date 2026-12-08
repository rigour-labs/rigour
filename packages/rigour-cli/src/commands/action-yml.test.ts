import { spawnSync } from 'child_process';
import fs from 'fs';
import { describe, expect, it } from 'vitest';
import yaml from 'yaml';

/**
 * The composite action at the repository root (action.yml): what this branch adds to it. How its steps install and
 * run the CLI against a hostile checkout is run end to end, with npm and npx stand-ins, by scripts/action.test.mjs.
 */
const action = yaml.parse(fs.readFileSync(new URL('../../../../action.yml', import.meta.url), 'utf8'));
const steps: any[] = action.runs.steps;
const named = (name: string) => steps.find(s => s.name === name);
const INSTALL = 'Install Rigour outside the checkout';
const PRE_COMMAND_ENV = ['BASH_ENV', 'ENV', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'NODE_OPTIONS'];

describe('the composite action', () => {
    it('refuses to enforce without an exact version, saying so, before npm runs', () => {
        const install = named(INSTALL);
        expect(install.if).toBe("${{ inputs.enforce == 'true' }}");
        const lines: string[] = install.run.split('\n');
        const check = lines.slice(lines.findIndex(l => l.startsWith('if ! [[ "$VERSION"')), lines.findIndex(l => l === 'fi') + 1).join('\n');
        expect(check).toMatch(/^if ! \[\[/);
        expect(install.run.indexOf(check)).toBeLessThan(install.run.indexOf('npm install'));
        const run = (version: string) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', check], { env: { PATH: process.env.PATH, VERSION: version }, encoding: 'utf8' });
        for (const bad of ['latest', 'next', '', '7', '7.1', '^7.1.0', '7.1.0 || 8', 'file:../evil', 'npm:evil@1', 'https://example.invalid/x.tgz']) {
            const out = run(bad);
            expect(out.status, bad).toBe(1);
            expect(out.stdout).toContain('::error::enforce: true needs version set to an exact @rigour-labs/cli release');
        }
        for (const good of ['7.1.0', '7.2.1', '7.1.0-rc.1']) expect(run(good).status, good).toBe(0);
    });

    it('enforcing, runs the CLI with the node it was installed with, linked by its real path, never the PATH\'s', () => {
        expect(named(INSTALL).run).toContain('ln -s "$(node -p process.execPath)" "$RIGOUR_PREFIX/node"');
        for (const name of ['Review the change', 'Post the review']) {
            const run: string = named(name).run;
            expect(run.split('\n').find(line => line.startsWith('if [ "$ENFORCE" = "true" ]; then run=')), name).toBe('if [ "$ENFORCE" = "true" ]; then run=("$RIGOUR_NODE" "$RIGOUR_BIN")');
            expect(named(name).env.RIGOUR_NODE).toBe('${{ runner.temp }}/rigour/node');
        }
        expect(named('Enforce the verdict').run).toContain('status=$("$RIGOUR_NODE" -e');
    });

    it('drops what $GITHUB_ENV could set to change bash, the loader, node or git in every step that runs Rigour or npm', () => {
        for (const name of [INSTALL, 'Review the change', 'Post the review', 'Enforce the verdict']) {
            const step = named(name);
            for (const v of PRE_COMMAND_ENV) expect(step.env[v], `${name}: ${v}`).toBe('');
            expect(String(step.run).split('\n')[0], name).toMatch(/^for v in \$\(compgen -e\); do case "\$v" in NODE_\*\|npm_config_\*/);
            expect(String(step.run).split('\n')[1], name).toMatch(/^export GIT_CONFIG_GLOBAL=\/dev\/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="\$RUNNER_TEMP\/rigour-no-config" .*core\.fsmonitor .*core\.hooksPath GIT_CONFIG_VALUE_1=\/dev\/null$/);
        }
    });

    it('says in the enforce input that the version is required and how the CLI is installed', () => {
        expect(action.inputs.enforce.description).toContain('the exact `version` (required)');
        expect(action.inputs.enforce.description).toContain('never from the checkout, its node_modules or its .npmrc');
        expect(action.inputs['post-as'].default).toBe('comments');
    });
});
