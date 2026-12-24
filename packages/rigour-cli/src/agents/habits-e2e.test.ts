/** A habit from the first prompt of a session to every agent's briefing: found behind the session's back, asked once, told before a file is written. */
import path from 'path';
import { fileURLToPath } from 'url';
import { beforeAll, describe, expect, it } from 'vitest';
import { answerQuestion, openQuestions } from '@rigour-labs/core';
import { added, AgentMachine, EVENTS } from '../test/agent-payloads.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');
const SAYS = 'Throw `ApiError`, not a plain `Error`.';

let machine: AgentMachine;
const slow = { timeout: 120_000 };
const habits = () => openQuestions(machine.repo).filter(q => q.kind === 'habit');

async function until(met: () => boolean): Promise<void> {
    for (let tries = 0; tries < 300 && !met(); tries++) await new Promise(resolve => setTimeout(resolve, 200));
}

beforeAll(() => {
    machine = new AgentMachine(BIN);
    for (let i = 0; i < 24; i++) machine.write(`src/api/load-item${i}.ts`, `export function loadItem${i}() {\n    throw new ApiError('none ${i}');\n}\n`);
    machine.git('add', '-A');
    machine.git('commit', '-qm', 'feat: items');
    expect(machine.rigour('setup', '--no-semantic').status).toBe(0);
}, 180_000);

describe('a habit of the team', () => {
    it('is found by the first session of the day and by no other, and told by none until a person says yes', slow, async () => {
        const before = EVENTS.claude.before(path.join(machine.repo, 'src/api/new.ts'), 'export const a = 1;');
        machine.fire('claude', 'first', EVENTS.claude.prompt('make the item loader retry'));
        await until(() => habits().length > 0);
        expect(habits()[0]).toMatchObject({ proposal: SAYS, ask: '24 of 24 files with a `throw` throw `ApiError`, not a plain `Error`. Is that how your team wants it?' });
        expect(added(machine.fire('claude', 'first', before).replies)).not.toContain(SAYS);
        answerQuestion(machine.repo, habits()[0].id, { answer: 'yes', by: 'pat@example.com', via: 'studio' });
        expect(habits().every(q => q.proposal !== SAYS)).toBe(true);
    });

    it.each(['claude', 'codex', 'cursor'] as const)('is told to %s before it writes a file it is for, once a session, and stops nobody', slow, tool => {
        machine.fire(tool, `${tool}-habit`, EVENTS[tool].prompt('why is the build red?'));
        const write = (file: string) => machine.fire(tool, `${tool}-habit`, EVENTS[tool].before(path.join(machine.repo, file), 'export const a = 1;')).replies;
        const first = write('src/api/new.ts');
        expect(added(first)).toContain(`${SAYS} (your team's habit, 24 of 24 files here)`);
        expect(JSON.stringify(first)).not.toContain('deny');
        expect(added(write('src/api/other.ts'))).not.toContain(SAYS);
        const text = "export function go() {\n    throw new Error('a plain one');\n}\n";
        const file = machine.write('src/api/new.ts', text);
        const after = machine.fire(tool, `${tool}-habit`, EVENTS[tool].after(file, text));
        const stop = machine.fire(tool, `${tool}-habit`, EVENTS[tool].stop());
        machine.git('clean', '-fdq', 'src');
        expect(JSON.stringify([after, stop])).not.toContain('ApiError');
        expect(after.exits.concat(stop.exits)).not.toContain(2);
    });
});
