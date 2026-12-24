/**
 * Reviewer adapters: the person's own coding-agent CLIs, each run headless and read-only on the
 * same prompt (a judge whose sandbox was verified may run scratch code with review.reviewer.run_code: run-code.ts). `review.reviewer.reviewers` is the contract (an explicit list, any vendors); the
 * mode picks among it: `single` runs the first available (the default, and the fastest), `cross`
 * prefers a vendor not on the commits' Co-Authored-By trailers, `full` runs two vendors and the
 * verdicts are merged. Which mode earns its minutes is decided by the backtest ledger, which
 * records the reviewer behind each catch, not by preference.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { leaveCheckoutOffPath } from '../../utils/command-path.js';
import { defaultExec, type Exec } from './exec.js';
import { claudeRunCost } from './claude-cost.js';
import { MIN_RUN_USD } from './caps.js';
import { HOST_SERVER, HOST_TOOLS_KEY } from './host-tools.js';
import { claudeSandbox, CODEX_RUN_CODE, codexWritable, LINUX_FLOOR, runCodePlatformRefusal, type SandboxPlace } from './judge-sandbox.js';

export type ReviewerName = 'claude' | 'cursor' | 'codex' | 'api';
export type Vendor = 'anthropic' | 'cursor' | 'openai' | 'google' | 'other';
export type ReviewMode = 'single' | 'cross' | 'full';

/**
 * How one run is asked for. With `runCode`, `place` is where it works (its copy, and the repository it was made from),
 * and `codexConfig` the person's own model settings as overrides (codex runs without its config.toml then).
 */
export interface ArgOptions {
    reasoning?: 'low' | 'medium' | 'high'; version?: string; runCode?: boolean; place?: SandboxPlace; codexConfig?: string[];
    /** What this run may still spend under review.reviewer.max_usd_per_review: a judge that can stop itself there is told to. */
    budgetUsd?: number;
    /** Where the host's tools are served to this review's judges (host-tools.ts); the key is in the judge's environment. */
    hostToolsUrl?: string;
}

export interface Adapter {
    vendor: Vendor;
    binary: string;
    /** The command line for one review: the prompt is passed as text, never through a shell. */
    args(prompt: string, model: string | undefined, options?: ArgOptions): string[];
    /** The reviewer's final message and, when the CLI reports them, what the run cost and the tokens it used. */
    answer(stdout: string): { text: string } & Spend;
    /** Variables the judge runs with, on top of what it inherits: what keeps a person's own instructions out of it. */
    env?: Record<string, string>;
    /** What this judge still reads from outside the repository on this machine (a person's own config), or undefined: said on the record, never hidden. `env` is what the judge runs with on top of this process's (a profile's Codex home). */
    outsideRepo?(home: string, version: string | undefined, env?: Record<string, string>): string | undefined;
    /**
     * Why this judge may not run code (review.reviewer.run_code), or undefined when it may: only a judge whose sandbox was
     * verified with a real run (no write outside its throwaway copy, no network, a scratch test runs; docs/REVIEWER.md).
     */
    runCodeRefusal(version: string | undefined): string | undefined;
    /**
     * Why this judge may not review at all here, or undefined when it may: one that cannot be kept from the reviewed
     * repository's own config. `untrusted`: an independent or CI review, of code its author may have written to attack it.
     */
    reviewRefusal?(version: string | undefined, untrusted: boolean): string | undefined;
}

/** What a run used: dollars when the CLI reports them (Claude Code, repriced by Rigour where it can), tokens otherwise (Codex reports only tokens). */
export interface Spend {
    costUsd?: number; tokens?: Tokens; trace?: RunTrace;
    /** The run was stopped by the review's cost cap (--max-budget-usd, or the API judge's own stop): not asked again. */
    stoppedAtCap?: boolean;
}

/**
 * Where a run's tokens went, turn by turn, and what each tool call read: measurement only, never a
 * decision. `category` is filled in by the reviewer, which knows its own input files and the change.
 */
export interface RunTrace {
    turns: number;
    usage: { input: number; cacheRead: number; cacheWrite: number; output: number };
    calls: Array<{ turn: number; tool: string; target: string; resultChars: number; category?: 'rigour-input' | 'changed-file' | 'other-file' | 'git' | 'search' | 'other' }>;
}
/** `input` is every input token; `cacheRead` and `cacheWrite` are the parts of it read from and written to the cache. */
export interface Tokens { input: number; output: number; cacheRead?: number; cacheWrite?: number }

