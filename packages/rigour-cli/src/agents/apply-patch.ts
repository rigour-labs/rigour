/**
 * The files a Codex edit writes and what it puts in them. Codex edits through one tool, `apply_patch`, whose input is a
 * patch of its own format: `*** Add File: a.ts`, `*** Update File: b.ts` (with `*** Move to: c.ts` for a rename) and
 * `*** Delete File: d.ts`, each followed by lines that start with `+`, `-` or a space.
 */
const HEADER = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/;

/** Each file a patch names, once, with the lines it adds under that name and the ones it takes out. */
export function patchParts(patch: string): Array<{ file: string; written: string; replaced: string }> {
    const parts = new Map<string, { written: string[]; replaced: string[] }>();
    let part = { written: [] as string[], replaced: [] as string[] };
    for (const line of patch.split(/\r?\n/)) {
        const named = HEADER.exec(line)?.[1];
        if (named) {
            part = parts.get(named) ?? { written: [], replaced: [] };
            parts.set(named, part);
        } else if (line.startsWith('+')) part.written.push(line.slice(1));
        else if (line.startsWith('-')) part.replaced.push(line.slice(1));
    }
    return [...parts].map(([file, { written, replaced }]) => ({ file, written: written.join('\n'), replaced: replaced.join('\n') }));
}

export function patchedFiles(patch: string): { files: string[]; written: string } {
    const parts = patchParts(patch);
    return { files: parts.map(part => part.file), written: parts.map(part => part.written).filter(Boolean).join('\n') };
}
