/**
 * Git's own pre-push hook, so the push gate is the same for every tool and for a terminal: an
 * agent's hook only covers that agent. `rigour hooks init` installs it (where git looks: the
 * hooks directory, `core.hooksPath` included); a hook another tool already owns gets one line
 * appended. The hook runs `rigour hooks push --git`, which gates the commit git is about to send:
 * HEAD, so a push of any other commit, and a tree with uncommitted changes to tracked files, are refused first (the gate
 * would otherwise check code the push does not carry). `git push --no-verify` is not for agents.
 *
 * `selfTestGitPushHook` is what "it printed blocked" is not: a real `git push` to a bare remote,
 * once with a change the gate must refuse and once with the fix, checked by the remote's refs.
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { hookProfileConflict, pinnedHomeEnv } from '@rigour-labs/core/profile';
import { pushGate } from './hooks-push.js';

const MARK = 'rigour hooks push --git';

/**
 * `add line`: Rigour leaves the file as it is and the person adds the line (`pushGateLine`): a tool manages it, or its
 * script hands over with `exec`, so a line appended after it would never run.
 */
export interface GitHookInstall {
    path: string;
    action: 'installed' | 'appended' | 'updated' | 'present' | 'no repository' | 'managed elsewhere' | 'add line';
    reason?: string;
    /** `updated`: the version Rigour's line pinned before. `add line`: the stale line already there, which the person replaces. */
    stale?: { version: string; line?: string };
}

/**
 * Where this repository's push gate belongs, and who else manages it:
 * - git's own hooks directory (`.git/hooks`): `file` is the hook itself;
 * - a hooks directory in the working tree (`core.hooksPath`, as husky sets it): `file` is the tracked script git runs,
 *   never a generated one. Husky 9 points git at `.husky/_`, generated stubs that run the tracked `.husky/pre-push`, and
 *   rewrites them on every install: that script is the one to complete;
 * - a hooks directory outside the repository (a machine-wide `core.hooksPath`): someone else's.
 */
export interface PushHookTarget { file: string; managed?: 'husky' | 'working tree' | 'outside' }

