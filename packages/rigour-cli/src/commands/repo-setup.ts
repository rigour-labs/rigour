/**
 * Is Rigour wired up in this repository, and is it actually running? Shared by `rigour doctor`
 * and Studio's Setup page. "working" means Rigour saw it fire in the last week, not only that a
 * config file exists; "broken" means it is configured in a way that cannot work.
 */
import fs from 'fs';
import path from 'path';
import { getContextEvents, type AgentEvent, type ContextEvent } from '@rigour-labs/core';
import { resolveMCPServerConfig } from './init.js';
import { userFile } from './agent-home.js';
import { withCodexServer } from './codex-config.js';
import { codexTrustCheck } from './codex-check.js';
import { enabledHere, MCP_NAME_TAKEN } from './personal.js';
import { namesRigourMcp } from './install-record.js';
import { isOldEditHook } from './setup-migrations.js';
import { getCliVersion } from '../utils/cli-version.js';
import { CODEX_HOOKS } from './hooks-for-codex.js';
import { gatePins, pushHookTarget } from './hooks-git.js';
import { readLauncher, REPO_LAUNCHER } from './launcher.js';
import { checkoutRoots, eventsAcross } from './studio-checkouts.js';
import { liveWindsurfHooks, rigourHooksIgnored, WINDSURF_HOOKS } from './windsurf-hooks.js';
import { githubWorkflowChecks } from './github-workflow-checks.js';

/** `optional`: not set up, and nothing is missing for it (a workflow a team may add). */
export type SetupState = 'working' | 'set up' | 'broken' | 'missing' | 'optional';

