/**
 * The local embedding library, installed once per machine into Rigour's home (core
 * pattern-index/semantic-runtime.ts), so recall and "is there already a helper for this?" work by
 * meaning. `rigour setup` installs it when a person at a terminal says yes, or when asked by name
 * (`--semantic`); never without one of those, and never after the person said no (`--no-semantic`,
 * or no at the question), which is kept in settings.json for every later setup. Nothing else ever
 * installs it, so a hook or an MCP call never waits on a download.
 */
import { confirm } from '@inquirer/prompts';
import chalk from 'chalk';
import { execa } from 'execa';
import fs from 'fs';
import path from 'path';
import { loadSettings, locateTransformers, saveSettings, pruneSemanticRuntime, RETIRED_TRANSFORMERS_PACKAGE, retiredSemanticRuntimeInstalled, SEMANTIC_INSTALL_ENV, semanticRuntimeDir, TRANSFORMERS_SPEC } from '@rigour-labs/core';

/** What the library takes on disk, with room to spare for npm's own cache while it installs. */
const NEEDED_BYTES = 1024 ** 3;
const INSTALL_TIMEOUT_MS = 10 * 60_000;

type SemanticInstall = { state: 'present'; where: string } | { state: 'installed'; where: string } | { state: 'skipped' | 'failed'; reason: string };

async function ensureSemanticRuntime(): Promise<SemanticInstall> {
    const found = locateTransformers();
    if (found) return { state: 'present', where: found };
    const dir = semanticRuntimeDir();
    fs.mkdirSync(dir, { recursive: true });
    const free = freeBytes(dir);
    if (free !== undefined && free < NEEDED_BYTES) return { state: 'skipped', reason: `only ${Math.round(free / 1024 ** 2)} MB free; it needs about 1 GB while installing` };
    if (!fs.existsSync(path.join(dir, 'package.json'))) fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "rigour-semantic-runtime", "private": true }\n');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = await execa(npm, ['install', '--no-audit', '--no-fund', '--omit=dev', TRANSFORMERS_SPEC], { cwd: dir, env: SEMANTIC_INSTALL_ENV, reject: false, timeout: INSTALL_TIMEOUT_MS });
    if (result.exitCode !== 0) return { state: 'failed', reason: String(result.stderr || result.stdout || `npm exited ${result.exitCode}`).trim().split('\n').slice(-3).join(' ') };
    const where = locateTransformers();
    if (!where) return { state: 'failed', reason: `npm finished, but ${TRANSFORMERS_SPEC} does not resolve from ${dir}` };
    // The copy an earlier setup installed is never loaded again, nor are other platforms' runtimes: free their space.
    // A failure here costs only disk.
    if (retiredSemanticRuntimeInstalled()) await execa(npm, ['uninstall', '--no-audit', '--no-fund', RETIRED_TRANSFORMERS_PACKAGE], { cwd: dir, env: SEMANTIC_INSTALL_ENV, reject: false, timeout: INSTALL_TIMEOUT_MS });
    try {
        pruneSemanticRuntime(dir);
    } catch {
        // left in place
    }
    return { state: 'installed', where };
}

function freeBytes(dir: string): number | undefined {
    try {
        const stats = fs.statfsSync(dir);
        return Number(stats.bavail) * Number(stats.bsize);
    } catch {
        return undefined;
    }
}

/** What semantic search takes on disk, as measured per platform after setup's pruning (semantic-runtime.ts). */
const SIZE = 'about 250 MB on Linux, 280 MB on macOS';

/** A person at a terminal, not a script, a pipe or CI. */
function interactive(): boolean {
    return !!process.stdin.isTTY && !!process.stdout.isTTY && !process.env.CI;
}

/** The person's answer, kept for every later setup on this machine: `false` once they said no. */
function rememberChoice(choice: boolean): void {
    const settings = loadSettings();
    if (choice ? settings.semantic === undefined : settings.semantic === false) return;
    if (choice) delete settings.semantic;
    else settings.semantic = false;
    saveSettings(settings);
}

/**
 * The setup step, as a person reads it. `choice`: `--semantic` (true) installs without asking, `--no-semantic` (false)
 * skips and is remembered; unset, an earlier no is kept, a person at a terminal is asked, and anything else (a script,
 * an agent, CI) downloads nothing and says how to install it.
 */
export async function setupSemantic(cwd: string, choice?: boolean): Promise<void> {
    if (choice === false) {
        rememberChoice(false);
        if (!locateTransformers()) console.log(chalk.dim('Semantic search is off, as you chose. `rigour setup --semantic` installs it.'));
        return;
    }
    if (locateTransformers()) {
        console.log(chalk.green('✔ Semantic search is on (local embeddings)'));
        return;
    }
    if (choice === undefined) {
        if (loadSettings().semantic === false) {
            console.log(chalk.dim('Semantic search is off, as you chose earlier. `rigour setup --semantic` installs it.'));
            return;
        }
        if (!interactive()) {
            console.log(chalk.yellow(`Semantic search is not installed: there is no terminal to ask before a download of ${SIZE}. \`rigour setup --semantic\` installs it; recall and pattern matching use keywords until then.`));
            return;
        }
        if (!await confirm({ message: `Install semantic search? ${SIZE}, once for every Rigour version on this machine. It lets recall and "is there already a helper for this?" work by meaning.`, default: true })) {
            rememberChoice(false);
            console.log(chalk.yellow('Semantic search is off. Recall and pattern matching use keywords until `rigour setup --semantic` installs it.'));
            return;
        }
    }
    rememberChoice(true);
    console.log(chalk.dim(`Installing semantic search: ${SIZE}, once for every Rigour version on this machine (skip with --no-semantic)...`));
    const result = await ensureSemanticRuntime();
    if (result.state === 'installed' || result.state === 'present') console.log(chalk.green('✔ Semantic search is on (local embeddings)'));
    else console.log(chalk.yellow(`Semantic search is off (${result.reason}). Recall and pattern matching use keywords until \`rigour setup --semantic\` runs again.`));
}

/** The doctor line. */
export function semanticStatusLine(cwd: string): string {
    const where = locateTransformers();
    return where
        ? chalk.green(`  ✓ Semantic search: on (${where.includes(semanticRuntimeDir()) ? "Rigour's shared copy" : 'installed with Rigour'})`)
        : chalk.yellow(retiredSemanticRuntimeInstalled()
            ? `  ⚠ Semantic search: off. It moved to ${TRANSFORMERS_SPEC}; existing indexes keep working. Run: rigour setup --semantic`
            : '  ⚠ Semantic search: off. Recall and pattern matching use keywords, which find far less. Run: rigour setup --semantic');
}
