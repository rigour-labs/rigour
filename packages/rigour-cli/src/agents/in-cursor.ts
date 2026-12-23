/** Whether Rigour's hooks for Cursor are installed where an event happened, so its hooks for Claude Code, which Cursor also runs, can leave the moment to them. */
import fs from 'fs';
import path from 'path';
import { agentHome } from '../commands/agent-home.js';
import { enabledHere } from '../enabled-marker.js';
import { isRigourCommand } from '../commands/install-record.js';
import { repositoryTopOf } from './brief-settings.js';
import type { AgentEvent, Moment } from './event.js';

/** Where Rigour's Cursor config runs `hooks check` itself; Claude Code's runs it before and after a tool. */
const CHECKED_BY_CURSORS = new Set(['afterFileEdit', 'beforeSubmitPrompt']);
/** What an install from before the one-command hooks covers; it left every other moment to nobody. */
const COVERED_BEFORE: Partial<Record<Moment, string>> = { edited: 'afterFileEdit', stop: 'stop' };

function rigourHooksIn(file: string): Record<string, string[]> {
    try {
        const hooks = JSON.parse(fs.readFileSync(file, 'utf8'))?.hooks ?? {};
        return Object.fromEntries(Object.entries(hooks).map(([name, list]) => [name, (Array.isArray(list) ? list : []).map(hook => String(hook?.command ?? '')).filter(isRigourCommand)]));
    } catch {
        return {};
    }
}

/** `command`: the hook subcommand that was run, not one written for Cursor by its `--tool`. */
export function cursorHasItsOwn(command: string, event: AgentEvent): boolean {
    if (command === 'push') return false; // Cursor's own hooks have none
    if (command === 'check' && CHECKED_BY_CURSORS.has(event.name)) return false;
    const root = repositoryTopOf(event.cwd) ?? event.cwd;
    const files = [path.join(root, '.cursor', 'hooks.json'), ...(enabledHere(root) ? [path.join(agentHome(), '.cursor', 'hooks.json')] : [])];
    return files.map(rigourHooksIn).some(hooks => {
        if (Object.values(hooks).flat().some(command => /\bhooks\s+run\b/.test(command))) return true;
        const before = COVERED_BEFORE[event.moment];
        return !!before && !!hooks[before]?.length;
    });
}
