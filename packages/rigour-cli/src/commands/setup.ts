/**
 * `rigour setup`: make this repository ready in one command, then say what works.
 *
 * Personal (the default): nothing in the working tree. Agent hooks are installed once per machine
 * at user level, guarded so they run only where Rigour is switched on; this repository is switched
 * on inside its git directory (personal.ts). For trying Rigour, or using it alone.
 *
 * Team (`--team`): rigour.yml, the project's agent hooks and its MCP server are written into the
 * repository, so everyone who clones gets the same gate. Agent instruction files only with
 * `--instructions`. Only `--team` ever writes into the working tree: in a repository that commits its
 * own Rigour hooks, a plain `rigour setup` leaves every file as committed (the team's install runs).
 *
 * Both offer semantic search once per machine (semantic.ts): a person at a terminal is asked, `--semantic` installs it
 * and `--no-semantic` skips it for good; nothing is downloaded otherwise. Both end with the
 * same checks as `rigour doctor`, and are taken back out by `rigour uninstall`.
 */
import chalk from 'chalk';
import { gitSourceProblem, personOf } from '@rigour-labs/core';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { printRepoSetup } from './doctor.js';
import { describePushGate, installGitPushHook, pushHookTarget } from './hooks-git.js';
import { CODEX_INLINE } from './codex-config.js';
import { CODEX_HOOKS, CODEX_TRUST } from './hooks-for-codex.js';
import { hooksInitCommand, installMachineHooks, localCliCommand, pinnedCliCommand, projectHookPaths } from './hooks.js';
import { buildPatternIndex, initCommand, registerProjectMcp, resolveMCPServerConfig } from './init.js';
import { writeAgentInstructions } from './init-handshake.js';
import { disableHere, enabledHere, enableHere, MCP_NAME_TAKEN, recordRepository, registerUserMcp } from './personal.js';
import { applyConfigMigrations, isOldEditHook } from './setup-migrations.js';
import { getCliVersion } from '../utils/cli-version.js';
import { setupSemantic } from './semantic.js';
import { reportOnly, setReportOnlyHere, TEAM_REQUIRES_BLOCKING } from './report-only.js';
import { notAPerson, typed } from './rules-person.js';
import { loadHookConfig } from './hooks-stop.js';
import { writtenByRigour } from './settings-person.js';
import yaml from 'yaml';

const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', cline: 'Cline', windsurf: 'Windsurf' } as const;

export interface SetupOptions {
    semantic?: boolean;
    /** The team's briefing for the agent (the session's first prompt, each file's first edit): on unless false (--no-brief). */
    brief?: boolean;
    team?: boolean;
    instructions?: boolean;
    /** A team's first week: every gate says what it would have blocked and blocks nothing (report-only.ts). */
    reportOnly?: boolean;
    /** Every gate blocks again (clears report-only). */
    block?: boolean;
}

