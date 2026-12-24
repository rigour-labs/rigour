/**
 * What Rigour writes into a repository, so it can take exactly that back out (`rigour uninstall`).
 *
 * Two kinds of writes. A file Rigour creates (CLAUDE.md when there was none, a Cline hook script,
 * `.mcp.json`) is recorded with the hash of what was written, in `.rigour/installed.json`: it is
 * removed later only if nobody has edited it since. A config the person already had (their
 * `.claude/settings.json` with its own permissions and hooks) is never replaced: Rigour's entries
 * are merged in, and taken out again by recognising them, so everything else in the file survives
 * both ways.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { jsonText } from './json-file.js';

const RECORD = path.join('.rigour', 'installed.json');

interface InstallRecord {
    created: Record<string, string>;
    /** A config the person had, as it was, where taking Rigour's entries out of the JSON would not write it back to the byte. */
    originals?: Record<string, string>;
}

const sha = (content: string) => crypto.createHash('sha256').update(content).digest('hex');

export function readInstallRecord(cwd: string): InstallRecord {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(cwd, RECORD), 'utf8'));
        const texts = (value: unknown) => (value && typeof value === 'object' ? value as Record<string, string> : {});
        return { created: texts(parsed?.created), originals: texts(parsed?.originals) };
    } catch {
        return { created: {} };
    }
}

/** Notes a file Rigour created, with the hash of what it wrote. */
export function recordCreated(cwd: string, relPath: string, content: string): void {
    const record = readInstallRecord(cwd);
    record.created[relPath.split(path.sep).join('/')] = sha(content);
    writeRecord(cwd, record);
}

