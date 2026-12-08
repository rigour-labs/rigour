import { spawnSync } from 'child_process';
import fs from 'fs';
import { describe, expect, it } from 'vitest';
import yaml from 'yaml';

/** The composite action at the repository root (action.yml), as a workflow that uses it would run it. */
const action = yaml.parse(fs.readFileSync(new URL('../../../../action.yml', import.meta.url), 'utf8'));
const steps: any[] = action.runs.steps;
const named = (name: string) => steps.find(s => s.name === name);
const RIGOUR_DIR = '${{ runner.temp }}/rigour';
const PINNED = `"${RIGOUR_DIR}/node" "${RIGOUR_DIR}/node_modules/@rigour-labs/cli/dist/bin.js"`;

describe('the composite action', () => {
    it('refuses to enforce without an exact version, saying so', () => {
        const check = named('Check the pinned version');
        expect(check.if).toBe("${{ inputs.enforce == 'true' }}");
        const run = (version: string) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', check.run], { env: { PATH: process.env.PATH, VERSION: version }, encoding: 'utf8' });
        for (const bad of ['latest', '', '7', '7.1', '^7.1.0', '7.1.0 || 8', 'next']) {
            const out = run(bad);
            expect(out.status, bad).toBe(1);
            expect(out.stdout).toContain('::error::enforce: true needs version set to an exact @rigour-labs/cli release');
        }
        for (const good of ['7.1.0', '7.1.0-rc.1']) expect(run(good).status, good).toBe(0);
    });

    it('enforcing, installs outside the checkout from the public registry with every .npmrc ignored, and verifies signatures', () => {
        const install = named('Install Rigour');
        expect(install.if).toBe("${{ inputs.enforce == 'true' }}");
        expect(install['working-directory']).toBe('${{ runner.temp }}');
        expect(steps.indexOf(install)).toBeGreaterThan(steps.indexOf(named('Check the pinned version')));
        expect(install.run).toContain(`npm install --prefix "${RIGOUR_DIR}" --userconfig /dev/null --registry=https://registry.npmjs.org --no-fund --no-audit "@rigour-labs/cli@\${VERSION}"`);
        expect(install.run).toContain(`npm audit signatures --prefix "${RIGOUR_DIR}" --userconfig /dev/null --registry=https://registry.npmjs.org`);
        expect(install.run).toContain(`cp "$(command -v node)" "${RIGOUR_DIR}/node"`);
    });

    it('enforcing, runs only the pinned install and its node, never npx or the repository\'s own', () => {
        for (const name of ['Review the change', 'Post the review']) {
            const run: string = named(name).run;
            const enforcing = run.split('\n').find(line => line.startsWith('if [ "$ENFORCE" = "true" ]; then run='));
            expect(enforcing, name).toBe(`if [ "$ENFORCE" = "true" ]; then run=(${PINNED})`);
        }
        expect(named('Enforce the verdict').run).toContain(`status=$("${RIGOUR_DIR}/node" -e`);
    });

    it('drops what $GITHUB_ENV could set to change bash, the loader or node in every step that runs Rigour or npm', () => {
        for (const name of ['Install Rigour', 'Review the change', 'Post the review', 'Enforce the verdict']) {
            const step = named(name);
            for (const v of ['BASH_ENV', 'ENV', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'NODE_OPTIONS']) expect(step.env[v], `${name}: ${v}`).toBe('');
            expect(String(step.run).split('\n')[0], name).toMatch(/^for v in \$\(compgen -e\); do case "\$v" in NODE_\*\|npm_config_\*/);
            expect(String(step.run).split('\n')[1], name).toMatch(/^export GIT_CONFIG_GLOBAL=\/dev\/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="\$RUNNER_TEMP\/rigour-no-config" .*core\.fsmonitor .*core\.hooksPath GIT_CONFIG_VALUE_1=\/dev\/null$/);
        }
    });

    it('says in the enforce input that the version is required and how the CLI is installed', () => {
        expect(action.inputs.enforce.description).toContain('the exact `version` (required)');
        expect(action.inputs.enforce.description).toContain('every .npmrc ignored');
    });
});