/** Input tokens with the cache's share of them, when there is one. */
function withCache(fresh: unknown, cacheRead: unknown, cacheWrite: unknown, output: unknown): Tokens {
    const read = n(cacheRead);
    const write = n(cacheWrite);
    return { input: n(fresh) + read + write, output: n(output), ...(read ? { cacheRead: read } : {}), ...(write ? { cacheWrite: write } : {}) };
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The Claude Code version the judge's isolation was verified in: the memory switches (below it, a judge may still load
 * a person's CLAUDE.md) and `--tools`, which loads only the tools a judge uses. Measured on 2.1.285 with Rigour's judge
 * flags: 24 built-in tools and 16,135 input tokens for a one-word answer, 4 tools and 5,863 with `--tools`; the rest
 * (SendMessage, ListAgents, CronCreate, Workflow, WebFetch, WebSearch…) were allowed by nothing yet sent with every turn.
 */
const CLAUDE_MEMORY_ISOLATION = '2.1.285';

/**
 * Read-only: no shell at all. "Read-only" git commands are not: `git grep -O<cmd>` (--open-files-in-pager) runs a command
 * and `git log --output=<file>` writes one, and Claude Code's `Bash(git grep:*)` rules match a prefix, so no rule can
 * refuse a flag later in the line; with Bash loaded, Claude Code also runs its own read-only commands (ls, cat) unasked.
 * The change is given as a file (full.diff) and the tree is read with Read, Grep and Glob.
 */
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];
/** With run_code: any shell command, every one inside the sandbox below; the file tools still cannot write. */
const RUN_CODE_TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];

/** A read-only codex judge: no config.toml (and so no project trust) and no execpolicy rules, its own or the repository's. */
const CODEX_READ_ONLY = ['--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only'];

/** The host's tools for one codex run. `required`: a codex that cannot reach them fails, it does not review without them. */
const codexHostTools = (url: string) => [['url', url], ['bearer_token_env_var', HOST_TOOLS_KEY], ['default_tools_approval_mode', 'approve'], ['required', true]]
    .flatMap(([key, value]) => ['-c', `mcp_servers.${HOST_SERVER}.${key}=${JSON.stringify(value)}`]);

/** A model Claude Code prices at its own rates: its default (no model named) or a bare Anthropic id, never a gateway's. */
function pricedByClaudeCode(model: string | undefined): boolean {
    // Its own aliases (sonnet, opus, haiku, with a [1m] context suffix) too: Claude Code resolves and prices them itself.
    return model === undefined || /^claude-[\w.-]+(?:\[1m\])?$/.test(model.trim()) ||/^(?:sonnet|opus|haiku|default|opusplan)(?:\[1m\])?$/i.test(model.trim());
}

/** A dollar budget as Claude Code reads it, never below a cent (the reviewer starts no run on less: caps.ts MIN_RUN_USD). */
function budgetArg(usd: number): string {
    return Math.max(MIN_RUN_USD, Math.floor(usd * 10_000) / 10_000).toString();
}

/** `version` (a CLI's `--version` line) is the floor or later; an unreadable one is not. */
function atLeast(version: string | undefined, floor: string): boolean {
    const found = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
    if (!found) return false;
    const at = found.slice(1).map(Number);
    const want = floor.split('.').map(Number);
    const i = at.findIndex((part, j) => part !== want[j]);
    return i < 0 || at[i] > want[i];
}

/** Rigour's own hooks stay out of a judge that may load the person's: it is briefed by its prompt and held by no one. */
const IS_JUDGE = { RIGOUR_JUDGE: '1' };

