import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import { getTrustedControlDir } from './trusted-control.js';

const SESSION_KEY = /^[a-f0-9]{64}$/;
const SENSITIVE_SCOPE_PATTERNS = [
    /^\.github(\/|$|\*\*)/i,
    /(^|\/)\.env/i,
    /(^|\/)secrets?(\/|$|\*\*)/i,
    /^\*\*\/\.github/,
];

export function isSensitiveScope(scope: string): boolean {
    return SENSITIVE_SCOPE_PATTERNS.some(pattern => pattern.test(scope));
}

interface ExactScopeGrant {
    agentId: string;
    paths: string[];
    expiresAt: number;
}

function isExactSensitivePath(file: unknown): file is string {
    return typeof file === 'string' && isSensitiveScope(file) &&
        file.split('/').every(part => /^[a-z0-9_. -]+$/i.test(part) && !/[ .]$/.test(part)) &&
        !/^(?:\.github|secrets?)$/i.test(path.posix.basename(file));
}

function grantReference(sessionKey: string): string {
    return createHash('sha256').update(sessionKey).digest('hex');
}

function grantFile(cwd: string, sessionKey: string): string {
    return path.join(getTrustedControlDir(cwd), 'scope-grants', grantReference(sessionKey) + '.json');
}

export async function issueExactScopeGrant(cwd: string, input: { agentId: string; paths: string[]; ttlMs: number }): Promise<string> {
    if (!input.agentId.trim() || !input.paths.length || !input.paths.every(file => isExactSensitivePath(file) && isUnaliasedScopeFile(cwd, file))) {
        throw new Error('Supply an agent id and exact, repository-relative sensitive file paths');
    }
    if (!Number.isFinite(input.ttlMs) || input.ttlMs < 1_000 || input.ttlMs > 3_600_000) {
        throw new Error('Grant TTL must be between 1 second and 1 hour');
    }
    const sessionKey = randomBytes(32).toString('hex');
    const file = grantFile(cwd, sessionKey);
    await fs.ensureDir(path.dirname(file), 0o700);
    await fs.writeJson(file, {
        agentId: input.agentId, paths: [...new Set(input.paths)], expiresAt: Date.now() + input.ttlMs,
    } satisfies ExactScopeGrant, { mode: 0o600, flag: 'wx' });
    return sessionKey;
}

export async function revokeExactScopeGrant(cwd: string, sessionKey: string): Promise<void> {
    if (!SESSION_KEY.test(sessionKey)) throw new Error('Invalid scope session key');
    await fs.remove(grantFile(cwd, sessionKey));
}

export function readExactScopeGrant(cwd: string, agentId?: string): { reference: string; paths: string[] } | undefined {
    const key = process.env.RIGOUR_SCOPE_SESSION_KEY;
    if (!key || !agentId || agentId !== process.env.RIGOUR_AGENT_ID || !SESSION_KEY.test(key)) return undefined;
    try {
        const grant: Partial<ExactScopeGrant> = fs.readJsonSync(grantFile(cwd, key));
        if (grant.agentId !== agentId || typeof grant.expiresAt !== 'number' || !(grant.expiresAt > Date.now())) return undefined;
        if (!Array.isArray(grant.paths) || !grant.paths.every(isExactSensitivePath)) return undefined;
        return { reference: grantReference(key), paths: grant.paths };
    } catch {
        return undefined;
    }
}

/** Ensure an approved literal path is still a file path in this checkout. */
export function isUnaliasedScopeFile(cwd: string, file: string): boolean {
    const parts = file.split('/');
    let current = cwd;
    for (const [index, part] of parts.entries()) {
        current = path.join(current, part);
        try {
            const stat = fs.lstatSync(current);
            if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) return false;
        } catch (error) {
            // The first missing component is safe for a create or a check after deletion.
            return (error as NodeJS.ErrnoException).code === 'ENOENT';
        }
    }
    return true;
}
