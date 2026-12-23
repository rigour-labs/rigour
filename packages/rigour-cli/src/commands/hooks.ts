/**
 * `rigour hooks init`: each agent's hook configuration, for the agents the repository shows signs of
 * (or --tool), and git's pre-push hook.
 *
 *   - Claude Code: .claude/settings.json (every moment, and before a push)
 *   - Codex: .codex/hooks.json (every moment, once the person trusts it)
 *   - Cursor: .cursor/hooks.json (every moment)
 *   - Cline: .clinerules/hooks/ (after an edit, DLP)
 *   - Windsurf (Devin Desktop): .devin/hooks.json when it defines hooks, else .windsurf/hooks.json (after a write, DLP)
 */


import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { rigourUserDir } from '@rigour-labs/core';
import { installedAgents, userFile } from './agent-home.js';
import { describePushGate, installGitPushHook } from './hooks-git.js';
import { localCli } from './hook-cli.js';
import { CODEX_TRUST } from './hooks-for-codex.js';
import { GENERATORS, projectFilesFor } from './hooks-for.js';
import { localCliCommand, repoCliCommand, resolveCheckerCommand } from './hooks-line.js';
import { logStudioEvent } from './hooks-log.js';
import type { GeneratedFile, HooksOptions, HookTool } from './hooks-types.js';
import { launcherIgnored, printDryRun, repoLauncherFile, writeHookFiles } from './hooks-write.js';
import { REPO_LAUNCHER } from './launcher.js';
import { asUserLevel } from './personal.js';
import { DEVIN_HOOKS, WINDSURF_HOOKS, removeFromLegacy } from './windsurf-hooks.js';

export { hooksCheckCommand } from './hooks-check.js';
export { projectHookPaths } from './hooks-for.js';
export { localCliCommand, pinnedCliCommand } from './hooks-line.js';
export { parseStdinFiles } from './hooks-payload.js';

// ── Tool detection ───────────────────────────────────────────────────

const TOOL_MARKERS: Record<HookTool, string[]> = {
    claude: ['CLAUDE.md', '.claude'],
    codex: ['.codex'],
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

// ── Tool resolution (from --tool flag or auto-detect) ────────────────

const ALL_TOOLS: HookTool[] = ['claude', 'codex', 'cursor', 'cline', 'windsurf'];

function resolveTools(cwd: string, toolFlag?: string, quiet = false): HookTool[] {
    if (toolFlag === 'all') {
        return ALL_TOOLS;
    }
    if (toolFlag) {
        const requested = toolFlag.split(',').map(t => t.trim().toLowerCase()) as HookTool[];
        const valid = requested.filter(t => ALL_TOOLS.includes(t));
        if (valid.length === 0) {
            console.error(chalk.red(`Unknown tool: ${toolFlag}. Valid: claude, codex, cursor, cline, windsurf, all`));
            process.exit(1);
        }
        return valid;
    }

    // Auto-detect
    const detected = detectTools(cwd);
    if (detected.length === 0) {
        console.log(chalk.yellow('No AI coding tools detected. Defaulting to Claude Code.'));
        console.log(chalk.dim('  Use --tool <name> to specify: claude, codex, cursor, cline, windsurf, all\n'));
        return ['claude'];
    }

    if (!quiet) console.log(chalk.green(`Detected tools: ${detected.join(', ')}`));
    return detected;
}

// ── Next-steps guidance ──────────────────────────────────────────────

const NEXT_STEPS: Record<HookTool, string> = {
    claude: 'Claude Code: Hooks are active immediately. Rigour runs after every Write/Edit.',
    codex: `Codex: ${CODEX_TRUST}.`,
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
    const { written, failedPaths } = writeHookFiles(files, userFile, { recordRoot: path.dirname(rigourUserDir()) });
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

    const { written, skipped, failedPaths } = writeHookFiles(allFiles, rel => path.join(cwd, rel), { recordRoot: cwd, quiet });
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