export const ADAPTERS: Record<ReviewerName, Adapter> = {
    claude: {
        vendor: 'anthropic',
        binary: 'claude',
        // Isolated: no MCP servers, no hooks, no user or repository settings (an output style or permission
        // of the author's session must not shape the reviewer), read-only tools.
        args: (prompt, model, options) => [
            '-p', prompt,
            ...(model ? ['--model', model] : []),
            '--output-format', 'stream-json', '--verbose', // every turn's usage and tool calls, for the run's trace
            '--max-turns', '80',
            // The review's cost cap, held inside the run: Claude Code stops once it has spent this much.
            // Only for a model Claude Code prices itself: a gateway's id (`anthropic/claude-haiku-5.5`) is priced at another
            // model's rates, many times the bill (claude-cost.ts), and the run would stop after cents.
            ...(options?.budgetUsd !== undefined && atLeast(options.version, CLAUDE_MEMORY_ISOLATION) && pricedByClaudeCode(model) ? ['--max-budget-usd', budgetArg(options.budgetUsd)] : []),
            '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: options?.hostToolsUrl ? { [HOST_SERVER]: { type: 'http', url: options.hostToolsUrl, headers: { Authorization: `Bearer \${${HOST_TOOLS_KEY}}` } } } : {} }),
            // No settings file of the repository under review is read: its .claude/settings.json could run an apiKeyHelper
            // or a hook on this machine (an empty --settings hooks object does not replace them) or allow it more tools.
            // Running code: --restricted reads no settings file and confines the file tools to the working directory;
            // --settings, with the sandbox, still applies. Read-only: no setting source at all, so the file tools still
            // reach Rigour's inputs outside the checkout. No session is kept: each review would leave a project of its
            // own under ~/.claude (a copy is a new path every run).
            ...(options?.runCode ? ['--restricted', '--no-session-persistence'] : ['--setting-sources', '', ...(atLeast(options?.version, CLAUDE_MEMORY_ISOLATION) ? ['--no-session-persistence'] : [])]),
            '--settings', JSON.stringify({ hooks: {}, outputStyle: 'default', ...(options?.runCode ? { sandbox: claudeSandbox(options.place ?? { copy: process.cwd(), repo: process.cwd() }) } : {}) }),
            // Below the verified version, or when it cannot be read, the CLI may not know --tools: today's args, said on the record.
            ...(atLeast(options?.version, CLAUDE_MEMORY_ISOLATION) ? ['--tools', ...(options?.runCode ? RUN_CODE_TOOLS : READ_ONLY_TOOLS)] : []),
            '--allowedTools', ...(options?.runCode ? RUN_CODE_TOOLS : READ_ONLY_TOOLS), ...(options?.hostToolsUrl ? [`mcp__${HOST_SERVER}`] : []),
            '--disallowedTools', 'Edit', 'Write', 'NotebookEdit', ...(options?.runCode ? ['Bash(git push:*)', 'Bash(git commit:*)'] : ['Bash']),
        ],
        // Below the version its isolation was verified in, `--setting-sources ""` and the memory switches may not hold:
        // a repository's settings could run on this machine, so the judge is not run at all.
        reviewRefusal: version => atLeast(version, CLAUDE_MEMORY_ISOLATION) ? undefined : `claude ${version?.trim() || '(version unknown)'} skipped: its isolation from the reviewed repository's own settings is verified on Claude Code ${CLAUDE_MEMORY_ISOLATION} or later; update Claude Code`,
        // No memory file loads itself: not ~/.claude/CLAUDE.md, not one in a folder above the repository, not the repository's
        // own (the judge reads the repository's rules as files, as Rigour's prompt tells every judge to), and no auto-memory.
        // Claude Code's own safe mode uses the same switch. What the judge knows is the repository and what Rigour gives it.
        env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        // An older Claude Code ignores those switches without a word and loads the memory files anyway, and is not given
        // --tools: below the version they were verified in, or when the version cannot be read, the record says so.
        outsideRepo: (_home, version) => {
            if (atLeast(version, CLAUDE_MEMORY_ISOLATION)) return undefined;
            const found = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
            return `claude ${found?.[0] ?? '(version unknown)'}: memory isolation unverified and every built-in tool loaded (needs ${CLAUDE_MEMORY_ISOLATION} or later)`;
        },
        answer: stdout => claudeAnswer(stdout),
        runCodeRefusal: version => {
            const floor = process.platform === 'linux' ? LINUX_FLOOR.claude : CLAUDE_MEMORY_ISOLATION;
            return atLeast(version, floor) ? runCodePlatformRefusal('claude') : `its sandbox is verified on Claude Code ${floor} or later${process.platform === 'linux' ? ' on Linux' : ''}, and this is ${version?.trim() || 'an unknown version'}`;
        },
    },
    cursor: {
        vendor: 'cursor',
        binary: 'cursor-agent',
        // Ask mode is read-only and cannot run git: every input the prompt names is a file. It reads ~/.cursor (rules, MCP
        // servers, hooks) whatever CURSOR_CONFIG_DIR says: under a profile it runs only when the profile allows it.
        outsideRepo: () => 'cursor also reads your own Cursor rules and settings',
        env: IS_JUDGE,
        // Verified on 2026.10.19 with `--sandbox enabled`: home writes and example.com were refused, but /tmp and $TMPDIR
        // writes were not, and no switch narrows them; its network rules are the person's own Cursor settings.
        runCodeRefusal: () => "cursor's sandbox lets commands write to /tmp and $TMPDIR outside the throwaway copy, and no switch narrows it",
        // It runs with --trust (headless, it asks otherwise), so the workspace's own .cursor hooks and MCP servers may load:
        // never for code from someone else (an independent or CI review). Not verified either way: it needs a login.
        reviewRefusal: (_version, untrusted) => untrusted ? "cursor skipped: it trusts the workspace it reviews (--trust), so a pull request's own .cursor hooks or MCP servers could run, and this is an independent or CI review" : undefined,
        args: (prompt, model) => ['-p', '--print', '--output-format', 'json', '--trust', '--mode', 'ask', '--model', model ?? 'auto', prompt],
        answer: stdout => {
            try {
                const pick = (o: any): string => typeof o === 'string' ? o : o && typeof o === 'object' ? (Array.isArray(o) ? pick(o[o.length - 1]) : String(o.result ?? o.text ?? o.content ?? o.message ?? '')) : '';
                return { text: pick(JSON.parse(stdout)) };
            } catch {
                return { text: stdout };
            }
        },
    },
    codex: {
        vendor: 'openai',
        binary: 'codex',
        // Read-only too, codex runs without its config.toml (--ignore-user-config): with it, a repository the person trusts
        // has its committed .codex/config.toml loaded, and that file's MCP server commands run outside the sandbox. The
        // person's model and provider come back as `-c` overrides (codex-model.ts codexReadOnly). It still reads its home's
        // AGENTS.md: the record says so when one exists. Under a profile, codex runs only in the profile's own Codex home,
        // or not at all (judge-isolation.ts).
        outsideRepo: (home, _version, env) => {
            const dir = env?.CODEX_HOME || process.env.CODEX_HOME?.trim() || path.join(home, '.codex');
            const file = path.join(dir, 'AGENTS.md');
            return fs.existsSync(file) ? `codex also reads ${file}` : undefined;
        },
        env: IS_JUDGE,
        runCodeRefusal: version => process.platform === 'linux' && !atLeast(version, LINUX_FLOOR.codex) ? `its sandbox is verified on codex-cli ${LINUX_FLOOR.codex} or later on Linux, and this is ${version?.trim() || 'an unknown version'}` : runCodePlatformRefusal('codex'),
        args: (prompt, model, options) => ['exec', ...(options?.runCode ? [...CODEX_RUN_CODE, ...codexWritable(options.place)] : CODEX_READ_ONLY), ...(options?.codexConfig ?? []), ...(options?.hostToolsUrl ? codexHostTools(options.hostToolsUrl) : []), '--json', ...(model ? ['--model', model] : []), '-c', `model_reasoning_effort=${options?.reasoning ?? 'high'}`, prompt],
        // `codex exec --json` streams events; the last text-bearing one carries the answer.
        // Warnings arrive as `error` items with a `message`, not `text`, so they are never taken for the answer.
        // `turn.completed` carries the tokens (Codex reports no dollars).
        answer: stdout => {
            let text = '';
            let tokens: Tokens | undefined;
            for (const line of stdout.split('\n').filter(Boolean)) {
                try {
                    const event = JSON.parse(line);
                    const candidate = event?.item?.text ?? event?.msg?.message ?? event?.text;
                    if (typeof candidate === 'string') text = candidate;
                    // input_tokens counts the cached ones too (OpenAI's usage): cacheRead is the part of it read from the cache.
                    if (event?.type === 'turn.completed' && event.usage) tokens = { input: n(event.usage.input_tokens), output: n(event.usage.output_tokens) + n(event.usage.reasoning_output_tokens), ...(n(event.usage.cached_input_tokens) ? { cacheRead: n(event.usage.cached_input_tokens) } : {}) };
                } catch {
                    // not an event line
                }
            }
            return { text: text || stdout, ...(tokens ? { tokens } : {}) };
        },
    },
    api: {
        // A model API, not a CLI: reviewer.ts runs the loop (api-judge.ts); the answer is the loop's JSON.
        vendor: 'other',
        binary: 'api',
        args: () => [],
        runCodeRefusal: () => 'an API judge runs no commands',
        answer: stdout => {
            try {
                const parsed = JSON.parse(stdout);
                const u = parsed.usage ?? {};
                return {
                    text: String(parsed.result ?? ''),
                    ...(typeof parsed.cost_usd === 'number' ? { costUsd: parsed.cost_usd } : {}),
                    tokens: withCache(u.input, u.cacheRead, u.cacheWrite, u.output),
                    ...(parsed.trace ? { trace: parsed.trace } : {}),
                    ...(parsed.stopped_at_cap === true ? { stoppedAtCap: true } : {}),
                };
            } catch {
                return { text: stdout };
            }
        },
    },
};