function writeRecord(cwd: string, record: InstallRecord): void {
    fs.mkdirSync(path.join(cwd, '.rigour'), { recursive: true });
    // Only this user reads it: an original kept here may hold what the person's settings hold.
    fs.writeFileSync(path.join(cwd, RECORD), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
}

/**
 * Before Rigour merges into a config the person has: keeps the file as it is, where writing its JSON again would not
 * give the same bytes (their own spacing, their line ends), so uninstall can. `next`: the text with Rigour's entries.
 */
export function recordOriginal(cwd: string, relPath: string, current: string, next: string): void {
    const parsed = JSON.parse(current);
    if (JSON.stringify(withoutRigour(parsed)) !== JSON.stringify(parsed)) return; // an install is in it already: not the original
    if (jsonText(withoutRigour(JSON.parse(next)), next) === current) return;
    const record = readInstallRecord(cwd);
    writeRecord(cwd, { ...record, originals: { ...record.originals, [relPath.split(path.sep).join('/')]: current } });
}

/** The same settings, whatever is empty or added by the format alone. */
function settingsOf(value: unknown): string {
    const full = (child: unknown) => !(Array.isArray(child) ? child.length === 0 : isObject(child) && Object.keys(child).length === 0);
    if (!isObject(value)) return JSON.stringify(value);
    const { version: _format, ...rest } = value;
    const hooks = isObject(rest.hooks) ? Object.fromEntries(Object.entries(rest.hooks).filter(([, list]) => full(list))) : rest.hooks;
    return JSON.stringify(Object.fromEntries(Object.entries({ ...rest, ...(hooks === undefined ? {} : { hooks }) }).filter(([key, child]) => !['hooks', 'mcpServers'].includes(key) || full(child))));
}

/**
 * A config with every Rigour entry out of it: the text to write, or that the file goes (Rigour made it and nothing else
 * is in it). Undefined when it holds nothing of Rigour's. Throws for a file that is not JSON.
 */
export function configWithoutRigour(record: InstallRecord, relPath: string, text: string): { deletes: true } | { deletes: false; text: string } | undefined {
    const parsed: unknown = JSON.parse(text);
    const stripped = withoutRigour(parsed);
    if (JSON.stringify(stripped) === JSON.stringify(parsed)) return undefined;
    if (isEmptyConfig(stripped) && relPath in record.created) return { deletes: true };
    const original = record.originals?.[relPath];
    const same = original !== undefined && settingsOf(JSON.parse(original)) === settingsOf(stripped);
    return { deletes: false, text: same ? original : jsonText(stripped, text) };
}

/** Whether a recorded file still holds exactly what Rigour wrote (nobody edited it). */
export function unchangedSinceInstall(record: InstallRecord, relPath: string, content: string): boolean {
    return record.created[relPath] === sha(content);
}

/** A server entry Rigour wrote (npx of its MCP package), which setup may re-pin; one the person changed is theirs. */
export function isRigourMcpEntry(entry: unknown): boolean {
    const e = entry as { command?: unknown; args?: unknown } | undefined;
    return e?.command === 'npx' && Array.isArray(e.args) && e.args.some(a => typeof a === 'string' && a.startsWith('@rigour-labs/mcp'));
}

/** Whether an MCP server entry, or `claude mcp get`'s description of one, runs Rigour's server: the package, or a checkout's build. */
export function namesRigourMcp(entry: unknown): boolean {
    const text = typeof entry === 'string' ? entry : JSON.stringify(entry ?? '');
    return /@rigour-labs\/mcp|rigour-mcp[\\/]+dist/.test(text);
}

/** A hook script Rigour wrote (the Cline hooks): it names Rigour in its header or runs the Rigour CLI. */
export function isRigourScript(text: string): boolean {
    return /hook for Rigour|@rigour-labs\/cli/.test(text) || isRigourCommand(text);
}

/** A hook command Rigour installed: it names Rigour and one of its hook subcommands (the briefing's included). */
export function isRigourCommand(command: string): boolean {
    return /rigour/i.test(command) && /\bhooks\s+(run|check|stop|push|review-background|brief|brief-file)\b/.test(command);
}

/**
 * The config with every Rigour entry taken out: hook entries whose command is Rigour's (and an
 * event list or matcher group left empty by that), and the `rigour` MCP server. Anything else,
 * the person's own hooks included, is kept as it was.
 */
export function withoutRigour(value: unknown): unknown {
    if (Array.isArray(value)) {
        const kept: unknown[] = [];
        for (const item of value) {
            if (isRigourEntry(item)) continue;
            const stripped = withoutRigour(item);
            // A matcher group whose only hooks were Rigour's goes with them (its emptied `hooks` list is already gone).
            if (isObject(item) && Array.isArray(item.hooks) && item.hooks.length > 0 && isObject(stripped) && !(Array.isArray(stripped.hooks) && stripped.hooks.length > 0)) continue;
            kept.push(stripped);
        }
        return kept;
    }
    if (!isObject(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
        if (key === 'mcpServers' && isObject(child)) {
            const servers = Object.fromEntries(Object.entries(child).filter(([name]) => name !== 'rigour'));
            if (Object.keys(servers).length) out[key] = servers;
            continue;
        }
        const stripped = withoutRigour(child);
        // An event list emptied by removing Rigour's entries goes too; one that was already empty stays.
        if (Array.isArray(child) && child.length > 0 && Array.isArray(stripped) && stripped.length === 0) continue;
        if (key === 'hooks' && isObject(child) && Object.keys(child).length > 0 && isObject(stripped) && Object.keys(stripped).length === 0) continue;
        out[key] = stripped;
    }
    return out;
}

/**
 * Rigour's hook entries merged into an existing config: earlier Rigour entries are replaced, the
 * person's own entries and every other setting are kept. `generated` is the config Rigour would
 * write on its own (`{ hooks: { Event: [...] } }`, plus e.g. Cursor's `version`).
 */
export function mergeHooksInto(existing: unknown, generated: Record<string, unknown>): Record<string, unknown> {
    const base = isObject(existing) ? withoutRigour(existing) as Record<string, unknown> : {};
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(generated)) {
        if (key !== 'hooks') {
            if (!(key in merged)) merged[key] = value;
            continue;
        }
        const hooks = isObject(merged.hooks) ? { ...merged.hooks } : {};
        for (const [event, entries] of Object.entries(value as Record<string, unknown[]>)) {
            hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] as unknown[] : []), ...entries];
        }
        merged.hooks = hooks;
    }
    return merged;
}

/** Nothing left but structure Rigour itself would have added (`{}`, `{ hooks: {} }`, Cursor's `{ version: 1 }`). */
export function isEmptyConfig(value: unknown): boolean {
    if (!isObject(value)) return false;
    return Object.entries(value).every(([key, child]) => (key === 'version' && typeof child === 'number') || (isObject(child) && Object.keys(child).length === 0));
}

function isRigourEntry(item: unknown): boolean {
    return isObject(item) && typeof item.command === 'string' && isRigourCommand(item.command);
}

function isObject(value: unknown): value is Record<string, any> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
