import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import { handleHandoff, handleHandoffAccept } from './agent-handlers.js';

vi.mock('../utils/config.js', () => ({ logStudioEvent: vi.fn() }));
vi.mock('@rigour-labs/core', async (importOriginal) => ({
    ...await importOriginal<typeof import('@rigour-labs/core')>(),
    getTaskCheckpointCache: vi.fn(async () => null),
}));

describe('ticket-based handoff continuity', () => {
    let cwd: string;
    const task = 'TEST-282';
    const recipient = 'codex';
    const context = 'Decision: use existing flow. Evidence: test passed. Next: verify deployment.';
    const store = () => path.join(cwd, '.rigour', 'handoffs.jsonl');
    const records = async () => (await fs.readFile(store(), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const send = (to = recipient, ticket = task, description = 'Resume integration') =>
        handleHandoff(cwd, 'claude', to, description, ['src/api.ts'], context, 'send', ticket);
    const resume = (ticket = task, agent = recipient) =>
        handleHandoffAccept(cwd, undefined, agent, 'resume', ticket);
    const output = (result: Awaited<ReturnType<typeof handleHandoffAccept>>) => JSON.stringify(result.content);

    beforeEach(async () => { cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-handoff-')); });
    afterEach(async () => { await fs.remove(cwd); });

    it('persists the task ID and restores context using only task and recipient', async () => {
        await send();
        expect((await records())[0]).toMatchObject({ taskId: task, status: 'pending' });
        const result = await resume();
        expect(output(result)).toContain('HANDOFF ACCEPTED');
        expect(output(result)).toContain(context);
        expect(output(result)).toContain('src/api.ts');
        expect((await records())[0]).toMatchObject({ status: 'accepted', acceptedBy: recipient });
    });

    it('does not expose or consume another recipient’s handoff', async () => {
        await send('other-agent');
        const before = await fs.readFile(store(), 'utf8');
        expect(output(await resume())).toContain('No pending handoff');
        expect(output(await resume())).not.toContain(context);
        expect(await fs.readFile(store(), 'utf8')).toBe(before);
    });

    it('filters by recipient and exact task, not by task description', async () => {
        await send('other-agent');
        await send(recipient, 'TEST-2820');
        await send();
        expect(output(await resume())).toContain('HANDOFF ACCEPTED');
        expect((await records()).map(r => r.status)).toEqual(['pending', 'pending', 'accepted']);
    });

    it('returns eligible choices without accepting when multiple handoffs match', async () => {
        await send(recipient, task, 'First option');
        await send(recipient, task, 'Second option');
        await send('other-agent', task, 'Private option');
        const before = await fs.readFile(store(), 'utf8');
        const entries = await records();
        expect(new Set(entries.map(r => r.handoffId)).size).toBe(3);
        const result = output(await resume());
        expect(result).toContain('Multiple pending handoffs');
        expect(result).toContain(entries[0].handoffId);
        expect(result).toContain(entries[1].handoffId);
        expect(result).not.toContain(entries[2].handoffId);
        expect(result).not.toContain(context);
        expect(await fs.readFile(store(), 'utf8')).toBe(before);
        expect(output(await handleHandoffAccept(cwd, entries[1].handoffId, recipient, 'choose'))).toContain('HANDOFF ACCEPTED');
        expect((await records()).map(r => r.status)).toEqual(['pending', 'accepted', 'pending']);
    });

    it('supports legacy records by handoff ID and preserves recipient checks', async () => {
        await fs.ensureDir(path.dirname(store()));
        await fs.writeFile(store(), JSON.stringify({ handoffId: 'legacy', fromAgentId: 'claude', toAgentId: recipient, taskDescription: 'Legacy task', context, status: 'pending' }) + '\n');
        expect((await handleHandoffAccept(cwd, 'legacy', 'wrong', 'deny')).isError).toBe(true);
        expect(output(await handleHandoffAccept(cwd, 'legacy', recipient, 'accept'))).toContain(context);
    });

    it('rejects missing or conflicting identifiers and does not accept twice', async () => {
        await send();
        const id = (await records())[0].handoffId;
        expect((await handleHandoffAccept(cwd, undefined, recipient, 'invalid')).isError).toBe(true);
        expect((await handleHandoffAccept(cwd, id, recipient, 'invalid', task)).isError).toBe(true);
        await resume();
        const before = await fs.readFile(store(), 'utf8');
        expect(output(await resume())).toContain('No pending handoff');
        expect((await handleHandoffAccept(cwd, id, recipient, 'again')).isError).toBe(true);
        expect(await fs.readFile(store(), 'utf8')).toBe(before);
    });

    it('rejects malformed records without losing any bytes', async () => {
        await send();
        await fs.appendFile(store(), '{broken\n');
        const before = await fs.readFile(store(), 'utf8');
        expect((await resume()).isError).toBe(true);
        expect(await fs.readFile(store(), 'utf8')).toBe(before);
    });

    it('serializes concurrent acceptance and creation without losing records', async () => {
        await send();
        const results = await Promise.all([resume(), resume(), send(recipient, 'OTHER-1')]);
        expect(results.slice(0, 2).filter(r => output(r).includes('HANDOFF ACCEPTED'))).toHaveLength(1);
        expect((await records()).map(r => r.status)).toEqual(['accepted', 'pending']);
    });

    it('rejects whitespace identifiers and conflicting empty identifiers', async () => {
        await send();
        expect((await handleHandoffAccept(cwd, ' ', recipient, 'bad', task)).isError).toBe(true);
        expect((await resume(' ')).isError).toBe(true);
        expect((await records())[0].status).toBe('pending');
    });
});