export function isReviewerName(name: string): name is ReviewerName {
    return name in ADAPTERS;
}

export interface Installed { binary: string; version: string }

/** Where a CLI tends to be installed besides PATH: a global npm prefix, Homebrew, a user-local bin, the agent's own installer. */
const EXTRA_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin'), path.join(os.homedir(), '.claude', 'local')];

/**
 * The newest installed copy of the adapter's CLI, or undefined when none is. Several copies are
 * common (an old global npm install first on PATH, a current one from Homebrew), and the old one
 * refuses current models, so the version decides, not PATH order. Never a copy the checkout carries (command-path.ts).
 */
export async function resolveAdapter(adapter: Adapter, cwd: string, exec: Exec): Promise<Installed | undefined> {
    if (adapter.binary === 'api') return undefined; // never a binary: reviewer.ts installs it from review.reviewer.api
    leaveCheckoutOffPath(cwd);
    const names = process.platform === 'win32' ? [`${adapter.binary}.cmd`, `${adapter.binary}.exe`, adapter.binary] : [adapter.binary];
    const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_BIN_DIRS].filter(Boolean);
    const candidates = new Set<string>();
    for (const dir of dirs) {
        for (const name of names) {
            const candidate = path.join(dir, name);
            if (executable(candidate)) candidates.add(candidate);
        }
    }
    let best: Installed | undefined;
    for (const binary of candidates) {
        const result = await exec(binary, ['--version'], { cwd, timeoutMs: 20_000 });
        if (result.exitCode !== 0) continue;
        const version = result.stdout.trim().split('\n')[0];
        if (!best || newer(version, best.version)) best = { binary, version };
    }
    return best;
}

