/**
 * `rigour setup --github`: write Rigour's three workflows (github-workflows.ts) into .github/workflows, or, with
 * --open-pr, commit them on a new branch off the default branch and open a pull request for them. A workflow file
 * that is already there is kept unless --force: a team's edits are theirs.
 *
 * --open-pr never touches the working tree: it uses a temporary git worktree, pushes the branch and runs
 * `gh pr create`, then removes the worktree.
 */
import chalk from 'chalk';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getCliVersion } from '../utils/cli-version.js';
import { githubWorkflows, type GeneratedWorkflow } from './github-workflows.js';

export interface SetupGithubOptions {
    /** The exact CLI version to pin (default: the installed one). */
    rigourVersion?: string;
    enforce?: boolean;
    checkRun?: boolean;
    force?: boolean;
    openPr?: boolean;
}

export type Run = (cmd: string, args: string[], cwd: string) => { code: number; stdout: string; stderr: string };

const defaultRun: Run = (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? r.error.message : '') };
};

export const PR_BRANCH = 'rigour/github-workflows';

/** The project's dependency install for a TypeScript project, so the typed checks can load tsconfig.json. */
export function installCommand(cwd: string): string | undefined {
    if (!fs.existsSync(path.join(cwd, 'tsconfig.json'))) return undefined;
    if (fs.existsSync(path.join(cwd, 'package-lock.json'))) return 'npm ci';
    if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'corepack enable && pnpm install --frozen-lockfile';
    if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'corepack enable && yarn install --immutable';
    return undefined;
}

/** Writes each workflow under `root`, keeping one already there unless `force`. */
export function writeWorkflows(root: string, workflows: GeneratedWorkflow[], force = false): { written: string[]; kept: string[] } {
    const written: string[] = [];
    const kept: string[] = [];
    for (const w of workflows) {
        const file = path.join(root, w.path);
        if (fs.existsSync(file) && !force) { kept.push(w.path); continue; }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, w.content);
        written.push(w.path);
    }
    return { written, kept };
}

export async function setupGithubCommand(cwd: string, options: SetupGithubOptions = {}, run: Run = defaultRun): Promise<number> {
    let workflows: GeneratedWorkflow[];
    try {
        workflows = githubWorkflows({ version: options.rigourVersion ?? getCliVersion(), enforce: options.enforce, checkRun: options.checkRun, install: installCommand(cwd) });
    } catch (error) {
        console.error(chalk.red(`${error instanceof Error ? error.message : String(error)}. Name one with --rigour-version.`));
        return 2;
    }
    if (options.openPr) return openPr(cwd, workflows, options, run);
    const { written, kept } = writeWorkflows(cwd, workflows, options.force);
    report(written, kept);
    if (written.length) console.log(chalk.dim('  Commit them; protect .github/workflows/ with CODEOWNERS (docs/CI.md). Secrets and variables: docs/CI.md, "Set up with rigour setup --github".'));
    return 0;
}

function report(written: string[], kept: string[]): void {
    for (const file of written) console.log(chalk.green(`✔ Wrote ${file}`));
    for (const file of kept) console.log(chalk.yellow(`• Kept ${file}: it is already there (--force replaces it)`));
}

/** origin's default branch, as git knows it (`origin/HEAD`). */
function defaultBranch(cwd: string, run: Run): string | undefined {
    const ref = run('git', ['rev-parse', '--abbrev-ref', 'origin/HEAD'], cwd);
    const name = ref.stdout.trim();
    return ref.code === 0 && name.startsWith('origin/') ? name.slice('origin/'.length) : undefined;
}

function step(run: Run, cwd: string, cmd: string, args: string[]): string {
    const r = run(cmd, args, cwd);
    if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`);
    return r.stdout.trim();
}

async function openPr(cwd: string, workflows: GeneratedWorkflow[], options: SetupGithubOptions, run: Run): Promise<number> {
    const base = defaultBranch(cwd, run);
    if (!base) {
        console.error(chalk.red("Cannot tell origin's default branch: run `git remote set-head origin --auto`, then try again."));
        return 2;
    }
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-github-'));
    let created = false;
    let pushed = false;
    try {
        step(run, cwd, 'git', ['fetch', 'origin', base]);
        step(run, cwd, 'git', ['worktree', 'add', '-b', PR_BRANCH, tree, `origin/${base}`]);
        created = true;
        const { written, kept } = writeWorkflows(tree, workflows, options.force);
        report(written, kept);
        if (!written.length) {
            console.log(chalk.yellow(`Nothing to propose: every workflow is already on ${base}.`));
            return 0;
        }
        step(run, tree, 'git', ['add', ...written]);
        step(run, tree, 'git', ['commit', '-m', "ci: add Rigour's pull request workflows"]);
        step(run, tree, 'git', ['push', '-u', 'origin', PR_BRANCH]);
        pushed = true;
        const url = step(run, tree, 'gh', ['pr', 'create', '--base', base, '--head', PR_BRANCH, '--title', "ci: add Rigour's pull request workflows", '--body', prBody(written)]);
        console.log(chalk.green(`✔ Opened ${url || 'the pull request'}`));
        return 0;
    } catch (error) {
        console.error(chalk.red(`Could not open the pull request: ${error instanceof Error ? error.message : String(error)}`));
        return 1;
    } finally {
        run('git', ['worktree', 'remove', '--force', tree], cwd);
        fs.rmSync(tree, { recursive: true, force: true });
        // A branch this run made and never pushed goes too, so the next run can make it again.
        if (created && !pushed) run('git', ['branch', '-D', PR_BRANCH], cwd);
    }
}

function prBody(written: string[]): string {
    return [
        "Adds Rigour's workflows, written by `rigour setup --github`:",
        '',
        ...written.map(file => `- \`${file}\``),
        '',
        'Before merging: optional secrets and variables are listed in docs/CI.md ("Set up with rigour setup --github").',
        'Protect `.github/workflows/` with a CODEOWNERS entry so a pull request cannot change the check that judges it.',
    ].join('\n');
}
