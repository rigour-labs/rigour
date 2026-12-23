/**
 * The files a Codex edit writes and what it puts in them. Codex edits through one tool, `apply_patch`, whose input is a
 * patch of its own format: `*** Add File: a.ts`, `*** Update File: b.ts` (with `*** Move to: c.ts` for a rename) and
 * `*** Delete File: d.ts`, each followed by lines that start with `+`, `-` or a space.
 */
const HEADER = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/;

export function patchedFiles(patch: string): { files: string[]; written: string } {
    const files = new Set<string>();
    const written: string[] = [];
    for (const line of patch.split(/\r?\n/)) {
        const named = HEADER.exec(line)?.[1];
        if (named) files.add(named);
        else if (line.startsWith('+')) written.push(line.slice(1));
    }
    return { files: [...files], written: written.join('\n') };
}
