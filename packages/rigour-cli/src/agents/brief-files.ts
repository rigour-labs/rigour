/**
 * The team's word on a file, before an agent writes it: the first time the session edits it, and on a later edit only
 * when the edit declares something the code has already. Every file a Codex patch names is looked at, up to a few.
 */
import fs from 'fs';
import path from 'path';
import { briefFile, fileBriefingText, mayDeclare } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { patchParts } from './apply-patch.js';
import { briefSettings, gitOut, repositoryTopOf } from './brief-settings.js';
import { briefIfDue } from './brief-task.js';
import type { AgentEvent } from './event.js';
import type { Part } from './moments.js';
import { Session } from './session-memory.js';

/** The most files one call is briefed on: a patch over many files gets a word on the first of them, not a wall. */
const FILES_PER_CALL = 4;

interface Target { file: string; written: string }

/** Where a shell command writes a file by its name: `> a.ts`, `>> a.ts`, `tee a.ts`. */
const SHELL_WRITES = /(?:(?<![0-9&>])>>?|\btee\b(?:\s+-a)?)\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'|;&<>()]+))/g;

function targetsOf(event: AgentEvent): Target[] {
    if (event.moment === 'command') {
        const named = [...(event.command ?? '').matchAll(SHELL_WRITES)].map(match => match[1] ?? match[2] ?? match[3]);
        // A variable or a device names no file of the repository.
        return [...new Set(named)].filter(file => /\.\w+$/.test(file) && !/[$*]|^\/dev\//.test(file)).map(file => ({ file: path.resolve(event.cwd, file), written: '' }));
    }
    if (event.toolName !== 'apply_patch') return event.files.map(file => ({ file, written: event.written }));
    const patch = event.input.command ?? event.input.input;
    return patchParts(typeof patch === 'string' ? patch : '').map(part => ({ file: path.resolve(event.cwd, part.file), written: part.written }));
}

/**
 * A file's path as the repository says it, never by comparing paths (symlinked folders, Windows drive letters and short
 * names make two spellings of one folder). A file being created is placed through the nearest folder that exists.
 * Undefined for a file outside this repository.
 */
export function inRepository(root: string, file: string): string | undefined {
    let dir = path.dirname(file);
    const rest = [path.basename(file)];
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) {
        rest.unshift(path.basename(dir));
        dir = path.dirname(dir);
    }
    const placed = gitOut(dir, ['rev-parse', '--show-toplevel', '--show-prefix'])?.split('\n');
    return placed?.[0] === root ? `${placed[1] ?? ''}${rest.join('/')}` : undefined;
}

async function wordOn(event: AgentEvent, root: string, session: Session, target: Target): Promise<string> {
    // Checked first and keyed on the path as the agent sent it: a later edit that declares nothing new costs this only.
    const later = session.memory.knows(target.file, event.helper);
    if (later && !mayDeclare(target.written)) return '';
    if (!later) session.tell({ file: target.file, ...(event.helper ? { helper: event.helper } : {}) }); // first, so two quick edits of one file never brief twice
    const file = inRepository(root, target.file);
    const { off, lessons } = file ? await briefSettings(root) : { off: true, lessons: undefined };
    if (off || !file) return '';
    const briefing = briefFile(root, file, { session: event.session, agent: event.tool, written: target.written, later, ...(event.helper ? {} : { given: session.memory.given }), ...(lessons ? { lessons } : {}) });
    if (briefing.items.length && !event.helper) session.tell({ given: briefing.items.map(item => item.id) });
    return fileBriefingText(briefing);
}

export const briefFiles: Part = async event => {
    const targets = event.session ? targetsOf(event) : [];
    const root = targets.length ? repositoryTopOf(event.cwd) : undefined;
    if (!root) return undefined;
    const conflict = hookProfileConflict(root);
    if (conflict) return { context: [conflict] }; // never a briefing from another profile's state
    const session = new Session(root, event.session);
    const context = session.memory.due ? (await briefIfDue(event, root, session))?.context ?? [] : [];
    for (const target of targets.slice(0, FILES_PER_CALL)) context.push(await wordOn(event, root, session, target));
    return { context: context.filter(Boolean) };
};
