/**
 * `rigour hooks init`: each agent's hook configuration, for the agents the repository shows signs of
 * (or --tool), and git's pre-push hook.
 *
 *   - Claude Code: .claude/settings.json (after an edit, before "done", before a push, DLP)
 *   - Cursor: .cursor/hooks.json (after an edit, before "done", DLP)
 *   - Cline: .clinerules/hooks/ (after an edit, DLP)
 *   - Windsurf (Devin Desktop): .devin/hooks.json when it defines hooks, else .windsurf/hooks.json (after a write, DLP)
 */

import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { randomUUID } from 'crypto';
import { fileBriefingContext } from './brief.js';
import {
    allowLastDLPBlock,
    appendTaskEvent,
    createDLPAuditEntry,
    formatDLPAlert,
    generateDLPHookFiles,
    recordInteractionEvidence,
    countUsage,
    scanInputForCredentials,
    updateAutomaticIndexForFiles,
    writeDLPBlockManifest,
    DLP_TOOL_MATCHER,
    STOP_MAX_ATTEMPTS,
    recordHookPayload,
    recordSessionBaseline,
    recordAgentWrites,
    recordAfterAgentCommit,
    captureEditOf,
    loadCountedConfig,
    looserNotes,
} from '@rigour-labs/core';
import type { HookCheckerResult } from '@rigour-labs/core';
import { localStatePath, rigourUserDir } from '@rigour-labs/core';
import { checkRepositories, foreignShellWrites, recordEditCatches } from './hooks-check-repos.js';
import { PUSH_HOOK_TIMEOUT_S } from './hook-timeouts.js';
import { assertOwnRepository, hookProfileConflict } from '@rigour-labs/core/profile';
import { describePushGate, installGitPushHook } from './hooks-git.js';
import { cliCommandLine, hookCliVersion, localCli, npxCli, repoCli, type CliCommand } from './hook-cli.js';
import { launcherScript, REPO_LAUNCHER } from './launcher.js';
import { spawnSync } from 'child_process';
import { isRigourScript, mergeHooksInto, recordCreated } from './install-record.js';
import { agentHome, asUserLevel, installedAgents } from './personal.js';
import { hookStdin } from './hook-input.js';
import { jsonText } from './json-file.js';
import { loadHookConfig } from './hooks-stop.js';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';
import { filesWrittenSince, toolCallId } from './shell-writes.js';
import { isCommit, repositoryOf } from './hooks-push.js';
import { DEVIN_HOOKS, WINDSURF_HOOKS, removeFromLegacy, windsurfHooksPath } from './windsurf-hooks.js';

type HookTool = 'claude' | 'cursor' | 'cline' | 'windsurf';

export interface HooksOptions {
    tool?: string;
    dryRun?: boolean;
    force?: boolean;
    block?: boolean;
    /** Also generate DLP pre-input warning hooks */
    dlp?: boolean;
    /** Also brief the agent from its first prompt (Claude Code's UserPromptSubmit). Off unless asked. */
    brief?: boolean;
    /** Warnings and the push gate's line only: `rigour setup --team` says itself what it wrote. */
    quiet?: boolean;
}

export interface HooksCheckOptions {
    files?: string;
    stdin?: boolean;
    block?: boolean;
    timeout?: string;
    /** Run in DLP mode: scan text for credentials instead of checking files */
    mode?: 'check' | 'dlp';
    /** Agent name for audit trail (DLP mode) */
    agent?: string;
    /** Record last DLP warning detections as learned false positives (hook feedback) */
    dlpAllowLast?: boolean;
    /** DLP mode before an edit: also give the team's word on the file, the first time the session edits it (one process for both). */
    brief?: boolean;
}

interface GeneratedFile {
    path: string;
    content: string;
    executable?: boolean;
    description: string;
}

interface CheckerCommandSpec {
    command: string;
    args: string[];
}

// ── Studio event logging ─────────────────────────────────────────────

const MAX_EVENT_LOG_LINES = 2000;

async function logStudioEvent(cwd: string, event: Record<string, unknown>): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    try {
        const eventsPath = localStatePath(cwd, 'events.jsonl');
        await fs.ensureDir(path.dirname(eventsPath));
        const logEntry = JSON.stringify({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            ...event,
        }) + '\n';
        await fs.appendFile(eventsPath, logEntry);

        // Rotate: keep last MAX_EVENT_LOG_LINES entries to prevent unbounded growth
        await rotateEventLog(eventsPath);
    } catch {
        // Silent fail
    }
}

async function rotateEventLog(eventsPath: string): Promise<void> {
    try {
        const stat = await fs.stat(eventsPath);
        // Only check rotation when file exceeds ~500KB (avoids reading on every append)
        if (stat.size < 512 * 1024) return;

        const content = await fs.readFile(eventsPath, 'utf-8');
        const lines = content.trim().split('\n');
        if (lines.length > MAX_EVENT_LOG_LINES) {
            const trimmed = lines.slice(-MAX_EVENT_LOG_LINES).join('\n') + '\n';
            await fs.writeFile(eventsPath, trimmed);
        }
    } catch {
        // Silent fail — rotation is best-effort
    }
}

// ── Tool detection ───────────────────────────────────────────────────

const TOOL_MARKERS: Record<HookTool, string[]> = {
    claude: ['CLAUDE.md', '.claude'],
    cursor: ['.cursor', '.cursorrules'],
    cline: ['.clinerules'],
    windsurf: ['.windsurfrules', '.windsurf', DEVIN_HOOKS],
};

function detectTools(cwd: string): HookTool[] {
    const detected: HookTool[] = [];
    for (const [tool, markers] of Object.entries(TOOL_MARKERS) as [HookTool, string[]][]) {
        for (const marker of markers) {
            if (fs.existsSync(path.join(cwd, marker))) {
                detected.push(tool);
                break;
            }
        }
    }
    return detected;
}