/** Sets Rigour up here and returns the exit code: 1, with one line and nothing written, outside a git repository. */
export async function setupCommand(cwd = process.cwd(), options: SetupOptions = {}): Promise<number> {
    // Rigour switches on per repository, and both setups write into one (its git directory, or its working tree).
    const outside = gitSourceProblem(cwd, { command: 'rigour setup' });
    if (outside) {
        console.error(chalk.red(outside));
        return 1;
    }
    const team = !!options.team;
    if (options.reportOnly) {
        const refused = await reportOnlyRefusal(cwd, team);
        if (refused) {
            console.error(chalk.red(refused));
            return 1;
        }
    }
    const committed = team ? [] : committedRigourHooks(cwd);
    const mode = team ? 'team: committed to this repository' : committed.length ? "the team's install: nothing in your working tree" : 'personal: nothing in your working tree';
    console.log(chalk.bold.cyan(`\nRigour setup (${mode})\n`));
    if (team) {
        const script = pushHookTarget(cwd);
        const hookScript = script?.managed && script.managed !== 'outside' ? [path.relative(cwd, script.file)] : [];
        const touched = trackedFiles(cwd, ['rigour.yml', ...rigourInstallPaths(), ...hookScript]);
        if (touched.length) console.log(chalk.yellow(`Writes into these committed files (commit the result so everyone gets it): ${touched.join(', ')}\n`));
        const files = ['rigour.yml', '.gitignore', 'AGENTS.md', 'CLAUDE.md', ...rigourInstallPaths(), ...hookScript];
        const before = readFiles(cwd, files);
        await teamSetup(cwd, options);
        // rigour.yml is the team's file: only --team changes it (doctor's checks below name what is due).
        for (const change of await writtenByRigour(cwd, () => applyConfigMigrations(cwd))) console.log(chalk.green(`✔ Migrated ${change}`));
        if (options.reportOnly || options.block) await setGateMode(cwd, team, !!options.reportOnly);
        console.log(teamSummary(before, readFiles(cwd, files), hookScript.length > 0));
    } else if (committed.length) await leaveTeamInstall(cwd, committed, !!options.instructions);
    else {
        if (trackedFiles(cwd, ['rigour.yml']).length) console.log(chalk.dim('This repository commits rigour.yml; `rigour setup --team` commits hooks for everyone. This setup is yours alone.\n'));
        await personalSetup(cwd, options.brief !== false);
    }
    if (!team && (options.reportOnly || options.block)) await setGateMode(cwd, team, !!options.reportOnly);
    await loadHookConfig(cwd).catch(() => undefined); // what is here now is the person's, told from what an agent writes later
    await setupSemantic(cwd, options.semantic);
    await printRepoSetup(cwd);
    console.log(`See what Rigour does as your agents work: ${chalk.cyan('rigour studio')}`);
    console.log(chalk.dim(`Take it back out: rigour uninstall${team ? '' : ' (this repository) or rigour uninstall --machine (everywhere)'}\n`));
    return 0;
}

async function personalSetup(cwd: string, brief: boolean): Promise<void> {
    if (!enableHere(cwd)) {
        console.log(chalk.yellow('Not a git repository: Rigour switches on per repository. Run it inside one.'));
        return;
    }
    const hooks = await installMachineHooks({ block: true, dlp: true, brief });
    const push = installGitPushHook(cwd, { local: localCliCommand(cwd), portable: pinnedCliCommand() }, { workingTree: false });
    const mcp = registerUserMcp(resolveMCPServerConfig());
    // Here, where a person waits for setup anyway, not at an agent's first prompt or edit.
    await buildPatternIndex(cwd, false, true);
    console.log('');
    console.log(chalk.green('✔ Switched on for this repository (a marker and .rigour/ in .git/info/exclude; nothing to commit)'));
    console.log(chalk.green(`✔ Agent hooks for ${hooks.agents.map(agent => AGENT_NAME[agent]).join(', ')}, the agents installed here, once per machine (${hooks.written} config(s) merged or written; they stay silent in repositories you have not switched on)`));
    if (hooks.agents.includes('codex') && !hooks.failed.includes(CODEX_HOOKS)) console.log(chalk.yellow(`  ${CODEX_TRUST}. rigour doctor says whether they have run.`));
    for (const failed of hooks.failed) console.log(chalk.yellow(`  Left alone: ~/${failed} is not valid JSON`));
    const gate = describePushGate(push, pinnedCliCommand());
    if (gate) console.log(gate.ok ? chalk.green(`✔ ${gate.text}`) : chalk.yellow(gate.text));
    if (mcp.claude === 'no CLI') console.log(chalk.yellow(`Claude Code MCP: add it with ${chalk.cyan(`claude mcp add --scope user rigour -- ${[resolveMCPServerConfig().command, ...resolveMCPServerConfig().args].join(' ')}`)}`));
    else console.log(chalk.green(`✔ Rigour tools for agents (MCP): Claude Code ${mcp.claude}, Codex ${mcp.codex}, Cursor ${mcp.cursor}`));
    for (const [agent, state] of [['Claude Code', mcp.claude], ['Codex', mcp.codex], ['Cursor', mcp.cursor]] as const) if (state === 'taken') console.log(chalk.yellow(`${agent}: ${MCP_NAME_TAKEN}.`));
    if (mcp.codex === 'inline') console.log(chalk.yellow(`Codex's config.toml: ${CODEX_INLINE}`));
}

