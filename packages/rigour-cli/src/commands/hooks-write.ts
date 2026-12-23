/** Writing the hook files: a person's own config is merged into and never replaced, and the committed launcher goes with the hooks that run it. */
import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { hookCliVersion } from './hook-cli.js';
import type { GeneratedFile } from './hooks-types.js';
import { isRigourScript, mergeHooksInto, recordCreated } from './install-record.js';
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

/** `recordRoot`: where the install record lives (the repository, or Rigour's home for a machine install). */
export async function writeHookFiles(
    cwd: string, files: GeneratedFile[], force: boolean, recordRoot = cwd, quiet = false
): Promise<{ written: number; skipped: number; failedPaths: Set<string> }> {
    let written = 0;
    let skipped = 0;
    const failedPaths = new Set<string>();

    for (const file of files) {
        const fullPath = path.join(cwd, file.path);
        const exists = await fs.pathExists(fullPath);
        const isConfig = file.path.endsWith('.json');

        // A JSON config the person already has (their permissions, env, own hooks) is merged into,
        // never replaced: Rigour's earlier entries are swapped for the new ones, the rest is kept.
        if (exists && isConfig) {
            try {
                const current = await fs.readFile(fullPath, 'utf-8');
                const next = jsonText(mergeHooksInto(JSON.parse(current), JSON.parse(file.content)), current);
                if (next.trimEnd() === current.trimEnd()) continue; // already as it should be: a committed file stays untouched
                await fs.writeFile(fullPath, next, 'utf-8');
                if (!quiet) {
                    console.log(chalk.green(`  MERGE ${file.path}`));
                    console.log(chalk.dim(`         ${file.description} (your other settings kept)`));
                }
                written++;
            } catch (error) {
                console.error(chalk.yellow(`  SKIP ${file.path} (not valid JSON, so Rigour leaves it alone: ${error instanceof Error ? error.message : String(error)})`));
                failedPaths.add(file.path);
            }
            continue;
        }
        // A script of the person's own is never overwritten, --force or not. Rigour's own (Cline's hooks) is refreshed, as
        // a JSON config's Rigour entries are: setup moves its pinned version, and leaves it untouched when it is current.
        if (exists) {
            const current = await fs.readFile(fullPath, 'utf-8');
            if (!isRigourScript(current)) {
                console.log(chalk.yellow(`  SKIP ${file.path} (already exists and is not Rigour's, so Rigour leaves it alone)`));
                skipped++;
                continue;
            }
            if (current === file.content) continue;
        }

        try {
            await fs.ensureDir(path.dirname(fullPath));
            // JSON ends with a newline, as the merge above writes it, so a later setup changes nothing.
            const content = isConfig && !file.content.endsWith('\n') ? `${file.content}\n` : file.content;
            await fs.writeFile(fullPath, content, 'utf-8');
            recordCreated(recordRoot, file.path, content);

            if (file.executable) {
                await fs.chmod(fullPath, 0o755);
            }

            if (!quiet) {
                console.log(chalk.green(`  ${exists ? 'UPDATE' : 'CREATE'} ${file.path}`));
                console.log(chalk.dim(`         ${file.description}`));
            }
            written++;
        } catch (error) {
            const code = error instanceof Error && 'code' in error
                ? String((error as NodeJS.ErrnoException).code)
                : 'UNKNOWN';
            const reason = code === 'ENOTDIR'
                ? 'a parent path is a file; keep the existing config and configure this tool manually'
                : error instanceof Error ? error.message : String(error);
            console.error(chalk.yellow(`  SKIP ${file.path} (${reason})`));
            failedPaths.add(file.path);
        }
    }

    return { written, skipped, failedPaths };
}
