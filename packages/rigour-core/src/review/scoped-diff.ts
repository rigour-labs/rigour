/**
 * A unified diff cut to the files a scope's patterns match (`rigour review --files`): the sections of every other file
 * are left out, so nothing downstream (changed lines, the receipt, the review's own checks) sees them.
 */
import { FileScanner } from '../utils/scanner.js';
import { diffPath } from './verification-diff.js';

export function diffInScope(diff: string, patterns: string[]): string {
    return diff.split(/^(?=diff --git )/m).filter(section => {
        if (!section.startsWith('diff --git ')) return true; // anything before the first file
        const files = sectionFiles(section);
        return files.length > 0 && FileScanner.filterPaths(files, { patterns }).length > 0;
    }).join('');
}

/** The paths a diff section is about, Git's quoting decoded: its new path, and its old one for a rename or a deletion. */
function sectionFiles(section: string): string[] {
    const header = section.split(/^@@ /m, 1)[0];
    const newFile = diffPath(/^\+\+\+ (.+)$/m.exec(header)?.[1] ?? '', 'b/') || diffPath(/^rename to (.+)$/m.exec(header)?.[1] ?? '', '');
    const oldFile = diffPath(/^--- (.+)$/m.exec(header)?.[1] ?? '', 'a/') || diffPath(/^rename from (.+)$/m.exec(header)?.[1] ?? '', '');
    return [...new Set([newFile, oldFile].filter(Boolean))];
}
