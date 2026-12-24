import { describe, expect, it } from 'vitest';
import { briefKinds, briefToldText } from './brief-kinds.js';

describe('what a briefing told the agent, by kind', () => {
    it('counts rules, lessons (settled points too), git history and commands apart', () => {
        expect(briefKinds([{ kind: 'rule' }, { kind: 'rule' }, { kind: 'lesson' }, { kind: 'settled' }, { kind: 'fix' }, { kind: 'co-change' }, { kind: 'commands' }]))
            .toEqual({ rules: 2, lessons: 2, history: 2, commands: 1 });
    });

    it('names each kind, never calling a command or a past fix a rule', () => {
        expect(briefToldText(4, 3, { rules: 2, lessons: 1, history: 1, commands: 0 })).toBe('2 rules, 1 lesson and 1 from git history');
        expect(briefToldText(2, 2, { rules: 0, lessons: 0, history: 1, commands: 1 })).toBe('1 from git history and the build and test commands');
        expect(briefToldText(1, 0, { rules: 0, lessons: 1, history: 0, commands: 0 })).toBe('1 lesson');
    });

    it("names an agent's notes and the code that exists already apart, never as rules or lessons", () => {
        const kinds = briefKinds([{ kind: 'rule' }, { kind: 'note' }, { kind: 'note' }, { kind: 'code' }]);
        expect(kinds).toEqual({ rules: 1, lessons: 0, history: 0, commands: 0, notes: 2, code: 1 });
        expect(briefToldText(4, 4, kinds)).toBe('1 rule, 2 saved notes and code that already exists');
    });

    it('says "from the repository" for an older record that counted only what was not a lesson', () => {
        expect(briefToldText(3, 2, undefined)).toBe('2 from the repository and 1 lesson');
        expect(briefToldText(3, 0, undefined)).toBe('3 items');
    });
});