async function teamSetup(cwd: string, options: SetupOptions): Promise<void> {
    // A personal switch here would run the machine hooks beside the committed ones; and its .rigour/ line in
    // .git/info/exclude would hide what the team commits there (dismissals, learned rules) from git add.
    disableHere(cwd, true);
    if (fs.existsSync(path.join(cwd, 'rigour.yml'))) {
        // The same options the team's install was written with, so a teammate's setup changes no committed file.
        await hooksInitCommand(cwd, { block: true, dlp: true, brief: options.brief !== false, quiet: true });
        await registerProjectMcp(cwd, true);
        await buildPatternIndex(cwd, false, true); // a teammate joining: the index is each clone's own
        if (options.instructions) await writeAgentInstructions(cwd);
    } else await writtenByRigour(cwd, () => initCommand(cwd, { instructions: options.instructions, brief: options.brief !== false, quiet: true }));
}

/** Each file's text, or undefined where there is none. */
function readFiles(cwd: string, files: string[]): Map<string, string | undefined> {
    const read = (file: string) => {
        try {
            return fs.readFileSync(path.join(cwd, file), 'utf8');
        } catch {
            return undefined;
        }
    };
    return new Map([...new Set(files)].map(file => [file, read(file)]));
}

/** What the team setup wrote into the working tree, as the files to commit; or that nothing changed. `pushHookCommitted`: git's pre-push hook is a tracked script (Husky, core.hooksPath). */
function teamSummary(before: Map<string, string | undefined>, after: Map<string, string | undefined>, pushHookCommitted: boolean): string {
    const changed = [...after].filter(([file, text]) => text !== undefined && text !== before.get(file))
        .map(([file]) => `${file}${before.get(file) === undefined ? '' : ' (updated)'}`);
    if (!changed.length) return chalk.green('✔ The committed install is already current: nothing to commit.\n');
    return [
        chalk.green('✔ Written for everyone who clones this repository. Commit these files:'),
        ...changed.map(file => `    ${file}`),
        ...(changed.some(file => file.startsWith(CODEX_HOOKS)) ? [chalk.dim(`  ${CODEX_TRUST}, in each teammate's Codex, once they trust this project.`)] : []),
        ...(pushHookCommitted ? [] : [chalk.dim('  Git keeps its pre-push hook in .git, so it is not committed: each teammate runs rigour setup once for it.')]),
        '',
    ].join('\n');
}

/** Whether the team's rigour.yml requires blocking (`hooks.report_only: false`), which no person's switch lowers. */
function floorHere(cwd: string): boolean {
    const file = path.join(cwd, 'rigour.yml');
    return fs.existsSync(file) && yaml.parse(fs.readFileSync(file, 'utf8'))?.hooks?.report_only === false;
}

/** Whether a config file names Rigour: an agent's hooks that run it. */
function runsRigour(file: string): boolean {
    try {
        return /rigour/i.test(fs.readFileSync(file, 'utf8'));
    } catch {
        return false;
    }
}

/**
 * Why report-only is not set here; undefined when it may be. The first setup may choose it, whoever runs it: nothing
 * blocked before. Where Rigour blocks already, letting everything through is a person's decision.
 */
async function reportOnlyRefusal(cwd: string, team: boolean): Promise<string | undefined> {
    const installed = enabledHere(cwd) || projectHookPaths().some(file => runsRigour(path.join(cwd, file)));
    if (!installed || reportOnly(cwd) || (!team && floorHere(cwd))) return undefined;
    const refused = notAPerson('Letting everything through (report only)');
    if (refused) return refused;
    return await typed('Rigour blocks here. Make it only report?', 'yes') ? undefined : 'Not changed: Rigour still blocks here.';
}

/**
 * Report-only or blocking, for this repository: the person's switch in the git directory, and with --team the team's
 * in rigour.yml (`hooks.report_only`: true, or false with --block), so everyone who clones starts the same way.
 */
