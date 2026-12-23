import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askPerson, decisionOn, openQuestions } from '@rigour-labs/core';
import { answerCommand } from './answer.js';

let repo: string;
let said: string[];
const atTerminal = { env: {}, tty: true };

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-'));
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'pat@example.com']);
    said = [];
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockImplementation((line: unknown) => void said.push(String(line)));
});
afterEach(() => vi.restoreAllMocks());

const ask = (key: string) => askPerson(repo, { kind: 'habit', key, ask: `Do you always ${key}?`, evidence: ['seen in 14 of 15 files'] })!;

describe('rigour answer', () => {
    it('lists what waits, with the evidence, and never the code that answers in a chat', () => {
        const { id, code } = ask('sort imports');
        expect(answerCommand(repo, undefined, undefined, {}, atTerminal)).toBe(0);
        expect(said.join('\n')).toContain(id);
        expect(said.join('\n')).toContain('seen in 14 of 15 files');
        expect(said.join('\n')).not.toContain(code);
    });

    it('records a person\'s answer; one question alone needs no id', () => {
        ask('sort imports');
        expect(answerCommand(repo, 'yes', undefined, { note: 'since May' }, atTerminal)).toBe(0);
        expect(decisionOn(repo, 'habit', 'sort imports')).toMatchObject({ answer: 'yes', by: 'pat@example.com', via: 'terminal', note: 'since May' });
        const { id } = ask('page with a cursor');
        ask('name tests after files');
        expect(answerCommand(repo, 'no', undefined, {}, atTerminal)).toBe(1);
        expect(answerCommand(repo, id, 'no', {}, atTerminal)).toBe(0);
        expect(openQuestions(repo)).toHaveLength(1);
        expect(answerCommand(repo, id, 'maybe', {}, atTerminal)).toBe(1);
    });

    it("refuses an agent's shell, and anything that is no terminal", () => {
        const { id } = ask('sort imports');
        expect(answerCommand(repo, id, 'yes', {}, { env: { CLAUDE_CODE_CHILD_SESSION: '1' }, tty: true })).toBe(1);
        expect(answerCommand(repo, id, 'yes', {}, { env: {}, tty: false })).toBe(1);
        expect(said.join('\n')).toContain("Claude Code's");
        expect(openQuestions(repo)).toHaveLength(1);
    });
});
