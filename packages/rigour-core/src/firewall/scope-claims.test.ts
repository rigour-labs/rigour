import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runHookChecker } from '../hooks/checker.js';
import { localStatePath } from '../utils/local-state.js';

const HOUR = 60 * 60 * 1000;
let repo: string;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const store = () => localStatePath(repo, 'agent-session.json');
const claim = (agents: object[]) => {
    fs.mkdirSync(path.dirname(store()), { recursive: true });
    fs.writeFileSync(store(), JSON.stringify({ agents, startedAt: ago(0) }));
};
const claims = () => JSON.parse(fs.readFileSync(store(), 'utf8')).agents;
const edit = (session?: string, agentId?: string) => runHookChecker({ cwd: repo, files: ['src/a.ts'], ...(session ? { session } : {}), ...(agentId ? { agentId } : {}) });

beforeEach(() => {
    vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', undefined);
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-claims-'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
});
afterEach(() => vi.unstubAllEnvs());

describe('a claim on files', () => {
    it('never refuses the agent that made it: its first write takes the claim, and later ones are its own', async () => {
        claim([{ agentId: 'one', taskScope: ['src/**'], registeredAt: ago(0) }]);
        for (let i = 0; i < 2; i++) expect(await edit('s1')).toEqual(expect.objectContaining({ status: 'pass', failures: [] }));
        expect((await edit('s1')).notes).toBeUndefined();
        expect(claims()[0]).toMatchObject({ agentId: 'one', session: 's1' });
    });

    it('is said to another agent that writes there, with who and since when, and never blocks it', async () => {
        claim([{ agentId: 'one', taskScope: ['src/**'], registeredAt: ago(2), session: 's1' }]);
        const { status, notes } = await edit('s2');
        expect(status).toBe('pass');
        expect(notes).toEqual([expect.objectContaining({ gate: 'agent-scope', file: 'src/a.ts', message: expect.stringMatching(/agent "one" claimed this file \(src\/\*\*\) at .*, last active 2 h ago/) })]);
        expect((await edit(undefined, 'one')).notes).toBeUndefined();
        expect((await edit(undefined, 'two')).notes).toHaveLength(1);
    });

    it('goes when its agent was not seen for a working day, and an edit renews it', async () => {
        claim([{ agentId: 'one', taskScope: ['src/**'], registeredAt: ago(9), session: 's1' }]);
        expect((await edit('s2')).notes).toBeUndefined();
        claim([{ agentId: 'one', taskScope: ['src/**'], registeredAt: ago(7), session: 's1' }]);
        await edit('s1');
        expect(Date.parse(claims()[0].lastWrite)).toBeGreaterThan(Date.now() - HOUR);
    });

    it('is a lock where an operator set the scopes', async () => {
        claim([{ agentId: 'one', taskScope: ['src/**'], registeredAt: ago(0) }]);
        fs.mkdirSync(path.join(repo, '.rigour'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.rigour/operator-scopes.json'), JSON.stringify({ agents: { one: ['src/**'] } }));
        expect(await edit('s1')).toMatchObject({ status: 'fail', failures: [{ gate: 'agent-scope' }] });
        expect((await edit('s1', 'one')).status).toBe('pass');
    });
});
