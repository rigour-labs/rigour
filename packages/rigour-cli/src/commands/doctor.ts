import chalk from 'chalk';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { applyStateMerge, cleanContextCache, deadCacheRows, judgesUnderProfile, loadSettings, resolveDeepOptions, getCachedModel, legacyStateNote, planStateMerge, reviewerAvailability, rigourUserDir, SidecarProvider } from '@rigour-labs/core';
import { appliedProfile } from '@rigour-labs/core/profile';
import { checkRepoSetup, type SetupState } from './repo-setup.js';
import { blockOptIns, configMigrations, sharedBotWarnings, toolNameWarnings } from './setup-migrations.js';
import { pushGateLine, pushHookTarget, runsFromWorkingTree, selfTestCommandFor, selfTestGitPushHook } from './hooks-git.js';
import { pinnedCliCommand } from './hooks.js';
import { semanticStatusLine } from './semantic.js';
import { printEgress } from './doctor-egress.js';
import { printMemory } from './doctor-memory.js';
import { machineLauncherPath, readLauncher } from './launcher.js';

function runText(command: string, args: string[]): string {
    try {
        return execFileSync(command, args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '';
    }
}

/** Every `name` on PATH, in PATH order (on Windows, with each PATHEXT extension). */
function onPath(name: string): string[] {
    const extensions = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
    const found: string[] = [];
    for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
        for (const extension of extensions) {
            const file = path.join(dir, name + extension.toLowerCase());
            try {
                // As `which` does: a file this user can run (on Windows, its extension says that).
                if (fs.statSync(file).isFile()) fs.accessSync(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
                else continue;
                found.push(file);
            } catch {
                // not here, or not runnable
            }
        }
    }
    return found;
}

function listRigourPaths(): string[] {
    return onPath('rigour');
}

/**
 * What runs Rigour here without a `rigour` on PATH, for the hooks and for a person: the install the machine's launcher
 * names, Rigour in this repository's node_modules, and npx (which the launchers fall back to). Empty when nothing can.
 */
function runnersWithoutPath(cwd: string): string[] {
    const runners: string[] = [];
    try {
        const recorded = readLauncher(fs.readFileSync(machineLauncherPath(), 'utf8'))?.recorded;
        if (recorded && fs.existsSync(recorded)) runners.push(`the hooks' launcher (${recorded})`);
    } catch {
        // no machine launcher: no personal setup on this machine
    }
    const top = runText('git', ['-C', cwd, 'rev-parse', '--show-toplevel']) || cwd;
    if (fs.existsSync(path.join(top, 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js'))) runners.push("this repository's node_modules");
    if (onPath('npx').length) runners.push('npx @rigour-labs/cli');
    return runners;
}

/** No `rigour` on PATH: a warning when the hooks or npx still run it, a failed check (1) only when nothing can. */
function printNotOnPath(cwd: string): number {
    const runners = runnersWithoutPath(cwd);
    if (runners.length) {
        console.log(chalk.yellow(`⚠ rigour is not on PATH; Rigour still runs through ${runners.join(', ')}.`));
        console.log(chalk.dim('  To type rigour yourself: npm i -g @rigour-labs/cli OR brew install rigour-labs/tap/rigour\n'));
        return 0;
    }
    console.log(chalk.red('✘ rigour not found in PATH, and nothing else here can run it (no installed Rigour for the hooks, no npx)'));
    console.log(chalk.dim('  Install with: npm i -g @rigour-labs/cli OR brew install rigour-labs/tap/rigour\n'));
    return 1;
}

function getRigourVersionFromPath(binaryPath: string): string {
    try {
        const output = execFileSync(binaryPath, ['--version'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        return output.split(/\r?\n/)[0]?.trim() || 'unknown';
    } catch {
        return 'unknown';
    }
}

export function detectInstallKind(binaryPath: string): string {
    const normalizedInput = binaryPath.replace(/\\/g, '/');
    let resolved = binaryPath;
    try {
        resolved = fs.realpathSync(binaryPath);
    } catch {
        // Keep original path
    }
    const normalizedResolved = resolved.replace(/\\/g, '/');

    const homebrewSignals = [
        '/Cellar/rigour/',
        '/opt/rigour/',
        '/opt/homebrew/bin/rigour',
        '/usr/local/bin/rigour',
    ];
    if (homebrewSignals.some((signal) => normalizedInput.includes(signal) || normalizedResolved.includes(signal))) {
        return 'homebrew';
    }

    if (normalizedInput.includes('@rigour-labs') || normalizedInput.includes('node_modules') ||
        normalizedResolved.includes('@rigour-labs') || normalizedResolved.includes('node_modules')) {
        return 'npm';
    }
    return 'unknown';
}

export function hasVersionShadowing(versions: string[]): boolean {
    const normalized = versions.map((v) => v.trim()).filter((v) => v.length > 0);
    return new Set(normalized).size > 1;
}

/**
 * The checks, printed; returns how many failed (a ✘ line), so the command can exit non-zero: a CI step or a script
 * that runs `rigour doctor` sees the same verdict a person reads.
 */
export async function doctorCommand(options: { cleanCache?: boolean; mergeState?: boolean; yes?: boolean } = {}, cwd = process.cwd()): Promise<number> {
    console.log(chalk.bold.cyan('\nRigour Doctor\n'));
    if (options.cleanCache) {
        await cleanCache();
        return 0;
    }
    if (options.mergeState) {
        mergeState(!!options.yes);
        return 0;
    }
    let failed = await printRepoSetup(cwd);
    console.log(semanticStatusLine(cwd) + '\n');
    printMemory(cwd);
    failed += await printPushGate(cwd);
    await printProfileJudges(cwd);
    await printEgress(cwd);
    await printDatabaseHealth();

    failed += printCliPaths(cwd);
    await printDeepReadiness();
    console.log(chalk.bold('Recommended Baseline'));
    console.log(chalk.dim('  1) rigour doctor'));
    console.log(chalk.dim('  2) rigour deep pull [--pro]'));
    console.log(chalk.dim('  3) rigour check <changed files> --deep'));
    console.log(chalk.dim('  4) rigour check --deep -k <KEY> --provider <name>'));
    console.log('');
    return doctorVerdict(failed);
}

/** Every rigour on PATH, its version and install, and whether one shadows another. Returns 1 when nothing can run Rigour. */
function printCliPaths(cwd: string): number {
    const paths = Array.from(new Set(listRigourPaths()));
    if (paths.length === 0) return printNotOnPath(cwd);
    console.log(chalk.bold('CLI Path Check'));
    const entries = paths.map((p) => ({
        path: p,
        version: getRigourVersionFromPath(p),
        kind: detectInstallKind(p),
    }));
    entries.forEach((entry, index) => {
        const active = index === 0 ? chalk.green(' (active)') : '';
        console.log(`  - ${entry.path} ${chalk.dim(`[${entry.kind}] v${entry.version}`)}${active}`);
    });

    const distinctVersions = Array.from(new Set(entries.map((entry) => entry.version)));
    if (entries.length > 1 && hasVersionShadowing(distinctVersions)) {
        console.log(chalk.yellow('\n⚠ Multiple rigour binaries with different versions detected.'));
        console.log(chalk.dim('  This can shadow upgrades and cause "still old version" confusion.'));
        if (process.platform === 'win32') {
            console.log(chalk.dim('  Run: where rigour'));
        } else {
            console.log(chalk.dim('  Run: which -a rigour'));
        }
        console.log(chalk.dim('  Keep one install channel active (brew or npm global), then relink PATH order.\n'));
    } else {
        console.log(chalk.green('  ✓ PATH order/version state looks consistent.\n'));
    }
    return 0;
}

async function printDeepReadiness(): Promise<void> {
    console.log(chalk.bold('Deep Mode Readiness'));
    const settings = loadSettings();
    const resolved = resolveDeepOptions({});
    const defaultProvider = resolved.provider || settings.deep?.defaultProvider || 'anthropic';
    const defaultIsCloud = !!resolved.apiKey && defaultProvider !== 'local';
    const hasAnyApiKey = !!(settings.providers && Object.keys(settings.providers).some((k) => !!settings.providers?.[k]));

    console.log(`  - API keys configured: ${hasAnyApiKey ? chalk.green('yes') : chalk.yellow('no')}`);
    console.log(`  - Deep default provider: ${chalk.cyan(defaultProvider)}`);
    if (defaultIsCloud) {
        console.log(chalk.yellow(`  ⚠ Deep defaults to cloud (${defaultProvider}) when you run \`rigour check --deep\`.`));
        console.log(chalk.dim('    Force local any time with: rigour check --deep --provider local'));
    } else {
        console.log(chalk.green('  ✓ Deep defaults to local execution.'));
    }

    // "ready" means the binary ran `--version`, not merely that a file exists.
    const engine = await new SidecarProvider('lite').findEngine();
    const liteModel = await getCachedModel('lite');
    const deepModel = await getCachedModel('deep');
    console.log(`  - Local inference engine: ${engine
        ? chalk.green(`ready (llama.cpp ${engine.version ?? 'unknown version'}) ${chalk.dim(engine.path)}`)
        : chalk.yellow('missing')}`);
    console.log(`  - Local lite model: ${liteModel ? chalk.green(`ready (${liteModel.info.name})`) : chalk.yellow('not cached')}`);
    console.log(`  - Local deep model: ${deepModel ? chalk.green(`ready (${deepModel.info.name})`) : chalk.dim('not cached')}`);

    if (!engine || !liteModel) {
        console.log(chalk.dim('\n  Local bootstrap command: rigour deep pull   (add --pro for the full model)'));
    }

    console.log(chalk.dim(`  Rigour home: ${rigourUserDir()}${process.env.RIGOUR_PROFILE ? ` (profile ${process.env.RIGOUR_PROFILE})` : ''}`));
    const legacy = legacyStateNote();
    if (legacy) console.log(chalk.yellow(`  ${legacy}`));
    console.log('');
}

/** The last line: how many checks failed, when any did. */
function doctorVerdict(failed: number): number {
    if (failed) console.log(chalk.red(`✘ ${failed} check${failed === 1 ? '' : 's'} failed: see the ✘ lines above.\n`));
    return failed;
}

const MARK: Record<SetupState, string> = { working: chalk.green('✓'), 'set up': chalk.yellow('○'), broken: chalk.red('✘'), missing: chalk.yellow('○'), optional: chalk.dim('○') };

/** This repository first: is each part of Rigour wired up, and did it fire this week. Returns how many lines failed (✘). */
export async function printRepoSetup(cwd: string): Promise<number> {
    console.log(chalk.bold('This repository'));
    let failed = 0;
    for (const check of await checkRepoSetup(cwd)) {
        if (check.state === 'broken') failed++;
        console.log(`  ${MARK[check.state]} ${check.name}: ${chalk.dim(check.detail)}`);
        if (check.fix && check.state !== 'working') console.log(chalk.dim(`      ${check.state === 'optional' ? 'add' : 'fix'}: ${check.fix}`));
    }
    // Settings an older Rigour wrote that no longer mean what they say: loud, since nothing else reports them.
    for (const migration of configMigrations(cwd)) {
        failed++;
        console.log(`  ${chalk.red('✘')} ${chalk.red(migration.problem)}`);
        console.log(chalk.dim(`      fix: ${migration.automatic ? 'rigour setup --team' : 'edit rigour.yml'}`));
    }
    // A trusted review bot anyone running a workflow can post as: its points stay candidates, so a warning, not a failure.
    for (const warning of sharedBotWarnings(cwd)) console.log(`  ${chalk.yellow('⚠')} ${chalk.yellow(warning)}`);
    // A tool named by path: the check refuses it, so it checks nothing until the key is fixed.
    for (const warning of toolNameWarnings(cwd)) console.log(`  ${chalk.yellow('⚠')} ${chalk.yellow(warning)}`);
    // A team's committed choice: information, never a failure.
    for (const optIn of blockOptIns(cwd)) console.log(`  ${chalk.yellow('○')} ${chalk.dim(optIn)}`);
    console.log('');
    return failed;
}

const GB = 1024 ** 3;
const size = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

/** The database's size, and the cache rows nothing reads any more, with the command that removes them. */
/** When this repository has the git pre-push hook: prove it with a real push to a scratch remote, since "it printed blocked" is not evidence. */
async function printPushGate(cwd: string): Promise<number> {
    const target = pushHookTarget(cwd);
    if (!target) return 0;
    console.log(chalk.bold('Push Gate'));
    const present = fs.existsSync(target.file) && fs.readFileSync(target.file, 'utf8').includes('hooks push --git');
    if (runsFromWorkingTree(target)) {
        // A tool runs the tracked script: the gate is the Rigour line in it, never a file Rigour writes beside it.
        const by = target.managed === 'husky' ? 'husky' : 'core.hooksPath';
        const where = path.relative(cwd, target.file);
        if (!present) {
            console.log(chalk.red(`  ✘ Push gate: managed by ${by}; the Rigour line is absent from ${where}. Add: ${pushGateLine(pinnedCliCommand())}\n`));
            return 1;
        }
        console.log(chalk.green(`  ✓ Push gate: managed by ${by}; the Rigour line is present in ${where}.`));
    } else if (!present) {
        console.log(chalk.yellow('  ⚠ No git pre-push hook: only agents with Rigour hooks are gated. Run: rigour setup\n'));
        return 0;
    }
    const test = await selfTestGitPushHook(selfTestCommandFor(cwd), cwd);
    for (const step of test.steps) console.log(chalk.dim(`  - ${step}`));
    console.log(test.ok ? chalk.green('  ✓ The push gate holds under a real git push.\n') : chalk.red('  ✘ The push gate does not hold.\n'));
    return test.ok ? 0 : 1;
}

/** Under a profile: which installed reviewer judges run isolated, and which are skipped and why (core reviewer/judge-isolation.ts). */
async function printProfileJudges(cwd: string): Promise<void> {
    const profile = appliedProfile();
    if (!profile) return;
    console.log(chalk.bold(`Reviewer judges under profile ${profile.name}`));
    const installed = (await reviewerAvailability(cwd)).filter(judge => judge.installed).map(judge => judge.name);
    if (installed.length === 0) return void console.log(chalk.dim('  No judge CLI installed.\n'));
    for (const judge of judgesUnderProfile(installed, profile)) console.log(`  ${judge.runs ? chalk.green('✓') : chalk.yellow('○ skipped')} ${judge.name}: ${chalk.dim(judge.detail)}`);
    console.log('');
}

/** `--merge-state`: what an old home ending in .rigour left outside the live state directory, merged in; a dry run unless --yes. */
function mergeState(yes: boolean): void {
    const plan = planStateMerge();
    if (!plan) return void console.log(chalk.green('Nothing to merge: Rigour keeps its state in one directory here.\n'));
    console.log(`Live state: ${plan.live}\nLeft over in: ${plan.outer}\n`);
    for (const step of plan.steps) {
        console.log(step.action === 'move'
            ? `  move   ${step.rel} into the live directory`
            : `  keep the live ${step.rel}; rename the left-over one to ${path.basename(step.to)}`);
    }
    if (plan.steps.some(step => path.basename(step.from) === 'rigour.db' && step.action === 'aside')) {
        console.log(chalk.yellow('\n  rigour.db is in both: the live one stays in use and the left-over one is kept, renamed, not merged row by row. Its old memory and lessons are not in the live database.'));
    }
    if (!yes) return void console.log(chalk.dim('\nNothing changed (a dry run). To do it: rigour doctor --merge-state --yes. Nothing is deleted or overwritten.\n'));
    applyStateMerge(plan.steps);
    console.log(chalk.green(`\nMerged: ${plan.steps.length} entr${plan.steps.length === 1 ? 'y' : 'ies'}. Nothing was deleted.\n`));
}

async function printDatabaseHealth(): Promise<void> {
    const dead = await deadCacheRows().catch(() => null);
    if (!dead) return;
    console.log(chalk.bold('Rigour database'));
    if (dead.rows === 0) {
        console.log(chalk.green(`  ✓ ${size(dead.bytes)}, no unused cache rows\n`));
        return;
    }
    console.log(chalk.yellow(`  ○ ${size(dead.bytes)}, of which ${dead.rows.toLocaleString()} cache rows Rigour no longer reads`));
    console.log(chalk.dim('      fix: rigour doctor --clean-cache   (stop rigour studio first)\n'));
}

async function cleanCache(): Promise<void> {
    console.log(chalk.bold('Cleaning the context cache'));
    const report = await cleanContextCache();
    if (report.removed === 0) {
        console.log(chalk.green(`  ✓ Nothing to remove (${size(report.sizeBefore)})\n`));
        return;
    }
    console.log(chalk.green(`  ✓ Removed ${report.removed.toLocaleString()} unused rows; kept ${report.kept.toLocaleString()}`));
    console.log(report.vacuumed
        ? chalk.green(`  ✓ Database ${size(report.sizeBefore)} → ${size(report.sizeAfter)}\n`)
        : chalk.yellow(`  ○ File not shrunk: ${report.vacuumSkipped}\n`));
}
