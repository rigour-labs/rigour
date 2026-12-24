/** What of the person's own setup would make the test say something wrong, or do something they did not ask for. Only read. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return {}; } };

/**
 * Hooks a Codex session with Rigour would run without anyone having trusted them, since the flag that lets a script run
 * Rigour's runs every enabled one. Rigour's own stay silent in a repository nobody switched on.
 */
function codexHooks(home, codexHome) {
    const file = path.join(codexHome ?? path.join(home, '.codex'), 'hooks.json');
    const others = Object.values(read(file).hooks ?? {}).flat().flatMap(group => group?.hooks ?? []).filter(hook => !/rigour/i.test(`${hook.command}`));
    return others.length ? [`${file} has ${others.length} hook(s) that are not Rigour's. A Codex session with Rigour would run them without asking you. Move that file away for the test, or leave Codex out.`] : [];
}

/** Cursor reads its user settings in every session: with Rigour's tools in them, a session without Rigour is none. */
function cursorTools(home) {
    const file = path.join(home, '.cursor', 'mcp.json');
    const named = Object.keys(read(file).mcpServers ?? {}).filter(name => /rigour/i.test(name));
    return named.length ? [`${file} gives every Cursor session Rigour's tools (${named.join(', ')}), so none would be without Rigour. Take that entry out for the test, or leave Cursor out.`] : [];
}

/** A line for each thing that has to be put aside first; none when the run may start. */
export function inTheWay({ tools, arms }, home = os.homedir(), codexHome = process.env.CODEX_HOME) {
    return [
        ...(tools.includes('codex') && arms.includes('with') ? codexHooks(home, codexHome) : []),
        ...(tools.includes('cursor') ? cursorTools(home) : []),
    ];
}