/** `hooks check` run by `cli`: the repository's committed launcher (a committed hook) unless told otherwise (hook-cli.ts). */
function resolveCheckerCommand(cli: CliCommand = repoCli()): CheckerCommandSpec {
    return { command: cli.command, args: [...cli.args, 'hooks', 'check'] };
}

/**
 * This CLI, pinned to its version, through npx (`npx --yes @rigour-labs/cli@6.6.6`): the line a personal install gives
 * for a tracked script it does not write, which runs on every clone without the repository's launcher.
 */
export function pinnedCliCommand(): string {
    return cliCommandLine(npxCli());
}

/** How a hook a team commits runs Rigour: the repository's committed launcher (launcher.ts). */
function repoCliCommand(): string {
    return cliCommandLine(repoCli());
}

/** The repository's launcher, committed with the hooks that run it: the installed Rigour of this version, else npx. */
function repoLauncherFile(): GeneratedFile {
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
function launcherIgnored(cwd: string): boolean {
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

/** This CLI as a hook only this machine reads runs it: the installed one setup ran from (or `repo`'s own), else npx. */
export function localCliCommand(repo?: string): string {
    return cliCommandLine(localCli(repo));
}

/** The stop hook: same pinned CLI, `hooks stop` instead of `hooks check`. */
function stopHookCommand(checker: CheckerCommandSpec, tool: 'claude' | 'cursor'): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), 'stop'] : [...checker.args, 'stop'];
    return checkerToShellCommand({ command: checker.command, args: [...args, '--tool', tool] });
}

/** A briefing hook: the checker command with `brief` (or `brief-file`) in place of `check`. */
function briefHookCommand(checker: CheckerCommandSpec, command: 'brief' | 'brief-file' = 'brief'): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), command] : [...checker.args, command];
    return checkerToShellCommand({ command: checker.command, args });
}

/** Seconds Claude Code waits for the briefing: it reads local files only. */
const BRIEF_HOOK_TIMEOUT_S = 20;

/** Seconds Claude Code waits for the stop review before letting the agent stop. */
const STOP_HOOK_TIMEOUT_S = 120;

/** The push gate: same pinned CLI, `hooks push`. */
function pushHookCommand(checker: CheckerCommandSpec): string {
    const args = checker.args[checker.args.length - 1] === 'check' ? [...checker.args.slice(0, -1), 'push'] : [...checker.args, 'push'];
    // A plain command, which bash, PowerShell and cmd all run: the CLI passes every non-push command through itself.
    return checkerToShellCommand({ command: checker.command, args: [...args, '--stdin'] });
}

function checkerToShellCommand(spec: CheckerCommandSpec): string {
    return cliCommandLine(spec);
}

// ── Tool resolution (from --tool flag or auto-detect) ────────────────

const ALL_TOOLS: HookTool[] = ['claude', 'cursor', 'cline', 'windsurf'];

function resolveTools(cwd: string, toolFlag?: string, quiet = false): HookTool[] {
    if (toolFlag === 'all') {
        return ALL_TOOLS;
    }
    if (toolFlag) {
        const requested = toolFlag.split(',').map(t => t.trim().toLowerCase()) as HookTool[];
        const valid = requested.filter(t => ALL_TOOLS.includes(t));
        if (valid.length === 0) {
            console.error(chalk.red(`Unknown tool: ${toolFlag}. Valid: claude, cursor, cline, windsurf, all`));
            process.exit(1);
        }
        return valid;
    }

    // Auto-detect
    const detected = detectTools(cwd);
    if (detected.length === 0) {
        console.log(chalk.yellow('No AI coding tools detected. Defaulting to Claude Code.'));
        console.log(chalk.dim('  Use --tool <name> to specify: claude, cursor, cline, windsurf, all\n'));
        return ['claude'];
    }

    if (!quiet) console.log(chalk.green(`Detected tools: ${detected.join(', ')}`));
    return detected;
}

// ── Per-tool hook generators ─────────────────────────────────────────

function generateClaudeHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true, brief: boolean = false): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hooks: Record<string, unknown[]> = {
        // Every write is checked, whichever tool made it: a shell command's writes too (shell-writes.ts).
        PostToolUse: [{
            matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash",
            hooks: [{
                type: "command" as const,
                command: `${checkerCommand} --stdin${blockFlag}`,
            }]
        }],
    };

    // Before the agent finishes: review the branch against main (rigour hooks stop).
    hooks.Stop = [{
        hooks: [{ type: "command" as const, command: stopHookCommand(checker, 'claude'), timeout: STOP_HOOK_TIMEOUT_S }],
    }];

    // Before an agent's git push: the branch must pass the review, the project's tools and the reviewer.
    const preToolUse: unknown[] = [{
        matcher: "Bash",
        hooks: [{ type: "command" as const, command: pushHookCommand(checker), timeout: PUSH_HOOK_TIMEOUT_S }],
    }];
    // DLP: credentials in what the agent writes or runs, before it does; reads are recorded for observed context savings.
    // Not every tool: each match starts a process, so a search, a web fetch or an MCP call is not scanned.
    if (dlp) {
        preToolUse.push({
            matcher: DLP_TOOL_MATCHER,
            hooks: [{
                type: "command" as const,
                // With --brief, the same process also briefs on a file's first edit: no second process before each edit.
                command: `${checkerCommand} --mode dlp --stdin${brief ? ' --brief' : ''}`,
            }]
        });
    }
    hooks.PreToolUse = preToolUse;

    // Opt-in: the team's briefing for the task, once per session, from the session's first prompt (rigour hooks brief),
    // and the team's word on each file the first time the session edits it (rigour hooks brief-file).
    if (brief) {
        hooks.UserPromptSubmit = [{ hooks: [{ type: "command" as const, command: briefHookCommand(checker), timeout: BRIEF_HOOK_TIMEOUT_S }] }];
        // The DLP hook already runs before every tool and briefs too; without it, an edit hook of its own.
        if (!dlp) preToolUse.push({ matcher: "Write|Edit|MultiEdit", hooks: [{ type: "command" as const, command: briefHookCommand(checker, 'brief-file'), timeout: BRIEF_HOOK_TIMEOUT_S }] });
    }

    const settings = { hooks };

    return [{
        path: '.claude/settings.json',
        content: jsonText(settings),
        description: dlp
            ? 'Claude Code hooks — PostToolUse quality checks, Stop review before done, push gate, PreToolUse DLP credential warnings'
            : 'Claude Code hooks — PostToolUse quality checks, Stop review before done, push gate',
    }];
}

function generateCursorHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hookEntries: Record<string, unknown[]> = {
        afterFileEdit: [{ command: `${checkerCommand} --stdin${blockFlag}` }],
        stop: [{ command: stopHookCommand(checker, 'cursor'), loop_limit: STOP_MAX_ATTEMPTS }],
    };
    if (dlp) {
        hookEntries.beforeSubmitPrompt = [{ command: `${checkerCommand} --mode dlp --stdin` }];
    }
    const hooks = { version: 1, hooks: hookEntries };

    return [{
        path: '.cursor/hooks.json',
        content: jsonText(hooks),
        description: dlp
            ? 'Cursor hooks — afterFileEdit quality checks, stop review before done, beforeSubmitPrompt DLP warnings'
            : 'Cursor hooks — afterFileEdit quality checks, stop review before done',
    }];
}

function generateClineHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const files: GeneratedFile[] = [{
        path: '.clinerules/hooks/PostToolUse',
        content: buildClineScript(checker, block),
        executable: true,
        description: 'Cline PostToolUse executable hook — quality checks after file writes',
    }];

    if (dlp) {
        files.push({
            path: '.clinerules/hooks/PreToolUse',
            content: buildClineDLPScript(checker),
            executable: true,
            description: 'Cline PreToolUse DLP hook — credential warnings before agent execution',
        });
    }

    return files;
}

function buildClineScript(checker: CheckerCommandSpec, block: boolean): string {
    const blockArgLiteral = block ? `, '--block'` : '';
    return `#!/usr/bin/env node
/**
 * Cline PostToolUse hook for Rigour.
 * Receives JSON on stdin with { toolName, toolInput }.
 */
const WRITE_TOOLS = ['write_to_file', 'replace_in_file'];

let data = '';
process.stdin.on('data', chunk => { data += chunk; });
process.stdin.on('end', async () => {
    try {
        const payload = JSON.parse(data);
        if (!WRITE_TOOLS.includes(payload.toolName)) {
            process.stdout.write(JSON.stringify({}));
            return;
        }
        const filePath = payload.toolInput?.path || payload.toolInput?.file_path;
        if (!filePath) {
            process.stdout.write(JSON.stringify({}));
            return;
        }

        const { spawnSync } = require('child_process');
        const command = ${JSON.stringify(checker.command)};
        const baseArgs = ${JSON.stringify(checker.args)};
        const proc = spawnSync(
            command,
            [...baseArgs, '--files', filePath${blockArgLiteral}],
            { encoding: 'utf-8', timeout: 5000 }
        );
        if (proc.error) {
            throw proc.error;
        }
        const raw = (proc.stdout || '').trim();
        if (!raw) {
            throw new Error(proc.stderr || 'Rigour hook checker returned no output');
        }
        const result = JSON.parse(raw);
        if (result.status === 'fail') {
            const msgs = result.failures
                .map(f => \`[rigour/\${f.gate}] \${f.file}: \${f.message}\`)
                .join('\\n');
            process.stdout.write(JSON.stringify({
                contextModification: \`\\n[Rigour] \${result.failures.length} issue(s):\\n\${msgs}\\nPlease fix before continuing.\`,
            }));
        } else {
            process.stdout.write(JSON.stringify({}));
        }
    } catch (err) {
        process.stderr.write(\`Rigour hook error: \${err.message}\\n\`);
        process.stdout.write(JSON.stringify({}));
    }
});
`;
}

function buildClineDLPScript(checker: CheckerCommandSpec): string {
    return `#!/usr/bin/env node
/**
 * Cline PreToolUse DLP hook for Rigour.
 * Warns about possible credentials before agent execution.
 */
let data = '';
process.stdin.on('data', chunk => { data += chunk; });
process.stdin.on('end', async () => {
    try {
        const payload = JSON.parse(data);
        const textsToScan = [];
        if (payload.toolInput) {
            for (const [key, value] of Object.entries(payload.toolInput)) {
                if (typeof value === 'string' && value.length > 5) {
                    textsToScan.push(value);
                }
            }
        }
        if (textsToScan.length === 0) {
            process.stdout.write(JSON.stringify({}));
            return;
        }

        const { spawnSync } = require('child_process');
        const command = ${JSON.stringify(checker.command)};
        const baseArgs = ${JSON.stringify(checker.args)};
        const proc = spawnSync(
            command,
            [...baseArgs, '--mode', 'dlp', '--stdin'],
            // Note: joining with \\n is safe — credential patterns match within single values.
            // A credential split across two toolInput fields would be malformed regardless.
            { input: textsToScan.join('\\n'), encoding: 'utf-8', timeout: 3000 }
        );
        if (proc.error) throw proc.error;
        const raw = (proc.stdout || '').trim();
        if (!raw) {
            process.stdout.write(JSON.stringify({}));
            return;
        }
        const result = JSON.parse(raw);
        if (result.status !== 'clean') {
            const msgs = result.detections
                .map(d => \`[rigour/dlp/\${d.type}] \${d.description} → \${d.recommendation}\`)
                .join('\\n');
            const label = result.status === 'blocked' ? 'BLOCKED' : 'warning';
            process.stdout.write(JSON.stringify({
                contextModification: \`\\n⚠️ [Rigour DLP] \${result.detections.length} possible credential(s) \${label}:\\n\${msgs}\`,
            }));
            if (result.status === 'blocked') process.exit(2);
        } else {
            process.stdout.write(JSON.stringify({}));
        }
    } catch (err) {
        process.stderr.write(\`Rigour DLP hook error: \${err.message}\\n\`);
        process.stdout.write(JSON.stringify({}));
    }
});
`;
}

function generateWindsurfHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hookEntries: Record<string, unknown[]> = {
        post_write_code: [{ command: `${checkerCommand} --stdin${blockFlag}` }],
    };
    if (dlp) {
        hookEntries.pre_write_code = [{ command: `${checkerCommand} --mode dlp --stdin` }];
    }
    const hooks = { version: 1, hooks: hookEntries };

    return [{
        path: '.windsurf/hooks.json',
        content: jsonText(hooks),
        description: dlp
            ? 'Windsurf hooks — post_write_code quality checks + pre_write_code DLP warnings'
            : 'Windsurf post_write_code hook config',
    }];
}

const GENERATORS: Record<HookTool, (checker: CheckerCommandSpec, block: boolean, dlp?: boolean, brief?: boolean) => GeneratedFile[]> = {
    claude: generateClaudeHooks,
    cursor: generateCursorHooks,
    cline: generateClineHooks,
    windsurf: generateWindsurfHooks,
};

/** Every project file Rigour's hooks are written to, for every agent: what a team commits when it installs Rigour. */
export function projectHookPaths(): string[] {
    const checker = resolveCheckerCommand();
    return [...new Set([...(Object.keys(GENERATORS) as HookTool[]).flatMap(tool => GENERATORS[tool](checker, true).map(file => file.path)), DEVIN_HOOKS, REPO_LAUNCHER])];
}

/** One agent's project files, Windsurf's at the path Devin Desktop reads here (windsurf-hooks.ts). */
function projectFilesFor(cwd: string, tool: HookTool, checker: CheckerCommandSpec, opts: { block: boolean; dlp: boolean; brief: boolean }): GeneratedFile[] {
    const files = GENERATORS[tool](checker, opts.block, opts.dlp, opts.brief);
    if (tool !== 'windsurf' || windsurfHooksPath(cwd) !== DEVIN_HOOKS) return files;
    // Devin Desktop's format has no `version` key: the person's file gets only Rigour's hooks.
    return files.map(file => file.path !== WINDSURF_HOOKS ? file : { ...file, path: DEVIN_HOOKS, content: jsonText({ hooks: JSON.parse(file.content).hooks }) });
}

// ── File writing ─────────────────────────────────────────────────────