export interface SetupCheck {
    id: string;
    name: string;
    state: SetupState;
    detail: string;
    /** What to run when it is not working. */
    fix?: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** A user-level file's text, where each agent keeps its own (agent-home.ts). */
const readUser = (rel: string) => { try { return fs.readFileSync(userFile(rel), 'utf8'); } catch { return ''; } };
const readFrom = (base: string) => (rel: string) => { try { return fs.readFileSync(path.join(base, rel), 'utf8'); } catch { return ''; } };

export async function checkRepoSetup(cwd: string, now = new Date(), toolCalls?: ContextEvent[], installed = getCliVersion()): Promise<SetupCheck[]> {
    const events = eventsAcross(checkoutRoots(cwd));
    // Only the MCP server writes context records, one per tool call: the CLI's own events would count otherwise.
    const calls = toolCalls ?? await getContextEvents(undefined, cwd).catch(() => []);
    const read = readFrom(cwd);
    // A personal install keeps its hooks and MCP server at user level, switched on per repository (personal.ts).
    const personal = enabledHere(cwd);
    const home = personal ? readUser : () => '';
    const windsurfFile = liveWindsurfHooks(read);
    const agents = agentHookConfigs(cwd);
    const mcpConfig = ['.mcp.json', '.cursor/mcp.json', '.codex/config.toml'].map(read).join('') + ['.claude.json', '.cursor/mcp.json', '.codex/config.toml'].map(home).join('');
    // The repository's own committed install: only `rigour setup --team` changes it (a plain setup leaves it as committed).
    const setup = !personal && /rigour/i.test(agents.map(a => a.config).join('\n')) ? 'rigour setup --team' : 'rigour setup';
    const gate = pushGateIn(cwd, personal);
    const hookText = [...agents.map(a => a.config), gate?.text ?? ''].join('\n');
    // The repository's launcher holds the version its committed hooks run (launcher.ts): its pin is theirs.
    const repoLauncher = hookText.includes(REPO_LOADER_MARK) ? read(REPO_LAUNCHER) : '';
    const version = versionCheck(`${agents.map(a => a.config).join('\n')}\n${repoLauncher}`, mcpConfig, installed, setup, gate, repoLauncher ? throughNpx(cwd, readLauncher(repoLauncher)?.pin) : false);
    const binary = hookBinaryCheck(cwd, hookText, setup);
    const codex = codexTrustCheck(cwd, agents.find(a => a.name === 'Codex')?.config ?? '', at => ago(at, now));
    return [
        configCheck(cwd, personal),
        editCheck(agents, now, events, setup),
        stopCheck(agents.map(a => a.config).join('\n'), now, events, setup),
        ...(codex ? [codex] : []),
        mcpCheck(mcpConfig, now, calls, nameTaken(readUser)),
        ...(version ? [version] : []),
        ...(binary ? [binary] : []),
        ...(rigourHooksIgnored(read) ? [windsurfFileCheck(windsurfFile, setup)] : []),
        ...githubWorkflowChecks(cwd),
    ];
}

/**
 * Each agent with Rigour-capable hooks that has a hook config here (the project's, or the machine's for a personal
 * install), and that config's text: what setup and Studio's coverage read to say which hooks an agent runs.
 */
export function agentHookConfigs(cwd: string): Array<{ name: string; config: string }> {
    const read = readFrom(cwd);
    const home = enabledHere(cwd) ? readUser : () => '';
    // Devin Desktop (formerly Windsurf) reads one project file: the agent's config is that one, named in the check.
    const windsurfFile = liveWindsurfHooks(read);
    return [
        { name: 'Claude Code', config: read('.claude/settings.json') + read('.claude/settings.local.json') + home('.claude/settings.json') },
        { name: 'Codex', config: read(CODEX_HOOKS) + home(CODEX_HOOKS) },
        { name: 'Cursor', config: read('.cursor/hooks.json') + home('.cursor/hooks.json') },
        { name: `Windsurf (${windsurfFile})`, config: read(windsurfFile) + home('.codeium/windsurf/hooks.json') },
        { name: 'Cline', config: ['PostToolUse', 'PreToolUse'].map(hook => read(`.clinerules/hooks/${hook}`) + home(`Documents/Cline/Hooks/${hook}`)).join('') },
    ].filter(a => a.config);
}

/**
 * Whether the agent hooks and the MCP server run the Rigour that is installed. Each pins a version
 * (`@rigour-labs/cli@6.12.4`), so an upgrade reaches them only when `rigour setup` rewrites the pin.
 * Nothing to say when nothing pins a version (a source checkout runs its own build).
 */
function versionCheck(hooks: string, mcp: string, installed: string, setup: string, gate?: PushGatePin, npx = false): SetupCheck | undefined {
    const pins = (text: string, pkg: string) => [...new Set([...text.matchAll(new RegExp(`@rigour-labs/${pkg}@([0-9A-Za-z.-]+)`, 'g'))].map(m => m[1]))];
    const hookPins = pins(hooks, 'cli');
    const mcpPins = pins(mcp, 'mcp');
    // Before 6.13.0 a personal install's guard and the push gate were `sh -c '…'` wrappers: PowerShell cannot run them.
    const wrapped = /sh -c '[^\n]*@rigour-labs\/cli@/.test(hooks);
    const staleGate = gate?.pins.find(pin => pin.version !== installed);
    if (!hookPins.length && !mcpPins.length && !gate?.pins.length) return undefined;
    // Pinned to the installed version is not the same as running an installed copy: say which the committed hooks do.
    const name = 'Agent hooks and tools are pinned to the installed version';
    const stale = [
        ...(wrapped ? ['hooks run through a shell wrapper PowerShell cannot run'] : []),
        ...hookPins.filter(v => v !== installed).map(v => `hooks run ${v}`),
        ...mcpPins.filter(v => v !== installed).map(v => (/^\d+$/.test(v) || v === 'latest' ? `the MCP server floats on @${v}` : `the MCP server runs ${v}`)),
        ...(staleGate ? [`the push gate in ${gate!.file} runs ${staleGate.version}`] : []),
    ];
    // A tracked script is rewritten only by a team setup; a personal install never writes it, so its fix is the line to paste.
    const others = stale.length > (staleGate ? 1 : 0);
    const paste = staleGate && `in ${gate!.file} replace Rigour's line with: ${staleGate.line.replace(/@rigour-labs\/cli@[0-9A-Za-z.-]+/, `@rigour-labs/cli@${installed}`)}`;
    const fix = !staleGate || !gate!.tracked ? setup : gate!.personal ? (others ? `${setup}, then ${paste}` : paste!) : 'rigour setup --team';
    return stale.length
        ? { id: 'version', name, state: 'broken', detail: `${stale.join(', ')}; installed is ${installed}`, fix }
        : { id: 'version', name, state: 'working', detail: npx ? `${installed}; the committed hooks run it through npx (a download when not cached), since no install of it is in this clone or on PATH: npm install -D @rigour-labs/cli@${installed} makes them start fast` : installed };
}

interface PushGatePin { file: string; pins: Array<{ version: string; line: string }>; tracked: boolean; personal: boolean; text: string }

/**
 * Rigour's push-gate line wherever git runs it (a husky script, an in-tree hooksPath script, .git/hooks), and the
 * versions it pins. `tracked`: a script in the working tree, which only `rigour setup --team` rewrites.
 */
function pushGateIn(cwd: string, personal: boolean): PushGatePin | undefined {
    const target = pushHookTarget(cwd);
    if (!target || target.managed === 'outside') return undefined;
    let text = '';
    try { text = fs.readFileSync(target.file, 'utf8'); } catch { return undefined; }
    const top = path.relative(cwd, target.file);
    return { file: top && !top.startsWith('..') ? top : target.file, pins: gatePins(text), tracked: !!target.managed, personal, text };
}

/** What the repository's launcher loader names: the hooks that carry it run the committed launcher. */
const REPO_LOADER_MARK = ".rigour','bin','rigour.mjs'";

/**
 * Whether the committed launcher, pinned to `pin`, would run through npx here: no Rigour of that version in the
 * clone's node_modules or on PATH (as launcher.ts looks for one).
 */
function throughNpx(cwd: string, pin: string | undefined): boolean {
    if (!pin) return false;
    const versionAt = (pkg: string) => { try { return JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version; } catch { return undefined; } };
    const pkgs = [path.join(cwd, 'node_modules', '@rigour-labs', 'cli')];
    for (const bin of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
        try {
            const link = fs.realpathSync(path.join(bin, 'rigour'));
            if (/[\\/]dist[\\/]bin\.js$/.test(link)) pkgs.push(path.dirname(path.dirname(link)));
        } catch { /* not here */ }
        pkgs.push(path.join(bin, 'node_modules', '@rigour-labs', 'cli'), path.join(bin, '..', 'lib', 'node_modules', '@rigour-labs', 'cli'));
    }
    return !pkgs.some(pkg => versionAt(pkg) === pin && fs.existsSync(path.join(pkg, 'dist', 'bin.js')));
}

/**
 * Whether every hook finds the Rigour it runs: an install by its path (hooks from before the launcher), the machine's
 * launcher and the install it names, the repository's committed launcher. A path that is gone (`npm uninstall -g`,
 * another Node version under nvm, a cleaned store) is named, with what the hooks do instead. Undefined when no hook
 * runs Rigour by a path.
 */
function hookBinaryCheck(cwd: string, hooks: string, setup: string): SetupCheck | undefined {
    const name = 'Hooks find the Rigour they run';
    const problems: string[] = [];
    let found = false;
    for (const match of hooks.matchAll(/\bnode\s+(?:"([^"]+)"|([^\s"-][^\s"]*))\s+hooks\s/g)) {
        // Read from settings.json's text, a Windows path keeps JSON's doubled backslashes: undo them.
        const script = (match[1] ?? match[2]).replace(/\\\\/g, '\\');
        if (!/rigour/i.test(script)) continue;
        found = true;
        if (!fs.existsSync(script)) problems.push(`hooks run ${script}, which is gone: every hook and push there fails`);
    }
    for (const match of hooks.matchAll(/const s='([^']+)'/g)) {
        const file = match[1].replace(/\\x27/g, "'");
        found = true;
        if (!fs.existsSync(file)) {
            problems.push(`hooks run Rigour's launcher ${file}, which is gone: they say so and do nothing`);
            continue;
        }
        const recorded = readLauncher(fs.readFileSync(file, 'utf8'))?.recorded;
        if (recorded && !fs.existsSync(recorded)) problems.push(`the launcher runs ${recorded}, which is gone (uninstalled, or another Node version is active): hooks fall back to Rigour on PATH, else npx, and say so on every call`);
    }
    if (hooks.includes(REPO_LOADER_MARK)) {
        found = true;
        if (!fs.existsSync(path.join(cwd, REPO_LAUNCHER))) problems.push(`the committed hooks run ${REPO_LAUNCHER}, which this checkout does not have: they do nothing`);
    }
    if (!found) return undefined;
    const problem = [...new Set(problems)];
    return problem.length
        ? { id: 'hook-binary', name, state: 'broken', detail: problem.join('; '), fix: problem.some(p => p.includes(REPO_LAUNCHER)) ? 'rigour setup --team, then commit .rigour/bin/rigour.mjs' : setup }
        : { id: 'hook-binary', name, state: 'working', detail: 'every hook finds the Rigour it runs' };
}