async function setGateMode(cwd: string, team: boolean, report: boolean): Promise<void> {
    if (!team && report && floorHere(cwd)) {
        console.log(chalk.yellow(TEAM_REQUIRES_BLOCKING));
        return;
    }
    setReportOnlyHere(cwd, report, personOf(cwd));
    const file = path.join(cwd, 'rigour.yml');
    if (team && fs.existsSync(file)) {
        const doc = yaml.parseDocument(fs.readFileSync(file, 'utf8'));
        // A team that turns blocking on means block: an explicit false, the floor no person's switch lowers.
        doc.setIn(['hooks', 'report_only'], report);
        await writtenByRigour(cwd, () => fs.writeFileSync(file, doc.toString()));
    }
    console.log(report
        ? chalk.green(`✔ Report only: the edit check, the stop review and the push gate say what they would block and block nothing${team ? ' (hooks.report_only in rigour.yml)' : ''}. A real credential is still refused. Make them block: rigour setup${team ? ' --team' : ''} --block`)
        : chalk.green('✔ The edit check, the stop review and the push gate block again.'));
}

/**
 * The team's install, as committed here: tracked project hook and MCP files that run Rigour. Their agents already run
 * them, so a person's setup changes none of them, and personal hooks beside them would run every check twice.
 */
async function leaveTeamInstall(cwd: string, committed: string[], instructions: boolean): Promise<void> {
    disableHere(cwd, true);
    const text = committed.map(file => fs.readFileSync(path.join(cwd, file), 'utf8')).join('\n');
    const pins = [...new Set([...text.matchAll(/@rigour-labs\/cli@([0-9A-Za-z.-]+)/g)].map(m => m[1]))];
    const installed = getCliVersion();
    const stale = pins.filter(pin => pin !== installed);
    console.log(chalk.green('✔ This repository commits its own Rigour install, and your agents run it. Left as committed:'));
    for (const file of committed) console.log(chalk.dim(`    ${file}`));
    if (stale.length) {
        // The committed pin is what the agents run: name it, and what it costs, since this setup does not move it.
        const caveat = isOldEditHook(text) ? ' (its edit hook checks nothing)' : '';
        console.log(chalk.yellow(`  These hooks pin Rigour ${pins.join(', ')}; they keep running that version${caveat} until someone runs \`rigour setup --team\` and commits the result. Installed here: ${installed}.`));
    } else console.log(chalk.dim('  To change it for everyone: rigour setup --team, then commit the result.'));
    // This clone's own: git's pre-push hook lives in the git directory, never in the working tree.
    recordRepository(cwd); // so `rigour uninstall --machine` finds the hook again
    const push = installGitPushHook(cwd, { local: localCliCommand(cwd), portable: pinnedCliCommand() }, { workingTree: false });
    const gate = describePushGate(push, pinnedCliCommand());
    if (gate) console.log(gate.ok ? chalk.green(`✔ ${gate.text}; the only thing installed here`) : chalk.yellow(gate.text));
    // Asked for by name: written only where the repository has none, so no committed file changes.
    if (instructions) await writeAgentInstructions(cwd);
}

/** Where a team's Rigour install lives in the repository: the project hook and MCP configs. */
function rigourInstallPaths(): string[] {
    return [...projectHookPaths(), '.mcp.json', '.cursor/mcp.json', '.codex/config.toml'];
}

/** Which of these paths git tracks here. */
function trackedFiles(cwd: string, paths: string[]): string[] {
    const tracked = spawnSync('git', ['ls-files', '--', ...paths], { cwd, encoding: 'utf8' });
    return tracked.status === 0 ? tracked.stdout.split('\n').filter(Boolean) : [];
}

/** The tracked files of a team's Rigour install: project hook and MCP configs that name Rigour. */
function committedRigourHooks(cwd: string): string[] {
    return trackedFiles(cwd, rigourInstallPaths()).filter(file => {
        try {
            return runsRigour(path.join(cwd, file));
        } catch {
            return false;
        }
    });
}