export function pushHookTarget(cwd: string): PushHookTarget | undefined {
    const hooksDir = gitOutput(cwd, ['rev-parse', '--git-path', 'hooks']);
    const top = gitOutput(cwd, ['rev-parse', '--show-toplevel']);
    const gitDir = gitOutput(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (!hooksDir || !top || !gitDir) return undefined;
    const dir = path.resolve(cwd, hooksDir);
    // Compared as real paths: a temp directory and git's view of it can spell the same place differently. A folder not
    // made yet (husky's `_` in a fresh worktree) is its nearest existing parent's real path plus the rest.
    const real = (p: string): string => {
        try {
            return fs.realpathSync.native(p);
        } catch {
            const parent = path.dirname(p);
            return parent === p ? p : path.join(real(parent), path.basename(p));
        }
    };
    const inside = (parent: string) => real(dir) === real(parent) || real(dir).startsWith(`${real(parent)}${path.sep}`);
    if (inside(gitDir)) return { file: path.join(dir, 'pre-push') };
    if (!inside(top)) return { file: path.join(dir, 'pre-push'), managed: 'outside' };
    if (path.basename(dir) === '_') return { file: path.join(path.dirname(dir), 'pre-push'), managed: 'husky' }; // husky 9
    const husky = fs.existsSync(path.join(dir, '_', 'husky.sh')) || path.basename(dir) === '.husky'; // husky 4-8: scripts tracked here
    return { file: path.join(dir, 'pre-push'), managed: husky ? 'husky' : 'working tree' };
}

/** The line that runs the push gate from another tool's pre-push script. */
export function pushGateLine(rigourCommand: string): string {
    return `${rigourCommand} ${MARK.replace('rigour ', '')} "$@" || exit $?`;
}

const PIN = /@rigour-labs\/cli@([0-9A-Za-z.-]+)/;

/** The version each of Rigour's push-gate lines in `script` pins, with the line (none for a command that pins nothing). */
export function gatePins(script: string): Array<{ version: string; line: string }> {
    return script.split('\n').filter(line => line.includes(MARK.replace('rigour ', ''))).flatMap(line => {
        const pin = PIN.exec(line);
        return pin ? [{ version: pin[1], line: line.replace(/\r$/, '').trim() }] : [];
    });
}

/**
 * `script` with Rigour's push-gate lines pinned to `rigourCommand`'s version: only the version in those lines changes,
 * every other byte stays as it was. `from` is the version they pinned, when one changed.
 */
function repinned(script: string, rigourCommand: string): { text: string; from?: string } {
    const want = PIN.exec(rigourCommand)?.[1];
    const stale = gatePins(script).find(pin => pin.version !== want);
    if (!want || !stale) return { text: script };
    const text = script.split('\n').map(line => (line.includes(MARK.replace('rigour ', '')) ? line.replace(PIN, `@rigour-labs/cli@${want}`) : line)).join('\n');
    return { text, from: stale.version };
}

/** Whether a line appended to this script would run: not after a top-level `exec`, which hands the process over. */
function appendRuns(script: string): boolean {
    return !script.split('\n').some(line => /^exec\s/.test(line.trim()));
}

/**
 * Writes (or completes) the pre-push hook git runs. Another tool's hook is never replaced: a script Rigour can safely
 * extend gets one line; otherwise the person is given the line to add. A hooks directory outside the repository, and a
 * tool-managed one in a personal install (nothing in the working tree), are left alone and named.
 */
export function installGitPushHook(cwd: string, rigourCommand: string, options: { workingTree?: boolean } = {}): GitHookInstall {
    const target = pushHookTarget(cwd);
    if (!target) return { path: '', action: 'no repository' };
    const file = target.file;
    if (target.managed === 'outside') return { path: file, action: 'managed elsewhere' };
    const exists = fs.existsSync(file);
    const text = exists ? fs.readFileSync(file, 'utf8') : '';
    if (text.includes(MARK.replace('rigour ', ''))) {
        // An upgrade moves every other hook's pin with setup: the push gate's line moves with it, and nothing else in the file.
        const pin = repinned(text, rigourCommand);
        if (!pin.from) return { path: file, action: 'present' };
        if (target.managed && options.workingTree === false) {
            const stale = gatePins(text).find(found => found.version === pin.from)!;
            return { path: file, action: 'add line', reason: `Rigour's line there pins ${pin.from}, which is stale, and a personal install writes nothing in the working tree`, stale };
        }
        fs.writeFileSync(file, pin.text);
        return { path: file, action: 'updated', stale: { version: pin.from } };
    }
    if (target.managed) {
        // The tracked script: a team install completes it (and commits it); a personal one touches nothing in the tree.
        if (options.workingTree === false) return { path: file, action: 'add line', reason: `${target.managed === 'husky' ? 'husky' : 'core.hooksPath'} runs it from the working tree, and a personal install writes nothing there` };
        if (!exists && target.managed !== 'husky') return { path: file, action: 'add line', reason: 'core.hooksPath points into the working tree, and the script there is the team\'s to create' };
    }
    if (exists) {
        if (!appendRuns(text)) return { path: file, action: 'add line', reason: 'it hands over with exec, so a line after it would never run' };
        fs.appendFileSync(file, `${text.endsWith('\n') ? '' : '\n'}\n${APPENDED_COMMENT}\n${pushGateLine(rigourCommand)}\n`);
        return { path: file, action: 'appended' };
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, gitHookScript(`${rigourCommand} ${MARK.replace('rigour ', '')} "$@"`), { mode: 0o755 });
    return { path: file, action: 'installed' };
}

/** What setup and `hooks init` say about the push gate: done, or the line the person adds and why. */
export function describePushGate(result: GitHookInstall, rigourCommand: string): { ok: boolean; text: string } | undefined {
    if (result.action === 'no repository') return undefined;
    if (result.action === 'managed elsewhere') return { ok: false, text: `Git pre-push hooks are managed outside this repository (${result.path}); Rigour leaves that file alone. To gate every push there, add: ${pushGateLine(rigourCommand)}` };
    if (result.action === 'add line' && result.stale?.line) return { ok: false, text: `Rigour leaves ${result.path} as it is (${result.reason}). Replace its line ${result.stale.line} with: ${result.stale.line.replace(PIN, `@rigour-labs/cli@${PIN.exec(rigourCommand)?.[1]}`)}` };
    if (result.action === 'add line') return { ok: false, text: `Rigour leaves ${result.path} as it is (${result.reason}). To gate every push, add this line to it: ${pushGateLine(rigourCommand)}` };
    if (result.action === 'updated') return { ok: true, text: `UPDATE ${result.path}: Rigour's push gate moved to ${PIN.exec(rigourCommand)?.[1]} (from ${result.stale?.version})` };
    return { ok: true, text: `Push gate: git's pre-push hook (${result.action}, ${result.path})` };
}

/** The whole pre-push hook Rigour writes when the repository has none. */
function gitHookScript(line: string): string {
    return `#!/bin/sh\n# Rigour push gate (rigour hooks init): the same gate for every tool and the terminal.\n# \`git push --no-verify\` is not for agents.\nexec ${line}\n`;
}

/** The two lines Rigour appends to a pre-push hook another tool owns. */
export const APPENDED_COMMENT = '# Rigour push gate (rigour hooks init): the same gate for every tool and the terminal.';

/**
 * `rigour hooks push --git`: git's pre-push, on the commit git is about to send. Exit 1 refuses the push. The gate checks
 * the checked-out tree, so every ref the push sends must be HEAD: `git push origin other-branch` would otherwise pass on
 * code it never checked.
 */
export async function gitPushGateCommand(stdin: string, cwd: string, gate: typeof pushGate = pushGate): Promise<{ exitCode: 0 | 1; message: string }> {
    const refs = stdin.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 4 && !/^0+$/.test(parts[1]));
    if (refs.length === 0) return { exitCode: 0, message: '' }; // deleting a remote branch: nothing is sent
    const foreign = hookProfileConflict(cwd); // bin.ts applied this folder's profile: a mismatch is never gated with another's state
    if (foreign) return { exitCode: 1, message: `Push refused: Rigour's push gate did not run. ${foreign}` };
    const notHead = refsNotAtHead(cwd, refs, gitOutput(cwd, ['rev-parse', 'HEAD']) ?? '');
    if (notHead) return { exitCode: 1, message: notHead };
    const dirty = gitOutput(cwd, ['status', '--porcelain', '--untracked-files=no']);
    if (dirty) return { exitCode: 1, message: `Push refused: the tree has uncommitted changes to tracked files, and the gate checks what the push sends (HEAD). Commit or stash them, then push again:\n${dirty.split('\n').slice(0, 8).map(l => `  ${l}`).join('\n')}` };
    const result = await gate(cwd);
    return { exitCode: result.exitCode === 0 ? 0 : 1, message: result.message };
}

