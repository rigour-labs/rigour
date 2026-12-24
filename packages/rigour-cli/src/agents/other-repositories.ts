/**
 * Before an agent writes an edit that takes out or brings in a name another repository uses: where it is used there, each
 * name once in a session (core across/edit.ts). Said beside the edit, never in its way.
 */
import fs from 'fs';
import path from 'path';
import { nameBesideEdit } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { loadHookConfig } from '../commands/hooks-stop.js';
import { patchParts } from './apply-patch.js';
import { inRepository } from './brief-files.js';
import { briefSettings, repositoryTopOf } from './brief-settings.js';
import type { AgentEvent } from './event.js';
import type { Part } from './moments.js';
import { Session } from './session-memory.js';

const KEY = 'other-repository:';

interface Rewrite { file: string; before: string; after: string }

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What each edit takes out and puts in, as its tool says it: whole files for a write, the two strings of an edit, a patch's lines. */
function rewritesOf(event: AgentEvent): Rewrite[] {
    const { input } = event;
    if (event.toolName === 'apply_patch') return patchParts(text(input.command) || text(input.input)).map(p => ({ file: path.resolve(event.cwd, p.file), before: p.replaced, after: p.written }));
    const file = event.files[0];
    if (!file) return [];
    const edits = Array.isArray(input.edits) ? input.edits as Array<Record<string, unknown>> : 'old_string' in input ? [input] : undefined;
    if (edits) return [{ file, before: edits.map(e => text(e?.old_string)).join('\n'), after: edits.map(e => text(e?.new_string)).join('\n') }];
    const content = text(input.content) || text(input.contents);
    return content ? [{ file, before: onDisk(file), after: content }] : [];
}

function onDisk(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return ''; // a new file
    }
}

export const otherRepositories: Part = async event => {
    const rewrites = event.session ? rewritesOf(event).filter(r => r.before || r.after) : [];
    const root = rewrites.length ? repositoryTopOf(event.cwd) : undefined;
    if (!root || hookProfileConflict(root) || (await briefSettings(root)).off || (await loadHookConfig(root).catch(() => undefined))?.review?.other_repositories === false) return undefined;
    const session = new Session(root, event.session);
    const known = new Set([...session.memory.given].filter(id => id.startsWith(KEY)).map(id => id.slice(KEY.length)));
    const context: string[] = [];
    for (const { file, before, after } of rewrites.slice(0, 4)) {
        const inside = inRepository(root, file);
        if (!inside) continue;
        const said = await nameBesideEdit(root, inside, before, after, known);
        if (!said.text) continue;
        context.push(said.text);
        for (const name of said.names) known.add(name);
        session.tell({ given: said.names.map(name => `${KEY}${name}`) });
    }
    return context.length ? { context } : undefined;
};
