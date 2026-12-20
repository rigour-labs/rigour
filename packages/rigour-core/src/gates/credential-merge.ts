/**
 * One credential, one finding. The security check reports a key in a real secret's format as a hard-coded secret; the
 * frontend-exposure check reports the same literal again when the file is not known to be server code. Two findings
 * for one token read as two things to fix, with two keys to dismiss. Where both name the same file and line, the
 * security check's finding stays (the push gate and report-only judge credentials by it) and the frontend one goes;
 * when the file is known to ship to a browser, the kept finding's hint says so.
 */
import type { Failure } from '../types/index.js';

const SECURITY_GATE = 'security-patterns';
const FRONTEND_GATE = 'frontend-secret-exposure';
const SECRET_TITLE = 'Security: HARDCODED SECRETS';

/** The browser note added to the kept finding's hint when the dropped one was in a definite frontend file. */
export const BUNDLED_NOTE = 'This file ships to the browser, so anyone who loads the page can read the key.';

const where = (f: Failure) => `${f.files?.[0] ?? ''}:${f.line ?? 0}`;

/** A frontend-exposure finding about a literal key (not a reference to a secret-named variable). */
function isFrontendLiteral(f: Failure): boolean {
    return f.id === FRONTEND_GATE && f.details.includes('(literal key)');
}

/** `failures` with each frontend literal that a hard-coded-secret finding already reports on its line left out. */
export function mergeCredentialFindings(failures: Failure[]): Failure[] {
    const secrets = new Map<string, Failure>();
    for (const f of failures) if (f.id === SECURITY_GATE && f.title === SECRET_TITLE) secrets.set(where(f), f);
    if (!secrets.size) return failures;
    return failures.filter(f => {
        if (!isFrontendLiteral(f)) return true;
        const kept = secrets.get(where(f));
        if (!kept) return true;
        if (f.details.includes('[definite frontend]') && !kept.hint?.includes(BUNDLED_NOTE)) kept.hint = `${kept.hint ? `${kept.hint} ` : ''}${BUNDLED_NOTE}`;
        return false;
    });
}