/**
 * One refusal line per pushed ref whose commit is not the checked-out one, or undefined when every ref is HEAD. An
 * annotated tag arrives as the tag object's sha, so each sha is peeled to its commit first; one that peels to no commit
 * (a tag of a tree or blob) is not HEAD.
 */
function refsNotAtHead(cwd: string, refs: string[][], head: string): string | undefined {
    const lines = refs.flatMap(([localRef, sha]) => {
        const commit = gitOutput(cwd, ['rev-parse', '--verify', '-q', `${sha}^{commit}`]);
        if (commit === head) return [];
        const name = localRef.replace(/^refs\/heads\//, '');
        const at = commit && commit !== sha ? `${commit.slice(0, 7)} (tag ${sha.slice(0, 7)})` : sha.slice(0, 7);
        return [`Push refused: this push sends ${name} at ${at}, but the gate checks the checked-out commit (${head.slice(0, 7)}). Check out ${name} and push from there, or run \`rigour hooks push --git\` there.`];
    });
    return lines.length > 0 ? lines.join('\n') : undefined;
}

export interface SelfTest { ok: boolean; steps: string[] }

/** This very CLI as a hook can run it: quoted, with forward slashes, since git runs hooks under sh where a backslash escapes. */
export function selfTestCommand(bin = process.argv[1]): string {
    const quote = (p: string) => `"${p.replace(/\\/g, '/')}"`;
    return `${quote(process.execPath)} ${quote(bin)}`;
}

/**
 * Installs the hook in a scratch clone of a scratch bare remote, pushes a change the gate must
 * refuse (an export nothing uses, in a scratch team that blocks on dead code), then the fix, and reads the remote's refs: the exit code git
 * acted on is the evidence, not what the hook printed.
 */
export async function selfTestGitPushHook(rigourCommand: string): Promise<SelfTest> {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-hook-test-'));
    const steps: string[] = [];
    try {
        const remote = path.join(scratch, 'remote.git');
        const clone = path.join(scratch, 'clone');
        git(scratch, ['init', '-q', '--bare', remote]);
        git(scratch, ['clone', '-q', remote, clone]);
        for (const [key, value] of [['user.email', 'rigour@example.com'], ['user.name', 'rigour'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.git/hooks']]) git(clone, ['config', key, value]);
        fs.mkdirSync(path.join(clone, 'src'));
        fs.writeFileSync(path.join(clone, 'src/main.ts'), "import { used } from './util';\nconsole.log(used);\n");
        fs.writeFileSync(path.join(clone, 'src/util.ts'), 'export const used = 1;\n');
        fs.writeFileSync(path.join(clone, '.gitignore'), '.rigour/\n');
        // The scratch team blocks on dead code (off by default), so an unused export is a change the gate must refuse.
        fs.writeFileSync(path.join(clone, 'rigour.yml'), 'version: 1\ngates:\n  unused_exports:\n    block: true\n');
        git(clone, ['add', '-A']);
        git(clone, ['commit', '-qm', 'base']);
        git(clone, ['push', '-q', '-u', 'origin', 'HEAD:main']);
        git(clone, ['checkout', '-qb', 'feature']);
        // The clone is in the temp folder, where another profile may match: the pushes keep this repository's home.
        const installed = installGitPushHook(clone, rigourCommand);
        steps.push(`hook ${installed.action} at ${installed.path}`);
        fs.writeFileSync(path.join(clone, 'src/util.ts'), 'export const used = 1;\nexport const forgotten = 2;\n');
        git(clone, ['commit', '-qam', 'adds an export nothing uses']);
        const refused = spawnSync('git', ['push', 'origin', 'feature'], { cwd: clone, encoding: 'utf8', env: { ...pinnedHomeEnv(), RIGOUR_TELEMETRY: '0' } });
        const refusedRef = gitOutput(remote, ['rev-parse', '--verify', '-q', 'refs/heads/feature']);
        if (refused.status === 0 || refusedRef) return { ok: false, steps: [...steps, `FAIL: a push with an unused export went through (git exit ${refused.status}; remote has feature: ${!!refusedRef})\n${(refused.stderr || '').trim().slice(-600)}`] };
        steps.push(`a push with an unused export was refused (git exit ${refused.status}); the remote has no feature branch`);
        fs.writeFileSync(path.join(clone, 'src/util.ts'), 'export const used = 1;\n');
        git(clone, ['commit', '-qam', 'fix']);
        const accepted = spawnSync('git', ['push', 'origin', 'feature'], { cwd: clone, encoding: 'utf8', env: { ...pinnedHomeEnv(), RIGOUR_TELEMETRY: '0' } });
        const acceptedRef = gitOutput(remote, ['rev-parse', '--verify', '-q', 'refs/heads/feature']);
        if (accepted.status !== 0 || acceptedRef !== gitOutput(clone, ['rev-parse', 'HEAD'])) return { ok: false, steps: [...steps, `FAIL: the fixed push did not land (git exit ${accepted.status})\n${(accepted.stderr || '').trim().slice(-600)}`] };
        steps.push('the fixed push landed; the remote has the commit');
        return { ok: true, steps };
    } catch (error: any) {
        return { ok: false, steps: [...steps, `FAIL: ${String(error.message ?? error).slice(0, 300)}`] };
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
    }
}

function git(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitOutput(cwd: string, args: string[]): string | undefined {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : undefined;
}
