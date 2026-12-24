import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStudioGuard, STUDIO_KEY_HEADER, type StudioGuard } from './studio-guard.js';
import { studioServer } from './studio-server.js';

let cwd: string;
let server: http.Server;
let guard: StudioGuard;
let port: number;

async function start(terminal: boolean): Promise<void> {
    const ctx = { cwd, eventsPath: path.join(cwd, 'events.jsonl'), guard, terminal };
    server = studioServer(ctx, cwd);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    guard.allowedHosts.add(`127.0.0.1:${port}`);
}

/** One request as it is written, so a path no browser library would send goes too. */
const ask = (method: string, at: string, body?: unknown) => new Promise<{ status?: number; text: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: at, headers: { [STUDIO_KEY_HEADER]: guard.launchKey } }, res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
});

const DECISIONS: Array<[string, unknown]> = [
    ['/api/arbitrate', { requestId: 'r1', decision: 'approve', command: 'rm -rf build' }],
    ['/api/answer', { id: 'q1', answer: 'yes' }], ['/api/dismiss', { key: 'k', reason: 'r' }], ['/api/rules', { id: 'x', mode: 'off' }],
    ['/api/lessons', {}], ['/api/review-lessons', {}], ['/api/compiled-checks', { propose: true }], ['/api/switches/goal', { user: false }],
    ['/api/reviewer/settings', {}], ['/api/reviewer/team', {}], ['/api/reviewer/dismiss', {}],
];

beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-server-'));
    fs.writeFileSync(path.join(cwd, 'index.html'), '<p>Studio</p>');
    guard = createStudioGuard([]);
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CODEX_CI', 'GEMINI_CLI', 'CLINE_ACTIVE']) vi.stubEnv(name, '');
});
afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the Studio server', () => {
    it('refuses a path that is none and goes on serving, whoever asked', async () => {
        await start(true);
        expect((await ask('GET', '//')).status).toBe(400);
        expect(await ask('GET', '/')).toMatchObject({ status: 200, text: '<p>Studio</p>' });
    });

    it('decides nothing for a person when an agent started it', async () => {
        await start(true);
        vi.stubEnv('CURSOR_AGENT', '1');
        for (const [at, body] of DECISIONS) expect(await ask('POST', at, body), at).toMatchObject({ status: 403, text: expect.stringContaining('started by Cursor') });
    });

    it('nor when nobody started it at a terminal; what it shows is still shown', async () => {
        await start(false);
        for (const [at, body] of DECISIONS) expect(await ask('POST', at, body), at).toMatchObject({ status: 403, text: expect.stringContaining('not started at a terminal') });
        expect((await ask('GET', '/api/memory')).status).toBe(200);
    });

    it('takes a decision at a Studio a person started', async () => {
        await start(true);
        expect(await ask('POST', '/api/arbitrate', { requestId: 'r1', decision: 'approve' })).toMatchObject({ status: 403, text: expect.stringContaining('Unknown') });
        expect(await ask('POST', '/api/answer', {})).toMatchObject({ status: 400, text: expect.stringContaining('are required') });
    });

    it('finds its files wherever it is installed: a folder with a space in it is no `%20`', () => {
        const here = path.dirname(fileURLToPath(import.meta.url));
        const wrong = fs.readdirSync(here).filter(file => !file.endsWith('.test.ts') && file.endsWith('.ts') && /import\.meta\.url\)\.pathname/.test(fs.readFileSync(path.join(here, file), 'utf8')));
        expect(wrong).toEqual([]);
    });
});