function printDryRun(files: GeneratedFile[]): void {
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
async function writeHookFiles(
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

// ── Next-steps guidance ──────────────────────────────────────────────

const NEXT_STEPS: Record<HookTool, string> = {
    claude: 'Claude Code: Hooks are active immediately. Rigour runs after every Write/Edit.',
    cursor: 'Cursor: Reload window (Cmd+Shift+P > Reload). Check Output > Hooks panel for logs.',
    cline: 'Cline: Hook is active. Quality feedback appears in agent context on violations.',
    windsurf: 'Windsurf: Reload editor. Check terminal for Rigour output after Cascade writes.',
};

function printNextSteps(tools: HookTool[], unavailableTools: Set<HookTool>): void {
    console.log(chalk.cyan('\nNext steps:'));
    for (const tool of tools) {
        if (unavailableTools.has(tool)) {
            console.log(chalk.yellow(`  ${tool[0].toUpperCase() + tool.slice(1)}: Not configured; resolve the path conflict or configure manually.`));
        } else {
            console.log(chalk.dim(`  ${NEXT_STEPS[tool]}`));
        }
    }
    console.log('');
}

// ── Main command entry point ─────────────────────────────────────────

/**
 * The personal install's agent hooks, once per machine (personal.ts): every agent's user-level
 * config, each command guarded so it runs only in a repository switched on with `rigour setup`.
 * Merged into the person's existing configs like a project install; recorded in Rigour's home.
 */
export async function installMachineHooks(options: { block?: boolean; dlp?: boolean; brief?: boolean } = {}): Promise<{ agents: HookTool[]; written: number; failed: string[] }> {
    // Only this machine reads these: they run the installed Rigour setup ran from, never a download (hook-cli.ts).
    const checker = resolveCheckerCommand(localCli());
    const agents = installedAgents();
    const files = agents.flatMap(tool => GENERATORS[tool](checker, options.block !== false, options.dlp !== false, !!options.brief)).map(file => asUserLevel(file));
    const { written, failedPaths } = await writeHookFiles(agentHome(), files, true, path.dirname(rigourUserDir()));
    return { agents, written, failed: [...failedPaths] };
}

export async function hooksInitCommand(cwd: string, options: HooksOptions = {}): Promise<void> {
    const quiet = !!options.quiet;
    if (!quiet) console.log(chalk.blue('\nRigour Hooks Setup\n'));

    await logStudioEvent(cwd, {
        type: 'tool_call',
        tool: 'rigour_hooks_init',
        arguments: { tool: options.tool, dryRun: options.dryRun, dlp: options.dlp },
    });

    const tools = resolveTools(cwd, options.tool, quiet);
    const checker = resolveCheckerCommand();
    const block = !!options.block;
    // DLP is ON by default — user must explicitly pass --no-dlp to disable
    const dlp = options.dlp !== false;

    // Collect generated files — each generator includes DLP hooks in the SAME config file
    const allFiles: GeneratedFile[] = [];
    for (const tool of tools) {
        allFiles.push(...projectFilesFor(cwd, tool, checker, { block, dlp, brief: !!options.brief }));
    }
    // The launcher the committed hooks run Rigour through, committed with them.
    allFiles.push(repoLauncherFile());

    if (options.dryRun) {
        printDryRun(allFiles);
        return;
    }

    const { written, skipped, failedPaths } = await writeHookFiles(cwd, allFiles, !!options.force, cwd, quiet);
    if (tools.includes('windsurf') && allFiles.some(file => file.path === DEVIN_HOOKS) && !failedPaths.has(DEVIN_HOOKS)) {
        const moved = removeFromLegacy(cwd);
        if (moved) console.log(chalk.green(`  MOVE Windsurf hooks to ${DEVIN_HOOKS}`) + chalk.dim(`\n         Devin Desktop reads it and ignores ${WINDSURF_HOOKS}; ${moved}`));
    }
    if (!failedPaths.has(REPO_LAUNCHER) && launcherIgnored(cwd)) {
        console.log(chalk.yellow(`  ${REPO_LAUNCHER} is ignored by git here: commit it anyway (git add -f ${REPO_LAUNCHER}), since the committed hooks run Rigour through it.`));
    }
    const failed = failedPaths.size;
    const unavailableTools = new Set(tools.filter(tool => {
        const generatedPaths = projectFilesFor(cwd, tool, checker, { block, dlp, brief: !!options.brief }).map(file => file.path);
        return generatedPaths.every(filePath => failedPaths.has(filePath));
    }));

    if (!quiet) console.log('');
    if (written > 0 && !quiet) {
        console.log(chalk.green.bold(`Created ${written} hook file(s).`));
    }
    if (skipped > 0) {
        console.log(chalk.yellow(`Skipped ${skipped} existing file(s).`));
    }
    if (failed > 0) {
        console.log(chalk.yellow(`Skipped ${failed} incompatible hook file(s); other tools were configured.`));
    }

    if (!quiet) printNextSteps(tools, unavailableTools);

    if (dlp && !quiet) {
        console.log(chalk.yellow.bold('  ⚠ DLP warnings ACTIVE'));
        console.log(chalk.dim('  Possible credentials will be reported before agent actions.'));
        console.log(chalk.dim('  Use --block only when every input path is covered by the same policy.'));
        console.log(chalk.dim('  Coverage: AWS keys, API tokens, database URLs, private keys, JWTs, passwords.\n'));
    }

    // Git's own pre-push hook: the same push gate for every tool and for a terminal, not only the agents above.
    const gitHook = installGitPushHook(cwd, { local: localCliCommand(cwd), portable: repoCliCommand() });
    const gate = describePushGate(gitHook, repoCliCommand());
    if (gate && !gate.ok) console.log(chalk.yellow(`${gate.text}\n`));
    else if (gate && quiet) console.log(chalk.green(`✔ ${gate.text}`));
    else if (gate) {
        console.log(chalk.green(gate.text));
        console.log(chalk.dim('  Every push from any tool or terminal goes through the gate; `rigour hooks selftest` proves it with a real push.\n'));
    }

    await logStudioEvent(cwd, {
        type: 'tool_response',
        tool: 'rigour_hooks_init',
        status: failed > 0 ? 'partial' : 'success',
        content: [{
            type: 'text',
            text: `Generated hooks for: ${tools.join(', ')}; ${written} written, ${skipped} existing, ${failed} incompatible`,
        }],
    });
}


export function parseStdinFiles(input: string): string[] {
    if (!input) {
        return [];
    }
    try {
        const payload = JSON.parse(input);
        if (Array.isArray(payload.files)) {
            return payload.files;
        }
        // Direct file_path (Cursor afterFileEdit, Claude Code)
        if (payload.file_path) {
            return [payload.file_path];
        }
        // Claude Code camelCase format
        if (payload.toolInput?.path) {
            return [payload.toolInput.path];
        }
        if (payload.toolInput?.file_path) {
            return [payload.toolInput.file_path];
        }
        // Cursor postToolUse: snake_case tool_input (may be object or string)
        if (payload.tool_input) {
            const ti = payload.tool_input;
            if (typeof ti === 'object' && ti !== null) {
                if (ti.file_path) return [ti.file_path];
                if (ti.notebook_path) return [ti.notebook_path]; // Claude Code NotebookEdit
                if (ti.path) return [ti.path];
            }
        }
        // Cursor postToolUse: file_path inside tool_output (JSON string)
        if (typeof payload.tool_output === 'string') {
            try {
                const toolOut = JSON.parse(payload.tool_output);
                if (toolOut.file_path) return [toolOut.file_path];
            } catch {
                // tool_output wasn't JSON
            }
        }
        return [];
    } catch {
        return input.split('\n').map(l => l.trim()).filter(Boolean);
    }
}

/** Detection types whose format only a real secret has: a key from a provider's own format, or a private key. */
const SECRET_FORMAT_TYPES = new Set(['private_key', 'private_key_full', 'gcp_service_account']);

/**
 * What Claude Code is told before a tool call carrying credentials. A credential in a real secret's format the scan
 * still rates a block denies the call (these are never learned away as false positives), with the reason Claude is shown. Anything else
 * it found is a warning Claude sees beside the tool result; a hook that exits 0 has its stderr shown to no one.
 */
function claudeToolDecision(detections: any[]): { deny?: string; warning?: string } {
    const line = (d: any) => `[${d.type}] ${d.description}${d.match ? ` (${d.match})` : ''} → ${d.recommendation}`;
    const secrets = detections.filter(d => d.decision === 'block' && (SECRET_FORMAT_TYPES.has(d.type) || d.reason_codes?.includes('provider_pattern')));
    if (secrets.length) {
        return { deny: `Rigour: this would write ${secrets.length === 1 ? 'a credential' : `${secrets.length} credentials`} in a real secret's format:\n${secrets.map(line).join('\n')}\nRead it from an environment variable or a secrets file instead. For a test value, build it at run time so no key-shaped literal is written.` };
    }
    const seen = detections.filter(d => d.decision !== 'allow');
    return seen.length ? { warning: `Rigour: possible credential${seen.length === 1 ? '' : 's'} in this tool call, not blocked:\n${seen.map(line).join('\n')}` } : {};
}

/** Every string a tool call carries (a Write's content, an Edit's new_string, a command), decoded, one per line. */
function toolInputText(input: unknown): string {
    if (typeof input === 'string') return input;
    if (Array.isArray(input)) return input.map(toolInputText).filter(Boolean).join('\n');
    if (input && typeof input === 'object') return Object.values(input).map(toolInputText).filter(Boolean).join('\n');
    return '';
}

/** Cursor's own hook event names. Claude Code sends hook_event_name too (PreToolUse, PostToolUse, Stop, ...). */
const CURSOR_EVENTS = new Set([
    'beforeSubmitPrompt', 'beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile', 'beforeTabFileRead',
    'afterFileEdit', 'afterTabFileEdit', 'afterShellExecution', 'afterMCPExecution', 'afterAgentResponse', 'afterAgentThought', 'stop',
]);

/**
 * Whether a stdin payload is from a Cursor hook, which expects { continue, user_message? } back. Known by Cursor's own
 * event names, never by the field being there: Claude Code's payloads carry hook_event_name as well, and read as
 * Cursor's they were scanned for a prompt they do not have (nothing checked). An unknown event is not Cursor's.
 */
function isCursorHookPayload(payload: any): boolean {
    return !!payload && typeof payload.hook_event_name === 'string' && CURSOR_EVENTS.has(payload.hook_event_name);
}

/**
 * Extract text to scan from a Cursor beforeSubmitPrompt payload.
 * The prompt field contains the user's input text.
 */
function extractCursorPromptText(payload: any): string {
    if (typeof payload.prompt === 'string') return payload.prompt;
    if (typeof payload.content === 'string') return payload.content;
    if (typeof payload.new_content === 'string') return payload.new_content;
    return '';
}

/** The file an agent is about to write again: what a person changed in it since is taken now, before the edit covers it. */
function takeCorrectionBeforeEdit(payload: any, fallbackCwd: string): void {
    const file = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
    if (payload?.hook_event_name !== 'PreToolUse' || payload.tool_name === 'Read' || typeof file !== 'string') return;
    try {
        captureEditOf(path.resolve(payload.cwd || fallbackCwd, file));
    } catch {
        // learning never blocks an edit
    }
}

export async function hooksCheckCommand(cwd: string, options: HooksCheckOptions = {}): Promise<void> {
    // ── Learn from last DLP false positive (hook feedback loop) ──
    if (options.dlpAllowLast) {
        const count = await allowLastDLPBlock(cwd, 'hook');
        process.stdout.write(JSON.stringify({ learned: count, message: `Recorded ${count} detection(s) as false positives` }));
        return;
    }

    // ── DLP Mode: Scan text for credentials ──────────────────
    if (options.mode === 'dlp') {
        let rawInput = options.stdin
            ? await hookStdin()
            : (options.files ?? ''); // Reuse files param as text in DLP mode

        if (!rawInput) {
            process.stdout.write(JSON.stringify({ continue: true }));
            return;
        }

        // Parse Cursor's structured payload to extract prompt text
        let textToScan = rawInput;
        let cursorMode = false;
        let toolPayload: any;
        try {
            const payload = JSON.parse(rawInput);
            toolPayload = payload;
            // Claude Code's PreToolUse hook sees every agent tool call: record it so
            // Studio's context savings are observed, not assumed.
            recordHookPayload(payload, cwd);
            takeCorrectionBeforeEdit(payload, cwd);
            if (isCursorHookPayload(payload)) {
                cursorMode = true;
                textToScan = extractCursorPromptText(payload);
            } else if (payload && typeof payload.tool_input === 'object') {
                // What the tool will receive, decoded: in the JSON envelope a quote is `\"`, so `password = "…"` never matched.
                textToScan = toolInputText(payload.tool_input) || rawInput;
            }
        } catch {
            // Not JSON — scan raw text as-is
        }

        if (!textToScan) {
            process.stdout.write(JSON.stringify(cursorMode ? { continue: true } : { status: 'clean', detections: [], duration_ms: 0, scanned_length: 0 }));
            return;
        }

        // The team's switch for secrets in plain assignments (gates.security.secret_assignments), as the review reads it.
        const secretAssignments = await loadHookConfig(cwd).then(c => c.gates.security?.secret_assignments, () => undefined);
        const result = scanInputForCredentials(textToScan, {
            enabled: true,
            block_on_detection: options.block ?? false,
            cwd,
            use_learned_feedback: true,
            ...(secretAssignments === false ? { secret_assignments: false } : {}),
        });

        const messages = result.detections
            .map((d: any) => `[${d.type}] ${d.description} → ${d.recommendation}`)
            .join('\n');
        const allowCommand = `npx --yes @rigour-labs/cli@${hookCliVersion()} hooks check --dlp-allow-last`;

        // Return Cursor-compatible format if detected as Cursor hook
        if (cursorMode) {
            if (result.status === 'blocked') {
                process.stdout.write(JSON.stringify({
                    continue: false,
                    user_message: `🛑 Rigour DLP: ${result.detections.length} credential(s) detected in your prompt:\n${messages}\n\nReplace with environment variable references before submitting.\n\nIf this is a false positive, run: ${allowCommand}`,
                }));
            } else if (result.status === 'warning') {
                process.stdout.write(JSON.stringify({
                    continue: true,
                    user_message: `⚠️ Rigour DLP warning: ${result.detections.length} possible credential(s) detected:\n${messages}`,
                }));
            } else {
                process.stdout.write(JSON.stringify({ continue: true }));
            }
        } else {
            // The first edit of a file in a session: the team's word on it rides on this same hook's answer.
            const briefing = options.brief && /^(Write|Edit|MultiEdit)$/.test(String(toolPayload?.tool_name ?? '')) ? await fileBriefingContext(toolPayload, cwd).catch(() => '') : '';
            const decision = toolPayload?.hook_event_name === 'PreToolUse' ? claudeToolDecision(result.detections) : undefined;
            const context = [decision?.warning, briefing].filter(Boolean).join('\n\n');
            const hookSpecificOutput = decision?.deny
                ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.deny }
                : context ? { hookEventName: 'PreToolUse', additionalContext: context } : undefined;
            process.stdout.write(JSON.stringify(hookSpecificOutput ? { ...result, hookSpecificOutput } : result));
        }

        if (result.status !== 'clean') {
            process.stderr.write('\n' + formatDLPAlert(result) + '\n');

            // Audit trail
            try {
                const auditEntry = createDLPAuditEntry(result, {
                    agent: options.agent ?? 'hook',
                });
                await logStudioEvent(cwd, auditEntry);
            } catch {
                // Silent
            }

            try {
                await writeDLPBlockManifest(cwd, result.detections, textToScan);
            } catch {
                // best-effort
            }

            if (result.status === 'blocked') {
                process.exitCode = 2;
            }
        }
        return;
    }

    // ── Standard Mode: Check files ───────────────────────────
    const timeout = options.timeout ? Number(options.timeout) : 5000;
    let rawStdin = '';
    let cursorMode = false;

    let hookSession: string | undefined;
    let hookEvent: unknown;
    let shellWrites: string[] | undefined;
    if (options.stdin) {
        rawStdin = await hookStdin();
        // Detect Cursor/IDE hook payload format
        try {
            const payload = JSON.parse(rawStdin);
            if (isCursorHookPayload(payload) || typeof payload.new_content === 'string') {
                cursorMode = true;
            }
            hookEvent = payload.hook_event_name;
            if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd; // the agent's directory, as bin.ts chose the profile by
            // The session's first edit fixes the commit its stop review starts from (hooks-stop.ts).
            const session = payload.session_id || payload.conversation_id;
            if (typeof session === 'string') {
                if (!hookProfileConflict(cwd)) recordSessionBaseline(cwd, session); // never into another profile's home
                hookSession = session;
            }
            // A shell call: the files it wrote, found from the working tree, not the command (shell-writes.ts).
            if (payload.tool_name === 'Bash') {
                const repo = repositoryOf(typeof payload.cwd === 'string' ? payload.cwd : cwd);
                const call = toolCallId(payload);
                const foreign = repo ? hookProfileConflict(repo) : null; // what the call wrote is recorded in that profile's home
                if (repo && !foreign && isCommit(String(payload.tool_input?.command ?? ''))) recordAfterAgentCommit(repo);
                shellWrites = repo && foreign ? foreignShellWrites(repo, call) : repo && call ? filesWrittenSince(repo, call) ?? [] : [];
            }
        } catch (parseErr: any) {
            // Not valid JSON — log for debugging (stderr only, stdout must stay clean)
            process.stderr.write(`[rigour-hook-debug] stdin JSON parse failed: ${parseErr?.message?.slice(0, 100)}\n`);
        }
    }

    // A shell call that wrote nothing: nothing to check, and nothing to say.
    if (shellWrites && shellWrites.length === 0) return;
    const files = shellWrites ?? (options.stdin
        ? parseStdinFiles(rawStdin)
        : (options.files ?? '').split(',').map(f => f.trim()).filter(Boolean));

    if (files.length === 0) {
        // The old edit hook passes "$TOOL_INPUT_file_path", which the agent never sets: an empty --files. Say so on every
        // edit, with a non-zero exit the agent shows the person, until it is migrated; it never blocks the edit.
        if (!options.stdin && options.files !== undefined) {
            process.stderr.write('[rigour] This edit hook is the old form: it passes a variable the agent never sets, so no edit is checked. Run: rigour setup\n');
            process.exitCode = 1;
        } else if (!cursorMode) process.stderr.write('[rigour] hooks check: no file in the hook input, nothing checked\n');
        // Nothing was checked: never report pass, or a hook wired to the wrong input looks healthy.
        process.stdout.write(JSON.stringify(cursorMode ? { continue: true } : { status: 'skipped', reason: 'no files', failures: [], duration_ms: 0 }));
        return;
    }

    const agentId = options.agent || process.env.RIGOUR_AGENT_ID;
    const runs = await checkRepositories(cwd, files, { timeout_ms: Number.isFinite(timeout) ? timeout : 5000, ...(agentId ? { agentId } : {}), ...(hookSession ? { session: hookSession } : {}) });
    for (const run of runs) if (run.foreign) process.stderr.write(`[rigour] ${run.files.join(', ')}: only checked for credentials and protected paths. ${run.foreign}\n`);
    const result = mergeHookResults(runs.map(r => r.result));
    // A team's first week: the findings are said, and the edit goes through (report-only.ts).
    // Each repository's own switch: one in its first week reports, another repository's failure still blocks.
    const reporting = new Set((await Promise.all(runs.map(async run => (reportOnly(run.root, await loadHookConfig(run.root).catch(() => undefined)) ? run.root : '')))).filter(Boolean));
    const blocks = (run: { root: string; result: HookCheckerResult }) => !!options.block && run.result.status === 'fail' && !reporting.has(run.root);
    const blocking = runs.some(blocks);

    const counted = { agent: cursorMode ? 'cursor' : agentId };
    countUsage('hook_check', 1, counted);
    for (const run of runs.filter(r => !r.foreign)) for (const failure of run.result.failures) countUsage(`hook_finding:${failure.gate}`, 1, counted); // never another profile's
    await Promise.allSettled(runs.filter(run => !run.foreign).flatMap(({ root, files: repoFiles, result: repoResult }) => {
        const requestId = randomUUID();
        const outcome = repoResult.status === 'pass' ? 'success' : repoResult.status === 'fail' ? 'rejected' : 'error';
        return [
            Promise.resolve().then(() => recordAgentWrites(root, repoFiles)), // as the agent left them: a person's later change is a lesson
            Promise.resolve().then(() => appendTaskEvent(root, { kind: 'edit-check', ...(hookSession ? { session: hookSession } : {}), ...(agentId || cursorMode ? { agent: agentId || 'cursor' } : {}), files: repoFiles, findings: repoResult.failures.length, status: repoResult.status })),
            updateAutomaticIndexForFiles(root, repoFiles),
            recordEditCatches(root, repoResult, repoFiles),
            recordInteractionEvidence(root, {
                tool: 'rigour_hooks_check', requestId, phase: 'response', outcome,
                deterministic: repoResult.status === 'pass', agentId,
                files: repoFiles, summary: `${repoResult.failures.length} finding(s)`,
            }),
            logStudioEvent(root, {
                type: 'hook_check', requestId, outcome, status: repoResult.status, agentId,
                // Only a --block hook stops the edit; without it (or in report-only) the findings are reported and the agent carries on.
                blocked: blocks({ root, result: repoResult }),
                files: repoFiles, summary: `${repoFiles.length} file(s), ${repoResult.failures.length} finding(s)`,
                findings: repoResult.failures.slice(0, 10).map(f => ({ gate: f.gate, file: f.file, line: f.line, message: f.message, severity: f.severity })),
            }),
        ];
    }));

    // Return Cursor-compatible format if detected as Cursor hook
    if (cursorMode) {
        if (result.status === 'fail') {
            const messages = result.failures
                .map(f => {
                    const loc = f.line ? `:${f.line}` : '';
                    return `[${f.gate}] ${f.file}${loc}: ${f.message}`;
                })
                .join('\n');
            process.stdout.write(JSON.stringify({
                continue: !blocking, // block mode = stop, otherwise warn
                user_message: `⚠️ Rigour: ${result.failures.length} issue(s) found:\n${messages}`,
            }));
        } else {
            process.stdout.write(JSON.stringify({ continue: true }));
        }
    } else {
        // What the agent should know beside the edit and that never blocks it: a write the database will reject, another agent's claim on the file.
        const warning = hookEvent === 'PostToolUse' ? [writeContractWarning(result.notes ?? []), claimWarning(result.notes ?? []), ...runs.flatMap(run => (run.foreign ? [] : looserHere(run.root)))].filter(Boolean).join('\n\n') : '';
        process.stdout.write(JSON.stringify(warning ? { ...result, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: warning } } : result));
    }

    // What the file already had before this change: said, never blocking.
    for (const note of result.notes ?? []) process.stderr.write(`[rigour/${note.gate}] note: ${note.file}${note.line ? `:${note.line}` : ''}: ${note.message}\n`);
    for (const line of result.info ?? []) process.stderr.write(`[rigour] info: ${line}\n`);
    if (result.status === 'fail') {
        for (const failure of result.failures) {
            const loc = failure.line ? `:${failure.line}` : '';
            process.stderr.write(`[rigour/${failure.gate}] ${failure.file}${loc}: ${failure.message}\n`);
        }
        if (blocking) process.exitCode = 2;
        else if (options.block) process.stderr.write(`${reportOnlyEditNote(result.failures)}\n`);
    }
}

