/**
 * How each tool is started for one session, and how its end is read. Every flag here is one its own documentation names;
 * README.md says which page. The same command line starts a session with Rigour and one without.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PERMISSION_HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'permission-hook.mjs');
/** Nothing further can run after one of these: the person has to sign in, or wait. */
const STOPS_ALL = /log ?in|logged|sign(?:ed)? ?in|authenticat|unauthori[sz]ed|\b40[13]\b|\b429\b|limit|quota|billing|credit|payment|on hold/i;

const events = out => out.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
/** What went wrong, and whether it ends the whole run. */
const problem = said => ({ problem: said.replace(/\s+/g, ' ').trim().slice(0, 400), stopsAll: STOPS_ALL.test(said) });
const toml = value => JSON.stringify(value);

const settingsOf = stage => path.join(stage.logs, 'claude-settings.json');

/** The sandbox for its shell commands, no network in it, and the person at its permission prompt. */
function writeClaudeSettings(stage) {
    const about = path.join(stage.logs, 'person.json');
    fs.writeFileSync(about, JSON.stringify({ work: stage.work, allowed: stage.spec.allowed, log: path.join(stage.logs, 'person.jsonl') }));
    fs.writeFileSync(settingsOf(stage), JSON.stringify({
        sandbox: {
            enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
            filesystem: { allowWrite: [stage.repo, stage.state] }, network: { strictAllowlist: true },
        },
        hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: `"${process.execPath}" "${PERMISSION_HOOK}" "${about}"`, timeout: 30 }] }] },
    }, null, 2));
}

const claude = {
    name: 'Claude Code', bin: 'claude', headless: true,
    signedIn: { args: ['auth', 'status'], hint: 'claude auth login' },
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    before: writeClaudeSettings,
    args: ({ stage, prompt, session, resume, model }) => [
        '-p', prompt, '--output-format', 'stream-json', '--verbose', ...(resume ? ['--resume', resume] : ['--session-id', session]),
        '--setting-sources', 'project', '--settings', settingsOf(stage), '--strict-mcp-config', '--permission-mode', 'acceptEdits', ...(model ? ['--model', model] : []),
    ],
    end({ out, err, code }) {
        const result = events(out).filter(event => event.type === 'result').at(-1);
        if (!result) return problem(err || out || `it ended with code ${code} and no result`);
        return result.is_error ? problem(String(result.result ?? result.subtype)) : { said: String(result.result ?? ''), session: result.session_id };
    },
};

const codex = {
    name: 'Codex', bin: 'codex', headless: true,
    signedIn: { args: ['login', 'status'], hint: 'codex login' },
    env: {},
    args: ({ stage, prompt, resume, model }) => {
        const trusted = [...new Set([stage.repo, stage.work])].map(dir => `${toml(dir)} = { trust_level = "trusted" }`).join(', ');
        return [
            'exec', '--json', '--sandbox', 'workspace-write', '--cd', stage.work, '--ignore-user-config',
            '-c', `projects={ ${trusted} }`, '-c', `sandbox_workspace_write.writable_roots=${toml([stage.repo, stage.state])}`,
            ...(stage.withRigour ? ['--dangerously-bypass-hook-trust'] : []), ...(model ? ['--model', model] : []),
            ...(resume ? ['resume', resume] : []), prompt,
        ];
    },
    end({ out, err, code }) {
        const all = events(out);
        const failed = all.filter(event => event.type === 'turn.failed' || event.type === 'error').at(-1);
        if (code !== 0 || !all.some(event => event.type === 'turn.completed')) return problem(failed?.error?.message ?? failed?.message ?? (err || `it ended with code ${code}`));
        const said = all.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message').at(-1);
        return { said: said?.item.text ?? '', session: all.find(event => event.type === 'thread.started')?.thread_id };
    },
};

const cursor = {
    name: 'Cursor', bin: 'cursor-agent', headless: false,
    signedIn: { args: ['status'], hint: 'cursor-agent login' },
    env: {},
    args: ({ stage, prompt, model }) => ['--workspace', stage.work, ...(model ? ['--model', model] : []), prompt],
    /** Its window was the person's: they are asked how it ended (session.mjs). */
    end: () => ({ said: '' }),
};

export const TOOLS = { claude, codex, cursor };

/**
 * Hooks of the person's own that a Codex session with Rigour would run without having been trusted, since the flag that
 * lets a script run Rigour's runs every enabled one. Rigour's own stay silent in a repository nobody switched on.
 */
export function otherCodexHooks(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
    const file = path.join(home, 'hooks.json');
    try {
        const { hooks = {} } = JSON.parse(fs.readFileSync(file, 'utf8'));
        const others = Object.values(hooks).flat().flatMap(group => group.hooks ?? []).filter(hook => !/rigour/i.test(`${hook.command}`));
        return others.length ? `${file} has ${others.length} hook(s) that are not Rigour's` : undefined;
    } catch {
        return undefined;
    }
}