function executable(file: string): boolean {
    try {
        fs.accessSync(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

/** `a` carries a higher dotted version than `b` (the first such run of digits in each line). */
function newer(a: string, b: string): boolean {
    const parse = (line: string) => (line.match(/\d+(?:\.\d+)+/)?.[0] ?? '0').split('.').map(Number);
    const [x, y] = [parse(a), parse(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
    }
    return false;
}

/** Which vendors wrote the commits, from their Co-Authored-By trailers. No trailer means a person. */
export function vendorsOf(trailers: string): Set<Vendor> {
    const vendors = new Set<Vendor>();
    for (const line of trailers.toLowerCase().split('\n')) {
        if (/claude/.test(line)) vendors.add('anthropic');
        if (/cursor/.test(line)) vendors.add('cursor');
        if (/codex|openai/.test(line)) vendors.add('openai');
    }
    return vendors;
}

/**
 * The reviewers a run uses. single: the first available of the list. cross: the first available
 * whose vendor is not on the trailers, else the first available. full: that one plus the next
 * available of each other vendor, up to `judges`. Empty when none is installed.
 */
export function selectReviewers(candidates: ReviewerName[], mode: ReviewMode, authors: Set<Vendor>, available: Set<ReviewerName>, judges = 2, vendorOf: (name: ReviewerName) => Vendor = name => ADAPTERS[name].vendor): ReviewerName[] {
    const installed = candidates.filter(name => available.has(name));
    if (installed.length === 0) return [];
    let first = installed[0];
    if (mode !== 'single') first = installed.find(name => !authors.has(vendorOf(name))) ?? first;
    if (mode !== 'full') return [first];
    const chosen = [first];
    for (const name of installed) {
        if (chosen.length >= judges) break;
        if (!chosen.some(c => vendorOf(c) === vendorOf(name))) chosen.push(name);
    }
    return chosen;
}

/** The maker of an API judge's model: what the team said, else what the model's name says, else other. */
export function apiVendor(api: { model: string; vendor?: Vendor } | undefined): Vendor {
    if (!api) return 'other';
    if (api.vendor) return api.vendor;
    const model = api.model.toLowerCase();
    if (/claude|anthropic/.test(model)) return 'anthropic';
    if (/gpt|openai|^o[1-9]/.test(model)) return 'openai';
    if (/gemini|google/.test(model)) return 'google';
    return 'other';
}

/** Every reviewer Rigour can run, and whether this machine has it: what bounds the judges of a full review. */
export async function reviewerAvailability(cwd: string, exec: Exec = defaultExec): Promise<Array<{ name: ReviewerName; vendor: Vendor; binary: string; installed: boolean; version?: string }>> {
    // The CLIs only: the api judge is configured, not installed (reviewer.ts).
    return Promise.all((Object.keys(ADAPTERS) as ReviewerName[]).filter(name => ADAPTERS[name].binary !== 'api').map(async name => {
        const found = await resolveAdapter(ADAPTERS[name], cwd, exec);
        return { name, vendor: ADAPTERS[name].vendor, binary: ADAPTERS[name].binary, installed: !!found, ...(found ? { version: found.version } : {}) };
    }));
}

/**
 * Claude Code's answer: a stream of JSON events (the final `result` one carries the text and tokens), or one JSON object
 * from older runs. The cost is Rigour's own price for those tokens where it knows the model's (claude-cost.ts).
 */
function claudeAnswer(stdout: string): { text: string } & Spend {
    const events = stdout.split('\n').map(line => line.trim()).filter(line => line.startsWith('{')).flatMap(line => {
        try {
            return [JSON.parse(line)];
        } catch {
            return [];
        }
    });
    const result = events.filter(e => e?.type === 'result').at(-1) ?? (events.length === 1 ? events[0] : undefined);
    if (!result) return { text: stdout };
    const usage = result.usage;
    const trace = traceOf(events);
    const costUsd = claudeRunCost(events, result);
    return {
        text: String(result.result ?? ''),
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(usage ? { tokens: withCache(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.output_tokens) } : {}),
        ...(trace ? { trace } : {}),
        ...(result.subtype === 'error_max_budget_usd' ? { stoppedAtCap: true } : {}),
    };
}

/** The turns, their usage and the tool calls of a stream, or undefined for a single-object answer. */
function traceOf(events: any[]): RunTrace | undefined {
    const assistant = events.filter(e => e?.type === 'assistant' && e.message);
    if (assistant.length === 0) return undefined;
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    const calls: RunTrace['calls'] = [];
    const byId = new Map<string, RunTrace['calls'][number]>();
    let turn = 0;
    const seen = new Set<string>();
    for (const e of events) {
        if (e?.type === 'assistant' && e.message) {
            // One model call can arrive as several events (one per content block) sharing its id: count its usage once.
            const id = String(e.message.id ?? `turn-${turn}`);
            if (!seen.has(id)) {
                seen.add(id);
                turn++;
                const u = e.message.usage ?? {};
                usage.input += n(u.input_tokens);
                usage.cacheRead += n(u.cache_read_input_tokens);
                usage.cacheWrite += n(u.cache_creation_input_tokens);
                usage.output += n(u.output_tokens);
            }
            for (const block of e.message.content ?? []) {
                if (block?.type !== 'tool_use') continue;
                const input = block.input ?? {};
                const call = { turn, tool: String(block.name ?? ''), target: String(input.file_path ?? input.path ?? input.pattern ?? input.command ?? '').slice(0, 300), resultChars: 0 };
                calls.push(call);
                byId.set(String(block.id), call);
            }
        } else if (e?.type === 'user' && e.message) {
            for (const block of e.message.content ?? []) {
                if (block?.type !== 'tool_result') continue;
                const call = byId.get(String(block.tool_use_id));
                if (!call) continue;
                const content = block.content;
                call.resultChars = typeof content === 'string' ? content.length : Array.isArray(content) ? content.reduce((sum: number, c: any) => sum + String(c?.text ?? '').length, 0) : 0;
            }
        }
    }
    return { turns: turn, usage, calls };
}
