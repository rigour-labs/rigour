/**
 * The files a Codex edit writes and what it puts in them. Codex edits through one tool, `apply_patch`, whose input is a
 * patch of its own format: `*** Add File: a.ts`, `*** Update File: b.ts` (with `*** Move to: c.ts` for a rename) and
 * `*** Delete File: d.ts`, each followed by lines that start with `+`, `-` or a space.
 */
const HEADER = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/;

/** Each file a patch names, once, with the lines it adds under that name. */
export function patchParts(patch: string): Array<{ file: string; written: string }> {
    const parts = new Map<string, string[]>();
    let written: string[] = [];
    for (const line of patch.split(/\r?\n/)) {
        const named = HEADER.exec(line)?.[1];
        if (named) {
            written = parts.get(named) ?? [];
            parts.set(named, written);
        } else if (line.startsWith('+')) written.push(line.slice(1));
    }
    return [...parts].map(([file, lines]) => ({ file, written: lines.join('\n') }));
}

export function patchedFiles(patch: string): { files: string[]; written: string } {
    const parts = patchParts(patch);
    return { files: parts.map(part => part.file), written: parts.map(part => part.written).filter(Boolean).join('\n') };
}
