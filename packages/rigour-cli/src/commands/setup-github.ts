/**
 * `rigour setup --github`: write Rigour's three workflows (github-workflows.ts) into .github/workflows, or, with
 * --open-pr, commit them on a new branch off the default branch and open a pull request for them. A workflow file
 * that is already there is kept unless --force: a team's edits are theirs.
 *
 * --open-pr never touches the working tree: it uses a temporary git worktree, pushes the branch and runs
 * `gh pr create`, then removes the worktree. The install step is chosen from what that branch holds (its lockfile),
 * not from the working tree.
 *
 * An enforcing review installs nothing from the pull request; an advisory one installs the project with its scripts
 * off unless --install-scripts (github-workflows.ts says why). Corepack runs the package manager package.json names:
 * a Yarn 2+ lockfile without one cannot be installed (setup refuses and says why), and a pnpm one gets a warning.
 */
import chalk from 'chalk';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { ConfigSchema, ghOfflineRefusal, originOfflineRefusal, scratchDir } from '@rigour-labs/core';
import { getCliVersion } from '../utils/cli-version.js';
import { detectDefaultBranch, type DefaultBranchSource } from './github-default-branch.js';
import { githubWorkflows, type GeneratedWorkflow, type PackageManager, type WorkflowReviewer } from './github-workflows.js';
import { sharedBotWarnings } from './setup-migrations.js';

export interface SetupGithubOptions {
    /** The exact CLI version to pin (default: the installed one). */
    rigourVersion?: string;
    enforce?: boolean;
    checkRun?: boolean;
    /** A job that closes Rigour's comment threads once their finding is gone. */
    closeThreads?: boolean;
    /** A `/rigour review` comment runs the review again. */
    onRequest?: boolean;
    force?: boolean;
    openPr?: boolean;
    /** The full reviewer on GitHub, run by this judge: `claude` (a Claude plan's token or an API key) or `api`. */
    reviewer?: string;
    /** Run the project's install scripts in the review job (off by default: a pull request's script would run there). */
    installScripts?: boolean;
}

export type Run = (cmd: string, args: string[], cwd: string) => { code: number; stdout: string; stderr: string };

const defaultRun: Run = (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? r.error.message : '') };
};

const PR_BRANCH = 'rigour/github-workflows';

/** The package manager of a TypeScript project, from its lockfile, so the typed checks can load tsconfig.json. */
function packageManager(root: string): PackageManager | undefined {
    if (!fs.existsSync(path.join(root, 'tsconfig.json'))) return undefined;
    if (fs.existsSync(path.join(root, 'package-lock.json'))) return 'npm';
    if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
    const yarnLock = path.join(root, 'yarn.lock');
    if (!fs.existsSync(yarnLock)) return undefined;
    return /^__metadata:/m.test(fs.readFileSync(yarnLock, 'utf8')) ? 'yarn-berry' : 'yarn';
}

/** package.json's `packageManager`, which corepack runs (`pnpm@9.1.0`, `yarn@4.2.2`), if any. */
function declaredManager(root: string): string {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        return typeof pkg?.packageManager === 'string' ? pkg.packageManager : '';
    } catch {
        return '';
    }
}

/**
 * The install step's package manager, checked against what corepack will run: a Yarn 2+ lockfile needs
 * `packageManager: yarn@2+` (else corepack runs Yarn 1, which cannot read it), and a pnpm one should name its pnpm.
 * An enforcing review installs nothing, so there is nothing to check.
 */
function installFor(root: string, enforce: boolean | undefined): PackageManager | undefined {
    const manager = packageManager(root);
    if (!manager || enforce) return manager;
    const declared = declaredManager(root);
    if (manager === 'yarn-berry' && !/^yarn@([2-9]|\d{2,})\./.test(declared)) {
        throw new Error(`yarn.lock is Yarn 2 or later, but package.json names no "packageManager": "yarn@2…" or later${declared ? ` (it says ${declared})` : ''}: corepack would run Yarn 1, which cannot read it, so the install step would fail. Add "packageManager": "yarn@<the version you use>" to package.json, or use --enforce, whose review installs nothing`);
    }
    if (manager === 'pnpm' && !declared.startsWith('pnpm@')) {
        console.error(chalk.yellow('• pnpm-lock.yaml, but package.json names no "packageManager": "pnpm@…": corepack picks its own pnpm for the install step, which may not read this lockfile. Add one to pin it.'));
    }
    return manager;
}

/**
 * The judge named with --reviewer, held against the project's rigour.yml: a judge the settings never pick would leave
 * every review on GitHub without a verdict.
 */