/** Rigour's Windsurf hooks are only in the legacy file, which Devin Desktop ignores while `.devin/hooks.json` defines hooks. */
function windsurfFileCheck(live: string, setup: string): SetupCheck {
    return {
        id: 'windsurf-file', name: 'Windsurf hooks are in the file Devin Desktop reads', state: 'broken',
        detail: `Rigour's hooks are only in ${WINDSURF_HOOKS}; Devin Desktop reads ${live} and ignores ${WINDSURF_HOOKS}, so no Cascade write is checked`,
        fix: setup,
    };
}

function configCheck(cwd: string, personal: boolean): SetupCheck {
    if (fs.existsSync(path.join(cwd, 'rigour.yml'))) return { id: 'config', name: 'Project settings', state: 'working', detail: 'rigour.yml' };
    return personal
        ? { id: 'config', name: 'Project settings', state: 'working', detail: 'Personal install: Rigour\'s defaults, switched on for this repository (nothing committed)' }
        : { id: 'config', name: 'Project settings', state: 'missing', detail: 'No rigour.yml: Rigour uses its defaults', fix: 'rigour setup' };
}

/** Whether a hook config runs Rigour after an edit, or at the finish: by the command for it, or by the one that does every moment (Codex's). */
export function runsAt(config: string, what: 'check' | 'stop'): boolean {
    return config.includes(`hooks ${what}`) || (/\bhooks run --tool codex\b/.test(config) && config.includes(what === 'check' ? '"PostToolUse"' : '"Stop"'));
}

