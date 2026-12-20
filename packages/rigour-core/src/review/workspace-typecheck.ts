import fs from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import micromatch from 'micromatch';
import yaml from 'yaml';
import { affectedDependents } from '../context/dependency-graph.js';
import { installedBin } from '../utils/installed-bin.js';
import { packageManagerOf } from '../utils/package-manager.js';
import { compilerDiagnostics, withTypecheckBaseline } from './typecheck-baseline.js';
import type { ToolResult } from './toolchain.js';

interface Workspace {
    globs: string[];
    manager: 'npm' | 'pnpm' | 'yarn';
}
interface Check {
    bin: string;
    args: string[];
    script?: string;
}

function workspaceAt(cwd: string): Workspace | undefined {
    const rootManifest = path.join(cwd, 'package.json');
    const manifest = fs.existsSync(rootManifest) ? JSON.parse(fs.readFileSync(rootManifest, 'utf8')) : {};
    const pnpm = path.join(cwd, 'pnpm-workspace.yaml');
    const manager = fs.existsSync(pnpm) ? 'pnpm' : packageManagerOf(cwd) === 'yarn' ? 'yarn' : 'npm';
    const patterns = manager === 'pnpm' ? yaml.parse(fs.readFileSync(pnpm, 'utf8'))?.packages ?? ['**'] : manifest.workspaces?.packages ?? manifest.workspaces;
    if (!Array.isArray(patterns) || !patterns.length) return undefined;
    const globs = patterns.filter((pattern): pattern is string => typeof pattern === 'string').map(pattern => pattern.replace(/^(?<neg>!?)\.\//, '$<neg>').replace(/\/$/, ''));
    return { manager, globs };
}

/** Workspace relationships declared by npm-compatible package managers. */
function dependentWorkspaces(cwd: string, directories: string[], direct: string[]): string[] {
    if (!direct.length) return direct;
    try {
        const manifests = directories.map(dir => ({
            dir, manifest: JSON.parse(fs.readFileSync(path.join(cwd, dir, 'package.json'), 'utf8')),
        }));
        const names = new Map(manifests.map(({ dir, manifest }) => [manifest.name, dir]));
        if (names.size !== manifests.length || manifests.some(({ manifest }) => typeof manifest.name !== 'string')) return directories;

        const edges: Array<{ from: string; to: string }> = [];
        for (const { dir, manifest } of manifests) {
            for (const dependencies of [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies, manifest.optionalDependencies]) {
                for (const [name, specifier] of Object.entries(dependencies ?? {})) {
                    if (typeof specifier !== 'string') return directories;
                    const relative = /^(?:file:|link:|portal:|workspace:)(\.\.?[\/\\].*)$/.exec(specifier)?.[1];
                    const alias = /^(?:npm:|workspace:)((?:@[^/]+\/)?[^@/]+)@/.exec(specifier)?.[1];
                    const dependency = relative ? path.posix.normalize(path.posix.join(dir, relative.replace(/\\/g, '/'))) : names.get(alias ?? name);
                    if (dependency && directories.includes(dependency)) edges.push({ from: dir, to: dependency });
                    else if (relative || specifier.startsWith('workspace:')) return directories;
                }
            }
        }
        const affected = new Set(affectedDependents({ edges }, direct));
        return directories.filter(dir => affected.has(dir));
    } catch {
        return directories;
    }
}

function projectCheck(dir: string, root: string, manager: Workspace['manager']): Check | undefined {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const script = ['typecheck', 'check'].find(name => typeof manifest.scripts?.[name] === 'string');
    if (script) {
        const bin = process.platform === 'win32' ? `${manager}.cmd` : manager;
        const args = manager === 'npm' ? ['run', '--silent', script] : ['run', script];
        return { bin, args, script: JSON.stringify(manifest.scripts) };
    }
    if (!fs.existsSync(path.join(dir, 'tsconfig.json'))) return undefined;
    const bin = installedBin(dir, root, 'tsc');
    return { bin: bin ?? '', args: ['--noEmit', '--pretty', 'false'] };
}

const execute = (dir: string, check: Check, timeout: number) => execa(check.bin, check.args, {
    cwd: dir, reject: false, timeout,
    env: {
        CI: '1', FORCE_COLOR: '0', COREPACK_ENABLE_NETWORK: '0',
        pnpm_config_verify_deps_before_run: 'false', npm_config_manage_package_manager_versions: 'false',
    },
});

async function workspaceCheck(root: string, project: string, manager: Workspace['manager'], timeout: number) {
    const dir = path.join(root, project);
    const check = projectCheck(dir, root, manager);
    if (!check) return undefined;
    const command = `${project}: ${path.basename(check.bin || 'tsc', '.cmd')} ${check.args.join(' ')}`;
    const result = check.bin ? await execute(dir, check, timeout) : { stderr: 'TypeScript is required for tsconfig.json but tsc could not be found in node_modules/.bin' };
    return { dir, check, command, result };
}

/** Only when there is no root typecheck entry point. Explicit project-wide commands still take precedence. */
export async function workspaceTypecheck(cwd: string, changed: string[], base: string | undefined, timeout: number): Promise<ToolResult | undefined> {
    let workspace: Workspace | undefined;
    try {
        workspace = workspaceAt(cwd);
    } catch (error) {
        return { tool: 'typecheck', status: 'fail', command: 'could not read workspace configuration', output: String(error) };
    }
    if (!workspace) return undefined;
    const gitOptions = { cwd, reject: false, timeout: Math.min(timeout, 30_000) };
    const [indexed, tracked] = await Promise.all([
        execa('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(glob)**/package.json'], gitOptions),
        base ? execa('git', ['diff', '--name-only', '-z', '--no-renames', base, '--'], gitOptions) : undefined,
    ]);
    if (indexed.exitCode !== 0) return undefined;
    if (tracked?.exitCode === 0) changed = [...changed, ...tracked.stdout.split('\0').filter(Boolean)];
    const manifests = indexed.stdout.split('\0').filter(file => file.endsWith('/package.json'));
    const directories = [...new Set(micromatch(manifests.map(file => path.posix.dirname(file)), workspace.globs))].sort();
    // A tsconfig can be extended from any workspace, even without a package dependency.
    const affected = changed.some(file => /(?:^|\/)tsconfig[^/]*\.json$/.test(file) ||
        /^(?:package\.json|pnpm-workspace\.yaml|[^/]*lock(?:\.json|\.yaml)?)$/.test(file));
    const direct = [...new Set(changed.flatMap(file =>
        directories.filter(project => file.startsWith(project + '/')).slice(-1)))];
    const projects = affected ? directories : dependentWorkspaces(cwd, directories, direct);
    const checks: Array<NonNullable<Awaited<ReturnType<typeof workspaceCheck>>>> = [];
    for (const project of projects) {
        try {
            const check = fs.existsSync(path.join(cwd, project, 'package.json')) &&
                await workspaceCheck(cwd, project, workspace.manager, timeout);
            if (check) checks.push(check);
        } catch (error) {
            return { tool: 'typecheck', status: 'fail', command: `${project}: could not run the workspace typecheck`, output: String(error) };
        }
    }
    if (!checks.length) return { tool: 'typecheck', status: 'skipped', command: 'no affected workspace with a typecheck/check script or tsconfig.json' };

    const compare = checks.flatMap(head => {
        const diagnostics = compilerDiagnostics(head.result, head.dir, cwd);
        return diagnostics ? [{ head, diagnostics }] : [];
    });
    let baseline = new Map<string, Map<string, string[]>>();
    let note = '';
    if (base && compare.length) {
        try {
            baseline = await withTypecheckBaseline(cwd, base, directories, async root => {
                const results = new Map<string, Map<string, string[]>>();
                for (const { head } of compare) {
                    const project = path.relative(cwd, head.dir);
                    if (!fs.existsSync(path.join(root, project, 'package.json'))) continue;
                    const old = await workspaceCheck(root, project, workspace.manager, timeout);
                    if (!old || old.check.script !== head.check.script || !('exitCode' in old.result)) continue;
                    const diagnostics = compilerDiagnostics(old.result, old.dir, root);
                    if (diagnostics) results.set(head.dir, diagnostics);
                }
                return results;
            });
        } catch (error) {
            note = `Merge-base comparison unavailable: ${error instanceof Error ? error.message : String(error)}`;
        }
    }

    const currentByDir = new Map(compare.map(({ head, diagnostics }) => [head.dir, diagnostics]));
    let existing = 0;
    const failures: string[] = [];
    for (const head of checks) {
        const result = head.result;
        if ('exitCode' in result && result.exitCode === 0 && !result.timedOut) continue;
        const old = baseline.get(head.dir);
        const current = currentByDir.get(head.dir);
        if (!old || !current) {
            const output = ('stdout' in result ? result.stdout : '') + '\n' + (result.stderr || ('shortMessage' in result ? result.shortMessage : ''));
            failures.push(`${head.command}\n${'timedOut' in result && result.timedOut ? 'Typecheck timed out\n' : ''}${output.trim().split('\n').slice(-30).join('\n')}`);
            continue;
        }
        for (const [key, diagnostics] of current) {
            const inherited = Math.min(diagnostics.length, old.get(key)?.length ?? 0);
            existing += inherited;
            failures.push(...diagnostics.slice(inherited).map(diagnostic => `${head.command}\n${diagnostic}`));
        }
    }
    const command = `${checks.map(check => check.command).join('; ')}${existing ? ` (${existing} pre-existing TypeScript diagnostic(s))` : ''}`;
    return failures.length
        ? { tool: 'typecheck', status: 'fail', command, output: [...failures, note].filter(Boolean).join('\n') }
        : { tool: 'typecheck', status: 'pass', command };
}
