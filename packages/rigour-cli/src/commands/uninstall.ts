/**
 * `rigour uninstall`: take Rigour back out of a repository, and only Rigour.
 *
 * - Agent configs (`.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.windsurf/hooks.json`, `.devin/hooks.json`, the MCP
 *   files): Rigour's hook entries and its `rigour` MCP server are removed; every other setting and
 *   the person's own hooks stay. A config Rigour created and that is now empty is deleted.
 * - Files Rigour created (instructions such as CLAUDE.md when there was none, Cline hook scripts,
 *   empty required docs): deleted if nobody has edited them since (`.rigour/installed.json`
 *   holds the hash of what was written); an edited one is kept and named.
 * - Git's pre-push hook: Rigour's own hook is deleted; the lines it appended to another tool's
 *   hook are removed. A hooks directory outside the repository is named, never written.
 * - A personal install's switch inside the git directory (personal.ts).
 * - `rigour.yml` (the team's settings), `.rigour/` (dismissals, the backtest ledger, learned rules, local state),
 *   Rigour's .gitignore lines and its state in the git directory (`.git/rigour*`: review verdicts, threads, the push
 *   log) are kept unless `--all`, and named as kept.
 * - `--machine`: also every other repository a personal setup switched on here (its switch and pre-push hook, from the
 *   list setup keeps in Rigour's home), the user-level hooks and MCP server every agent has, the shared semantic search
 *   runtime and what Rigour's home holds for the install. With `--all` too, Rigour's whole home. Without `--machine`
 *   the machine hooks stay, silent in every repository not switched on.
 * `--dry-run` says what would happen, and what would be kept, and changes nothing.
 */
import chalk from 'chalk';
import fs from 'fs';
import path from 'path';
import { removeCodexMcp } from './codex-config.js';
import { APPENDED_COMMENT, isRigourHookScript, pushHookTarget } from './hooks-git.js';
import { disableHere, enabledHere, forgetRepository, gitTop, recordedRepositories, uninstallMachine } from './personal.js';
import { gitCommonDir } from '../enabled-marker.js';
import { setReportOnlyHere } from './report-only.js';
import { configWithoutRigour, isRigourScript, readInstallRecord, unchangedSinceInstall } from './install-record.js';
import { GITIGNORE_PATTERNS } from './init.js';

const CONFIGS = ['.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json', '.windsurf/hooks.json', '.devin/hooks.json', '.cursor/mcp.json', '.mcp.json'];
/** Codex's project settings, where a team's MCP servers are. */
const CODEX_CONFIG = '.codex/config.toml';
/** Files Rigour may have written without a record (an install older than the record): known by their content. */
const KNOWN_SCRIPTS = ['.clinerules/hooks/PostToolUse', '.clinerules/hooks/PreToolUse'];
// What setup adds, and the older single `.rigour/` line.
const GITIGNORE_LINES = new Set([...GITIGNORE_PATTERNS, '.rigour/']);

export interface UninstallOptions { all?: boolean; dryRun?: boolean; machine?: boolean }

export interface UninstallReport {
    /** Each change, as `<action> <path>`. */
    changes: string[];
    /** Files kept on purpose, with why. */
    kept: string[];
}