/**
 * What a report-only edit check says: the edit was not blocked. A credential among the findings is not let through for
 * good: the push gate still refuses a push that adds one, so the agent is told to take it out now, not that nothing is.
 */
function reportOnlyEditNote(failures: HookCheckerResult['failures']): string {
    // A vendor's key format (core hooks/checker.ts `checkVendorKeys`: "<kind> in code"), not a guess from a variable's name.
    const credential = failures.some(f => f.gate === 'security-patterns' && / in code$/.test(f.message));
    const note = `${REPORT_ONLY_PREFIX} the edit would have been blocked for the above.`;
    return credential ? `${note} A credential is still refused at push, in report-only too: remove it before you commit.` : note;
}

/** The write-contract notes, as the warning the agent is given; empty when there are none. */
function writeContractWarning(notes: HookCheckerResult['failures']): string {
    const lines = notes.filter(note => note.gate === 'write-contract').map(note => `- ${note.file}${note.line ? `:${note.line}` : ''}: ${note.message}`);
    return lines.length ? `Rigour (not blocked): the repository's migrations say the database will reject these writes.\n${lines.join('\n')}` : '';
}

/** A setting this checkout loosens and no person is on record for: told to the agent once, when it edits (core uncounted.ts). */
function looserHere(root: string): string[] {
    try {
        const { looser, changed } = loadCountedConfig(root);
        return looser.length ? looserNotes(root, looser, changed).map(note => `Rigour: ${note}`) : [];
    } catch {
        return [];
    }
}

/** Another agent's claim on a file this edit wrote (core firewall/scope-claims.ts), as the agent is told; empty when nobody holds it. */
function claimWarning(notes: HookCheckerResult['failures']): string {
    const lines = notes.filter(note => note.gate === 'agent-scope').map(note => `- ${note.file}: ${note.message}`);
    return lines.length ? `Rigour (not blocked):\n${lines.join('\n')}` : '';
}

/** One verdict for a hook call that checked files in several repositories. */
function mergeHookResults(results: HookCheckerResult[]): HookCheckerResult {
    const failures = results.flatMap(r => r.failures);
    const notes = results.flatMap(r => r.notes ?? []);
    const info = results.flatMap(r => r.info ?? []);
    const status = results.some(r => r.status === 'error') ? 'error' : failures.length > 0 ? 'fail' : 'pass';
    return { status, failures, ...(notes.length ? { notes } : {}), ...(info.length ? { info } : {}), duration_ms: Math.max(0, ...results.map(r => r.duration_ms)) };
}