/** One check for every agent's edit hook: events do not say which agent fired them, so counts are not split. */
function editCheck(agents: Array<{ name: string; config: string }>, now: Date, events: AgentEvent[], setup: string): SetupCheck {
    const wired = agents.filter(a => runsAt(a.config, 'check'));
    const name = wired.length ? `Checks ${listOf(wired.map(a => a.name))} as it writes` : 'Checks your agent as it writes';
    if (wired.length === 0) return { id: 'edit', name, state: 'missing', detail: 'No edit hook configured', fix: setup };
    const broken = wired.find(a => isOldEditHook(a.config));
    if (broken) {
        // setup rewrites Rigour's own entries where they live (the project, or the machine for a personal install).
        return { id: 'edit', name, state: 'broken', detail: `The ${broken.name} hook is the old form: it reads a variable the agent never sets, so no edit is checked`, fix: setup };
    }
    return fired('edit', name, events.filter(e => e.type === 'hook_check'), now, 'edit checks');
}

function stopCheck(config: string, now: Date, events: AgentEvent[], setup: string): SetupCheck {
    const name = 'Stops an agent finishing with a known bug';
    if (!runsAt(config, 'stop')) return { id: 'stop', name, state: 'missing', detail: 'No stop hook configured', fix: setup };
    return fired('stop', name, events.filter(e => e.type === 'stop_review'), now, 'finish checks');
}

/** Which agent's user-level config holds a server named rigour that is not Rigour's (personal.ts MCP_NAME_TAKEN). */
function nameTaken(home: (rel: string) => string): string[] {
    // Every agent whose server holds the name, in one run: fixing one should not reveal the next on the run after.
    const codex = withCodexServer(home('.codex/config.toml'), { command: '', args: [] }).state === 'taken' ? ['Codex'] : [];
    return [...(([['Claude Code', '.claude.json'], ['Cursor', '.cursor/mcp.json']] as const)).filter(([, rel]) => {
        try {
            const entry = JSON.parse(home(rel) || '{}')?.mcpServers?.rigour;
            return !!entry && !namesRigourMcp(entry);
        } catch {
            return false; // not JSON: not Rigour's to judge
        }
    }).map(([agent]) => agent as string), ...codex];
}

function mcpCheck(mcpJson: string, now: Date, calls: ContextEvent[], taken: string[] = []): SetupCheck {
    const name = 'Rigour tools for agents (MCP)';
    if (taken.length) return { id: 'mcp', name, state: 'broken', detail: `${listOf(taken)}: ${MCP_NAME_TAKEN}`, fix: 'rename the other server, then rigour setup' };
    if (!mcpJson.includes('rigour') && calls.length === 0) {
        return { id: 'mcp', name, state: 'missing', detail: 'Agents cannot ask Rigour for review tasks or lessons', fix: `claude mcp add --scope user rigour -- ${[resolveMCPServerConfig().command, ...resolveMCPServerConfig().args].join(' ')}` };
    }
    const asEvents = calls.map(c => ({ type: 'tool_call', timestamp: c.createdAt ? new Date(c.createdAt).toISOString() : undefined }));
    return fired('mcp', name, asEvents, now, 'tool calls');
}

/** Configured; "working" when it fired in the last week, with how often and how recently. */
function fired(id: string, name: string, seen: AgentEvent[], now: Date, what: string): SetupCheck {
    const recent = seen.filter(e => e.timestamp && now.getTime() - Date.parse(e.timestamp) <= WEEK_MS);
    const last = seen.map(e => e.timestamp ?? '').sort().pop();
    if (recent.length === 0) {
        return { id, name, state: 'set up', detail: last ? `Configured; last fired ${ago(last, now)}` : 'Configured; has not fired here yet' };
    }
    const noun = recent.length === 1 ? what.replace(/s$/, '') : what;
    return { id, name, state: 'working', detail: `${recent.length} ${noun} this week · last ${ago(last!, now)}` };
}

function ago(at: string, now: Date): string {
    const minutes = Math.round((now.getTime() - Date.parse(at)) / 60_000);
    if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function listOf(names: string[]): string {
    return names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
