/**
 * Rigour's MCP server in Codex's `config.toml`. The file is the person's, with their comments and order, and there is no
 * TOML writer here: Rigour adds one table of its own at the end, which TOML allows after anything, changes only lines
 * inside it later, and takes exactly it back out. A file that defines the servers another way is left alone.
 */
import fs from 'fs';
import path from 'path';
import { namesRigourMcp, recordCreated } from './install-record.js';

const NOTE = '# Rigour\'s tools for agents: added by `rigour setup`, taken out by `rigour uninstall`.';
const TABLE = '[mcp_servers.rigour]';
/** This server's table, or one inside it (its `env`), however its name is quoted. */
const OURS = /^\s*\[\s*mcp_servers\s*\.\s*(?:rigour|"rigour"|'rigour')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const ANY_TABLE = /^\s*\[/;
/** Servers defined as one value (`mcp_servers = { … }`, `mcp_servers.rigour = …`): a table for one beside it would not parse. */
const INLINE = /^\s*(?:mcp_servers|"mcp_servers")\s*(?:=|\.\s*(?:rigour|"rigour"|'rigour')\s*[.=])/m;

/** `taken`: another server holds the name; `inline`: the servers are one value, which nothing can be added beside. */
export type CodexMcpState = 'added' | 'updated' | 'present' | 'taken' | 'inline' | 'absent';

/** What setup says of a file whose servers are one value. */
export const CODEX_INLINE = 'its mcp_servers are written as one value, so Rigour\'s was not added. Add it there: rigour = { command = "npx", args = ["-y", "@rigour-labs/mcp"] }';

const tomlString = (value: string): string => JSON.stringify(value); // a TOML basic string has JSON's escapes
const serverLines = (server: { command: string; args: string[] }): string[] => [`command = ${tomlString(server.command)}`, `args = [${server.args.map(tomlString).join(', ')}]`];

const read = (file: string): string | undefined => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
};

/** The lines of Rigour's server, its table and those inside it: from its header to the next table that is not its own. */
function ownSpan(lines: string[]): { from: number; to: number } | undefined {
    const from = lines.findIndex(line => OURS.test(line));
    if (from < 0) return undefined;
    const after = lines.slice(from + 1).findIndex(line => ANY_TABLE.test(line) && !OURS.test(line));
    return { from, to: after < 0 ? lines.length : from + 1 + after };
}

/** `text` with Rigour's server in it, pinned as `server`; the text as it is when there is nothing to change. */
export function withCodexServer(text: string, server: { command: string; args: string[] }): { text: string; state: CodexMcpState } {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const span = ownSpan(lines);
    if (!span) {
        if (INLINE.test(text)) return { text, state: namesRigourMcp(text) ? 'present' : 'inline' };
        // One line break before the note, whether or not the file ended with one: taking the table out leaves the file as it was.
        return { text: `${text}${text ? eol : ''}${[NOTE, TABLE, ...serverLines(server)].join(eol)}${eol}`, state: 'added' };
    }
    const own = lines.slice(span.from, span.to);
    if (!namesRigourMcp(own.join('\n'))) return { text, state: 'taken' };
    const [command, args] = serverLines(server);
    const pinned = own.map(line => (/^\s*command\s*=/.test(line) ? command : /^\s*args\s*=\s*\[.*\]\s*(?:#.*)?$/.test(line) ? args : line));
    // A version is moved only on an entry Rigour wrote (npx of its package, on one line); one the person changed is theirs.
    const written = own.some(line => /^\s*command\s*=\s*["']npx["']/.test(line)) && own.some(line => /^\s*args\s*=\s*\[.*@rigour-labs\/mcp/.test(line));
    if (!written || pinned.join('\n') === own.join('\n')) return { text, state: 'present' };
    return { text: [...lines.slice(0, span.from), ...pinned, ...lines.slice(span.to)].join(eol), state: 'updated' };
}

/** `text` without Rigour's server and the note over it; undefined when it holds none. */
export function withoutCodexServer(text: string): string | undefined {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const span = ownSpan(lines);
    if (!span || !namesRigourMcp(lines.slice(span.from, span.to).join('\n'))) return undefined;
    const noted = lines[span.from - 1]?.trim() === NOTE;
    const before = lines.slice(0, noted ? span.from - 1 : span.from);
    const after = lines.slice(span.to);
    // At the end of the file, where Rigour puts it, the break before it goes too.
    return after.length ? [...before, ...after].join(eol) : before.join(eol);
}

/** Registers the server in the `config.toml` of `dir`. `recordRoot` and `name`: where the install record notes a file Rigour created, and as what. */
export function registerCodexMcp(dir: string, server: { command: string; args: string[] }, recordRoot: string, name: string): CodexMcpState {
    const file = path.join(dir, 'config.toml');
    const before = read(file);
    const { text, state } = withCodexServer(before ?? '', server);
    if (text === (before ?? '')) return state;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, text);
    if (before === undefined) recordCreated(recordRoot, name, text);
    return state;
}

/** Takes the server out of a `config.toml`; undefined when there is nothing of Rigour's in it. `created`: Rigour made the file. */
export function removeCodexMcp(file: string, created: boolean): { deletes: boolean; run: () => void } | undefined {
    const text = read(file);
    const stripped = text === undefined ? undefined : withoutCodexServer(text);
    if (stripped === undefined) return undefined;
    const deletes = created && !stripped.trim();
    return { deletes, run: () => (deletes ? fs.unlinkSync(file) : fs.writeFileSync(file, stripped)) };
}
