/**
 * What the write contract may read. Every run reads at most `MAX_READ_MB` of one file: past it, a migration is said
 * not read (and a source not judged) rather than read whole. An independent review reads a checkout it does not trust,
 * so there a file is read only when it is a regular file inside the repository (a link is followed only within it):
 * anything else is refused, and the check fails closed (index.ts), never silently judging less.
 */
import fs from 'fs';
import path from 'path';

export const MAX_READ_MB = 20;
const MAX_READ_BYTES = MAX_READ_MB * 1024 * 1024;

/** A file an independent review refuses to read: the run errors on it, so a change cannot turn a block into a pass. */
export class Refused extends Error {
    constructor(readonly reason: string) {
        super(`not read in an independent review: ${reason}`);
    }
}

/** Why this file (relative to `root`) is not read; undefined when it may be. `untrusted`: also confined to `root`. */
export function unreadableReason(root: string, file: string, untrusted: boolean): string | undefined {
    const shown = `\`${file.split(path.sep).join('/')}\``;
    try {
        const real = fs.realpathSync(path.resolve(root, file));
        if (untrusted && !inside(fs.realpathSync(root), real)) return `${shown} leads outside the repository`;
        const stat = fs.statSync(real);
        if (!stat.isFile()) return `${shown} is not a regular file`;
        return stat.size > MAX_READ_BYTES ? `${shown} is over ${MAX_READ_MB} MB` : undefined;
    } catch (error) {
        return untrusted ? `${shown} could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'})` : undefined;
    }
}

/** Under an independent review, refuses the first file that may not be read. */
export function refuseUnconfined(root: string, files: string[], untrusted: boolean): void {
    if (!untrusted) return;
    for (const file of files) {
        const reason = unreadableReason(root, file, true);
        if (reason) throw new Refused(reason);
    }
}

function inside(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
