import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readThread } from '@rigour-labs/core';
import { correctionsBeforeEdit } from './corrections-part.js';
import { readAgentEvent } from './event.js';
import { atMoment } from './moments.js';
import { PLAN_PARTS } from './plan-parts.js';
import { PARTS, partsFor } from './parts.js';

const LOCK = 'must take `withLock()`';
const CENTS = 'must be integer cents';
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=p@x.y', '-c', 'user.name=P', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};

beforeEach(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'brief-task-')));
    git('init', '-q', '-b', 'main');
    write('AGENTS.md', '- Every job in `src/jobs/` must take `withLock()` before its first read.\n');
    write('services/billing/AGENTS.md', '- Every amount in `services/billing/` must be integer cents via `toCents()`.\n');
    write('src/jobs/email.ts', 'export async function emailJob() {}\n');
    write('services/billing/charge.ts', 'export const charge = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
});

/** What the agent is told at one event, whichever parts say it. */
async function told(event: Record<string, unknown>, parts = PARTS): Promise<string> {
    const say = await atMoment(readAgentEvent(JSON.stringify({ session_id: 's', cwd: repo, permission_mode: 'default', ...event }), '/')!, parts);
    return (say.context ?? []).join('\n');
}
const prompt = (text: string, more: object = {}) => told({ hook_event_name: 'UserPromptSubmit', prompt: text, ...more });
const start = (source: string, more: object = {}) => told({ hook_event_name: 'SessionStart', source, ...more });
const edit = (file: string, more: object = {}) => told({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(repo, file), new_string: 'x' }, ...more });

describe('when a session is briefed', () => {
    it('a branch cut for the work in hand changes nothing; another work\'s branch is another task, whatever is said on it', async () => {
        expect(await prompt('make the email jobs retry with backoff')).toContain(LOCK);
        git('checkout', '-qb', 'feat/email-retry');
        expect(await prompt('yes, go on')).toBe('');
        git('checkout', '-q', 'main');
        expect(await prompt('thanks')).toBe('');
        git('checkout', '-qb', 'fix/billing-charge-rounding');
        const second = await prompt('ok');
        expect(second).toContain(CENTS);
        expect(second).not.toContain(LOCK);
    });

    it('a cleared context starts over, a resumed one holds what it was told, a copy of one is not briefed for "continue"', async () => {
        await prompt('make the email jobs retry with backoff');
        expect(await start('resume')).toBe('');
        expect(await prompt('continue')).toBe('');
        expect(await start('clear')).toBe('');
        expect(await prompt('make the email jobs retry with backoff')).toContain(LOCK);
        expect(await start('fork', { session_id: 'copy' })).toBe('');
        expect(await prompt('continue', { session_id: 'copy' })).toBe('');
        expect(await start('startup', { session_id: 'new' })).toBe('');
        expect(await start('compact', { session_id: 'never-briefed' })).toBe('');
    });

    it('a first prompt that says nothing is briefed by the branch, and the next that does is the task', async () => {
        expect(await prompt('hi')).not.toContain(LOCK);
        expect(await prompt('make the email jobs retry with backoff')).toContain(LOCK);
    });

    it('a new task that needs nothing new is remembered and not announced', async () => {
        await prompt('make the email jobs retry with backoff');
        expect(await prompt('Next task: make the email jobs log their duration')).toBe('');
        expect(readThread(repo)?.events.filter(event => event.kind === 'brief').map(event => event.items)).toEqual([1, 0]);
    });

    it('Cursor that shortened its context hears the briefing again at the next edit, when no prompt came first', async () => {
        const cursor = { session_id: undefined, conversation_id: 'c', cursor_version: '3.24.9', workspace_roots: [repo] };
        await told({ ...cursor, hook_event_name: 'beforeSubmitPrompt', prompt: 'make the email jobs retry with backoff' });
        expect(await told({ ...cursor, hook_event_name: 'preCompact' })).toBe('');
        const again = { ...cursor, hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { path: 'README.md', contents: 'x' } };
        expect(await told(again)).toContain(LOCK);
        expect(await told(again)).toBe('');
    });

    it('keeps what was asked for without a secret that was pasted with it', async () => {
        const key = ['AKIA', 'Z9Y8X7W6V5U4T3Q2'].join(''); // built at run time: no credential-shaped literal in the source
        await prompt(`make the email jobs retry with key ${key}`);
        const kept = fs.readdirSync(path.join(repo, '.git/rigour/briefed')).map(name => fs.readFileSync(path.join(repo, '.git/rigour/briefed', name), 'utf8')).join('');
        expect(kept).toContain('make the email jobs retry');
        expect(kept).not.toContain(key);
    });

    it('without briefings the parts that are none still run', () => {
        const parts = partsFor(false);
        expect(parts.edit).toEqual([correctionsBeforeEdit, ...PLAN_PARTS.edit!]);
        expect(parts.prompt).toHaveLength(PARTS.prompt!.length - 1);
    });
});

describe('the word on a file', () => {
    it('is each agent\'s own: a subagent that never heard it does, and a rule heard on a file is not briefed as new later', async () => {
        expect(await edit('src/jobs/email.ts')).toContain(LOCK);
        expect(await edit('src/jobs/email.ts')).toBe('');
        expect(await edit('src/jobs/email.ts', { agent_id: 'helper' })).toContain(LOCK);
        expect(await prompt('make the email jobs retry with backoff')).not.toContain(LOCK);
    });

    it('comes before a shell command that names the file it writes, and for nothing else a shell does', async () => {
        const shell = (command: string, session_id: string) => told({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id });
        for (const command of ["cat > src/jobs/sms.ts <<'EOF'", 'echo x >> "src/jobs/sms.ts"', 'echo x | tee -a src/jobs/sms.ts']) expect(await shell(command, command), command).toContain('before you edit src/jobs/sms.ts');
        for (const command of ['npm test 2>&1', 'npm test > /dev/null', 'git log > /tmp/log.txt', 'cat src/jobs/email.ts', 'echo x > "$FILE.ts"', 'test 3 -gt 2 && echo ok']) expect(await shell(command, command), command).toBe('');
    });
});