export function reviewerFor(root: string, judge: string | undefined): WorkflowReviewer | undefined {
    if (judge === undefined) return undefined;
    if (judge !== 'claude' && judge !== 'api') throw new Error(`--reviewer ${judge}: the judges a CI runner can sign in are claude and api`);
    const file = path.join(root, 'rigour.yml');
    const settings = ConfigSchema.parse(fs.existsSync(file) ? yaml.parse(fs.readFileSync(file, 'utf8')) ?? { version: 1 } : { version: 1 }).review.reviewer;
    if (!settings.reviewers.includes(judge)) throw new Error(`--reviewer ${judge}: review.reviewer.reviewers in rigour.yml does not list ${judge}, so the reviewer would find no judge`);
    if (judge === 'claude') return { judge };
    if (!settings.api) throw new Error('--reviewer api: rigour.yml has no review.reviewer.api (docs/REVIEWER.md)');
    return { judge, keyEnv: settings.api.key_env };
}

/** The workflows for the project at `root` (the working tree, or --open-pr's checkout of the default branch). */
function workflowsFor(root: string, options: SetupGithubOptions, defaultBranch: string): GeneratedWorkflow[] {
    return githubWorkflows({
        version: options.rigourVersion ?? getCliVersion(), enforce: options.enforce, checkRun: options.checkRun, closeThreads: options.closeThreads, onRequest: options.onRequest,
        install: installFor(root, options.enforce), installScripts: options.installScripts, defaultBranch,
        reviewer: reviewerFor(root, options.reviewer),
    });
}

/** Writes each workflow under `root`, keeping one already there unless `force`. */
function writeWorkflows(root: string, workflows: GeneratedWorkflow[], force = false): { written: string[]; kept: string[] } {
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
    const base = detectDefaultBranch(cwd, run);
    if (!base.ok) {
        console.error(chalk.red(`${base.reason}. Name a plain default branch on GitHub, or write rigour-learn.yml's branches line by hand.`));
        return 2;
    }
    let workflows: GeneratedWorkflow[];
    try {
        workflows = workflowsFor(cwd, options, base.branch);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(chalk.red(`${message}.${/exact version/.test(message) ? ' Name one with --rigour-version.' : ''}`));
        return 2;
    }
    warn(cwd, options, base.branch, base.source);
    if (options.openPr) return openPr(cwd, base.source === 'assumed' ? undefined : base.branch, options, run);
    const { written, kept } = writeWorkflows(cwd, workflows, options.force);
    report(written, kept);
    if (written.length) console.log(chalk.dim('  Commit them; protect .github/workflows/ with CODEOWNERS (docs/CI.md). Secrets and variables: docs/CI.md, "Set up with rigour setup --github".'));
    return 0;
}

/**
 * What the team should know before committing these: a default branch only assumed, scripts that run in the review
 * job, a bot anyone can post as.
 */
function warn(cwd: string, options: SetupGithubOptions, branch: string, source: DefaultBranchSource): void {
    if (source === 'assumed' && !options.openPr) {
        console.error(chalk.yellow(`• Could not tell the default branch (git has no origin/HEAD and gh did not answer): assumed ${branch} for rigour-learn.yml's push filter. If yours is another, run \`git remote set-head origin --auto\`, then \`rigour setup --github --force\`, or edit its branches line.`));
    }
    if (options.installScripts) {
        console.error(chalk.yellow("• --install-scripts: the project's install scripts run in the review job, so a pull request's own script runs before the review and can change what it reports. Do not rely on it as a required check (docs/CI.md)."));
    }
    for (const warning of sharedBotWarnings(cwd)) console.error(chalk.yellow(`• ${warning}`));
}

function report(written: string[], kept: string[]): void {
    for (const file of written) console.log(chalk.green(`✔ Wrote ${file}`));
    for (const file of kept) console.log(chalk.yellow(`• Kept ${file}: it is already there (--force replaces it)`));
}

function step(run: Run, cwd: string, cmd: string, args: string[]): string {
    const r = run(cmd, args, cwd);
    if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`);
    return r.stdout.trim();
}

async function openPr(cwd: string, base: string | undefined, options: SetupGithubOptions, run: Run): Promise<number> {
    if (!base) {
        console.error(chalk.red("Cannot tell origin's default branch: run `git remote set-head origin --auto`, then try again."));
        return 2;
    }
    // Offline: git fetch/push reach origin's host and gh its own; public GitHub is refused before anything starts.
    const refused = originOfflineRefusal(cwd) ?? ghOfflineRefusal(['pr'], cwd);
    if (refused) {
        console.error(chalk.red(`Cannot open the pull request: ${refused}`));
        return 2;
    }
    // Removed in the finally below, or on Ctrl-C before it.
    const scratch = scratchDir('rigour-github-');
    const tree = scratch.dir;
    let created = false;
    let pushed = false;
    try {
        step(run, cwd, 'git', ['fetch', 'origin', base]);
        step(run, cwd, 'git', ['worktree', 'add', '-b', PR_BRANCH, tree, `origin/${base}`]);
        created = true;
        const { written, kept } = writeWorkflows(tree, workflowsFor(tree, options, base), options.force);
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
        scratch.remove();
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
