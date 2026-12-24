/** Writing the hook files: a person's own config is merged into and never replaced, and the committed launcher goes with the hooks that run it. */
import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { hookCliVersion } from './hook-cli.js';
import type { GeneratedFile } from './hooks-types.js';
import { isRigourScript, mergeHooksInto, recordCreated, recordOriginal } from './install-record.js';
import { jsonText } from './json-file.js';
import { launcherScript, REPO_LAUNCHER } from './launcher.js';

/** The repository's launcher, committed with the hooks that run it: the installed Rigour of this version, else npx. */
export function repoLauncherFile(): GeneratedFile {
    return {
        path: REPO_LAUNCHER,
        content: launcherScript({ pin: hookCliVersion() }),
        executable: true,
        description: `Rigour's launcher: the committed hooks run Rigour ${hookCliVersion()} installed in the clone or on PATH, else through npx`,
    };
}

/**
 * Whether git ignores the committed launcher here. A team's .gitignore from before it existed ignores all of `.rigour/`:
 * Rigour's own block gets `!.rigour/bin/` (and a whole-directory `.rigour/` becomes `.rigour/*`, which git can re-include
 * from), so the launcher is committed with the hooks that run it.
 */
export function launcherIgnored(cwd: string): boolean {
    const ignored = () => spawnSync('git', ['check-ignore', '-q', REPO_LAUNCHER], { cwd }).status === 0;
    if (!ignored()) return false;
    const file = path.join(cwd, '.gitignore');
    if (!fs.existsSync(file)) return true;
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n').map(line => line.trim());
    if (!lines.includes('.rigour/') && !lines.includes('.rigour/*')) return true;
    if (!lines.includes('!.rigour/bin/')) fs.writeFileSync(file, `${text.replace(/^\.rigour\/$/m, '.rigour/*')}${text.endsWith('\n') ? '' : '\n'}!.rigour/bin/\n`);
    return ignored();
}

export function printDryRun(files: GeneratedFile[]): void {
    console.log(chalk.cyan('\nDry run — files that would be created:\n'));
    for (const file of files) {
        console.log(chalk.bold(`  ${file.path}`));
        console.log(chalk.dim(`    ${file.description}`));
        if (file.executable) {
            console.log(chalk.dim('    (executable)'));
        }
    }
    console.log('');
}

interface WriteOptions {
    /** Where the install record lives: the repository, or Rigour's home for a machine install. */
    recordRoot: string;
    quiet?: boolean;
}

/** What became of one file: `current` when it was as it should be already. */
type Outcome = 'written' | 'current' | 'skipped' | 'failed';

/**
 * A JSON config the person already has (their permissions, env, own hooks) is merged into, never replaced: Rigour's
 * earlier entries are swapped for the new ones, the rest is kept.
 */
function mergeConfig(file: GeneratedFile, target: string, { recordRoot, quiet }: WriteOptions): Outcome {
    try {
        const current = fs.readFileSync(target, 'utf-8');
        const next = jsonText(mergeHooksInto(JSON.parse(current), JSON.parse(file.content)), current);
        if (next.trimEnd() === current.trimEnd()) return 'current'; // a committed file stays untouched
        recordOriginal(recordRoot, file.path, current, next);
        fs.writeFileSync(target, next, 'utf-8');
        if (!quiet) console.log(`${chalk.green(`  MERGE ${file.path}`)}\n${chalk.dim(`         ${file.description} (your other settings kept)`)}`);
        return 'written';
    } catch (error) {
        console.error(chalk.yellow(`  SKIP ${file.path} (not valid JSON, so Rigour leaves it alone: ${error instanceof Error ? error.message : String(error)})`));
        return 'failed';
    }
}

/** A file that is Rigour's alone: a new config, the launcher, a hook script. */
function writeOwn(file: GeneratedFile, target: string, { recordRoot, quiet }: WriteOptions): Outcome {
    const exists = fs.existsSync(target);
    // A script of the person's own is never overwritten, --force or not. Rigour's own (Cline's hooks) is refreshed, as
    // a JSON config's Rigour entries are: setup moves its pinned version, and leaves it untouched when it is current.
    if (exists) {
        const current = fs.readFileSync(target, 'utf-8');
        if (!isRigourScript(current)) {
            console.log(chalk.yellow(`  SKIP ${file.path} (already exists and is not Rigour's, so Rigour leaves it alone)`));
            return 'skipped';
        }
        if (current === file.content) return 'current';
    }
    try {
        fs.ensureDirSync(path.dirname(target));
        // JSON ends with a newline, as a merge writes it, so a later setup changes nothing.
        const content = file.path.endsWith('.json') && !file.content.endsWith('\n') ? `${file.content}\n` : file.content;
        fs.writeFileSync(target, content, 'utf-8');
        recordCreated(recordRoot, file.path, content);
        if (file.executable) fs.chmodSync(target, 0o755);
        if (!quiet) console.log(`${chalk.green(`  ${exists ? 'UPDATE' : 'CREATE'} ${file.path}`)}\n${chalk.dim(`         ${file.description}`)}`);
        return 'written';
    } catch (error) {
        const reason = (error as NodeJS.ErrnoException)?.code === 'ENOTDIR'
            ? 'a parent path is a file; keep the existing config and configure this tool manually'
            : error instanceof Error ? error.message : String(error);
        console.error(chalk.yellow(`  SKIP ${file.path} (${reason})`));
        return 'failed';
    }
}

/** `place`: where a file goes by the path Rigour names it with (the repository, or each agent's own home). */
export function writeHookFiles(files: GeneratedFile[], place: (rel: string) => string, options: WriteOptions): { written: number; skipped: number; failedPaths: Set<string> } {
    const outcomes = files.map(file => {
        const target = place(file.path);
        return file.path.endsWith('.json') && fs.existsSync(target) ? mergeConfig(file, target, options) : writeOwn(file, target, options);
    });
    const count = (wanted: Outcome) => outcomes.filter(outcome => outcome === wanted).length;
    return { written: count('written'), skipped: count('skipped'), failedPaths: new Set(files.filter((_, i) => outcomes[i] === 'failed').map(file => file.path)) };
}