export function uninstall(cwd: string, options: UninstallOptions = {}): UninstallReport {
    const report: UninstallReport = { changes: [], kept: [] };
    const act = (change: string, run: () => void) => {
        if (!options.dryRun) run();
        report.changes.push(change);
    };
    const record = readInstallRecord(cwd);

    for (const rel of CONFIGS) {
        const file = path.join(cwd, rel);
        if (!fs.existsSync(file)) continue;
        let without: ReturnType<typeof configWithoutRigour>;
        try {
            without = configWithoutRigour(record, rel, fs.readFileSync(file, 'utf8'));
        } catch {
            report.kept.push(`${rel}: not valid JSON, left alone`);
            continue;
        }
        if (without?.deletes) act(`delete ${rel}`, () => fs.unlinkSync(file));
        else if (without) { const { text } = without; act(`remove Rigour entries from ${rel}`, () => fs.writeFileSync(file, text)); }
    }
    const codex = removeCodexMcp(path.join(cwd, CODEX_CONFIG), CODEX_CONFIG in record.created);
    if (codex) act(codex.deletes ? `delete ${CODEX_CONFIG}` : `remove Rigour's MCP server from ${CODEX_CONFIG}`, codex.run);

    for (const [rel] of Object.entries(record.created)) {
        if (CONFIGS.includes(rel) || rel === CODEX_CONFIG) continue;
        const file = path.join(cwd, rel);
        if (!fs.existsSync(file)) continue;
        if (unchangedSinceInstall(record, rel, fs.readFileSync(file, 'utf8'))) act(`delete ${rel}`, () => fs.unlinkSync(file));
        else report.kept.push(`${rel}: edited since Rigour created it`);
    }
    for (const rel of KNOWN_SCRIPTS) {
        const file = path.join(cwd, rel);
        if (rel in record.created || !fs.existsSync(file)) continue;
        if (isRigourScript(fs.readFileSync(file, 'utf8'))) act(`delete ${rel}`, () => fs.unlinkSync(file));
    }

    gitHook(cwd, act, report);
    // A personal install: the switch inside the git directory (and its exclude line, with .rigour/ itself).
    if (enabledHere(cwd)) act('switch Rigour off for this repository (personal install)', () => { disableHere(cwd, !!options.all); setReportOnlyHere(cwd, false); });
    if (options.all && excludes(cwd)) act('remove .rigour/ from .git/info/exclude', () => disableHere(cwd, true));
    const here = gitTop(cwd);
    if (here && !options.dryRun) forgetRepository(here);
    if (options.machine) {
        // Every other repository a personal setup switched on: left as it was, each would fail or nag on its next push.
        for (const other of recordedRepositories().filter(top => top !== here)) otherRepository(other, act, report, !!options.dryRun);
        const machine = uninstallMachine(!!options.dryRun, !!options.all);
        report.changes.push(...machine.changes);
        report.kept.push(...machine.kept);
    }

    if (options.all) {
        if (fs.existsSync(path.join(cwd, 'rigour.yml'))) act('delete rigour.yml', () => fs.unlinkSync(path.join(cwd, 'rigour.yml')));
        if (fs.existsSync(path.join(cwd, '.rigour'))) act('delete .rigour/', () => fs.rmSync(path.join(cwd, '.rigour'), { recursive: true, force: true }));
        gitignore(cwd, act);
        for (const entry of gitState(cwd)) act(`delete .git/${entry.name}${entry.dir ? '/' : ''}`, () => fs.rmSync(entry.path, { recursive: true, force: true }));
    } else {
        if (fs.existsSync(path.join(cwd, 'rigour.yml'))) report.kept.push("rigour.yml: the team's settings (--all removes it)");
        if (fs.existsSync(path.join(cwd, '.rigour'))) report.kept.push('.rigour/: dismissals, the backtest ledger, learned rules and local state (--all removes it)');
        if (gitignoreLines(cwd).changed) report.kept.push(".gitignore: Rigour's lines (--all removes them)");
        const state = gitState(cwd);
        if (state.length) report.kept.push(`${state.map(entry => `.git/${entry.name}${entry.dir ? '/' : ''}`).join(', ')}: review verdicts, threads and logs in the git directory (--all removes them)`);
    }

    if (!options.dryRun) removeEmptyDirs(cwd, report.changes);
    return report;
}

function gitHook(cwd: string, act: (change: string, run: () => void) => void, report: UninstallReport): void {
    // Where the gate was put (hooks-git.ts): git's hook, or the tracked script a tool such as husky runs.
    const target = pushHookTarget(cwd);
    if (!target || !fs.existsSync(target.file)) return;
    const file = target.file;
    const text = fs.readFileSync(file, 'utf8');
    if (!/hooks push --git/.test(text)) return;
    if (target.managed === 'outside') {
        report.kept.push(`${file}: managed outside this repository; remove its Rigour line yourself`);
        return;
    }
    const lines = text.split('\n');
    // Rigour's own script (its header first), npx's start-up check included, or one whose every line is the gate.
    const own = isRigourHookScript(text) || lines.filter(line => line.trim() && !line.startsWith('#!') && !line.startsWith('#')).every(line => /hooks push --git/.test(line));
    if (own) {
        act(`delete the git pre-push hook (${path.relative(cwd, file)})`, () => fs.unlinkSync(file));
        return;
    }
    const kept = lines.filter(line => line !== APPENDED_COMMENT && !(/hooks push --git/.test(line) && /rigour/i.test(line)));
    // The blank line Rigour put before its comment goes with it.
    const cleaned = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n');
    act(`remove Rigour's lines from the git pre-push hook (${path.relative(cwd, file)})`, () => fs.writeFileSync(file, cleaned));
}

/** The .gitignore without Rigour's lines (its block and the older single `.rigour/` line), and whether that changes it. */
function gitignoreLines(cwd: string): { changed: boolean; text: string } {
    const file = path.join(cwd, '.gitignore');
    if (!fs.existsSync(file)) return { changed: false, text: '' };
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const kept = lines.filter(line => !GITIGNORE_LINES.has(line.trim()) && !/^# Rigour Artifacts/.test(line.trim()));
    // The blank line Rigour put before its block goes with it.
    return { changed: kept.length !== lines.length, text: kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n') };
}

function gitignore(cwd: string, act: (change: string, run: () => void) => void): void {
    const { changed, text } = gitignoreLines(cwd);
    if (changed) act('remove Rigour\'s lines from .gitignore', () => fs.writeFileSync(path.join(cwd, '.gitignore'), text));
}

/** Whether the git directory's exclude file holds the `.rigour/` line a personal setup adds. */
function excludes(cwd: string): boolean {
    const common = gitCommonDir(cwd);
    if (!common) return false;
    try {
        return fs.readFileSync(path.join(common, 'info', 'exclude'), 'utf8').split('\n').some(line => line.trim() === '.rigour/');
    } catch {
        return false;
    }
}

/** Rigour's state in the git directory: `rigour/` (threads, caches, the push log), `rigour-reviewer/`, `rigour-backtest/`. */
function gitState(cwd: string): Array<{ name: string; path: string; dir: boolean }> {
    const common = gitCommonDir(cwd);
    if (!common || !fs.existsSync(common)) return [];
    // The switches (rigour-enabled, rigour-report-only) are taken out above with the install, not as state.
    return fs.readdirSync(common, { withFileTypes: true })
        .filter(entry => /^rigour(?:$|-)/.test(entry.name) && !['rigour-enabled', 'rigour-report-only'].includes(entry.name))
        .map(entry => ({ name: entry.name, path: path.join(common, entry.name), dir: entry.isDirectory() }));
}

/**
 * Another repository a personal setup switched on (`--machine`): its switch, its report-only switch and Rigour's
 * pre-push hook. Its .rigour/ and state stay, as they would with a plain uninstall there. One that moved or was
 * deleted is named.
 */
function otherRepository(top: string, act: (change: string, run: () => void) => void, report: UninstallReport, dryRun: boolean): void {
    if (!fs.existsSync(top) || !gitCommonDir(top)) {
        report.kept.push(`${top}: no longer a repository there; nothing to take out`);
    } else {
        gitHook(top, (change, run) => act(`${top}: ${change}`, run), report);
        if (enabledHere(top)) act(`${top}: switch Rigour off (personal install)`, () => { disableHere(top, false); setReportOnlyHere(top, false); });
    }
    if (!dryRun) forgetRepository(top);
}

/** Folders Rigour's files left empty (`.clinerules/hooks`, `.cursor/rules`, `.gemini`), innermost first. */
function removeEmptyDirs(cwd: string, changes: string[]): void {
    const dirs = new Set<string>();
    for (const change of changes) {
        const rel = change.replace(/^delete /, '');
        if (rel === change || rel.endsWith('/') || rel.startsWith('the git')) continue;
        for (let dir = path.dirname(rel); dir !== '.' && dir !== ''; dir = path.dirname(dir)) dirs.add(dir);
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
        const full = path.join(cwd, dir);
        try {
            if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
        } catch {
            // already gone, or not ours
        }
    }
}


export function uninstallCommand(cwd: string, options: UninstallOptions): number {
    const report = uninstall(cwd, options);
    const verb = options.dryRun ? 'Would' : 'Did';
    if (report.changes.length === 0) console.log(chalk.dim('Nothing of Rigour\'s to remove here.'));
    for (const change of report.changes) console.log(`  ${chalk.green(options.dryRun ? '•' : '✔')} ${change}`);
    for (const kept of report.kept) console.log(chalk.dim(`  kept ${kept}`));
    if (report.changes.length) console.log(chalk.dim(`\n${verb} ${report.changes.length} change(s).${options.dryRun ? ' Run without --dry-run to apply.' : ''}`));
    return 0;
}
