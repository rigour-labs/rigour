import { describe, expect, it } from 'vitest';
import { breaksIn, howChecked, readBans } from './rule-words.js';

const names = (text: string, headings?: string[]) => readBans({ text, ...(headings ? { headings } : {}) }).bans.map(b => `${b.kind}:${b.name}`);
const breaks = (text: string, line: string, file = 'src/a.ts') => readBans({ text }).bans.flatMap(ban => breaksIn(ban, file, [{ line: 1, text: line }])).length > 0;

describe('readBans', () => {
    it('reads what a rule bans by name, when the sentence ends there', () => {
        expect(names('Never use `console.log`.')).toEqual(['code:console.log']);
        expect(names('Never use `as any` - use proper type-safe solutions instead')).toEqual(['code:as any']);
        expect(names('Use `safeParse()`, never `JSON.parse()`.')).toEqual(['code:JSON.parse']);
        expect(names('Do not import `lodash` or `moment`.')).toEqual(['module:lodash', 'module:moment']);
        expect(names('Never use the `axios` package; it hides timeouts.')).toEqual(['module:axios']);
        expect(names('Never commit `.env`.')).toEqual(['path:.env']);
        expect(names('**Do not** call `eval()`, it runs whatever it is given.')).toEqual(['code:eval']);
    });

    it('leaves a rule with a condition, a scope or an exception to someone who can read the change', () => {
        for (const text of [
            'Never use `JSON.parse` directly in production code.',
            'Never use `console.log` in handlers.',
            'Never use `console.log`. Exception: the CLI.',
            'Never call `fetchUser()` without a timeout.',
            'Do not use `setTimeout()` to wait for a render.',
            'Handlers must not call `fetchUser()`.',
            'Never edit `src/generated/`.',
            'Never use `find` or `forEach()`.', // half a list is not the rule
            'Never use `Wordpress`-specific code.',
        ]) expect(names(text), text).toEqual([]);
        expect(names('Never use `console.log`.', ['Testing'])).toEqual([]);
        expect(names('Never use `console.log`.', ['Coding rules', "Don't"])).toEqual(['code:console.log']);
    });

    it('keeps the positive part of a mixed order open', () => {
        for (const text of ['Never use `x`. Use `safe(value)`.', 'Never use `x`, call `safe(value)`.', 'Use `safe()`, never `x()`.', 'Always use `safe()` instead of `x()`.', 'Never use `x`: call `safe()`.']) {
            expect(readBans({ text }).complete).toBe(false);
        }
    });

    it('is complete only when the bans are all the rule orders', () => {
        expect(readBans({ text: 'Never use `console.log`. Always pass a request id.' })).toMatchObject({ complete: false, bans: [{ name: 'console.log' }] });
        expect(readBans({ text: 'Never use `console.log`: it is lost in production.' }).complete).toBe(true);
        expect(howChecked({ text: 'Never use `console.log`.', paths: [], symbols: [] })).toBe('words');
        expect(howChecked({ text: 'Every job must take the lock.', paths: ['src/jobs/'], symbols: [] })).toBe('agent');
        expect(howChecked({ text: 'Every feature must have tests.', paths: [], symbols: [] })).toBe('nothing');
        expect(howChecked({ text: 'Every feature must have tests.', paths: [], symbols: [], chosen: true })).toBe('agent');
    });
});

describe('breaksIn', () => {
    it('finds a use, and not the name in a string, a comment, a definition or another object', () => {
        const rule = 'Never use `console.log`.';
        expect(breaks(rule, '  console.log(user);')).toBe(true);
        expect(breaks(rule, "  throw new Error('console.log is banned');")).toBe(false);
        expect(breaks(rule, '  run(); // console.log(user)')).toBe(false);
        expect(breaks(rule, '  my.console.log(user);')).toBe(false);
        expect(breaks(rule, 'Use console.log here', 'docs/guide.md')).toBe(false);
        expect(breaks('Never call `parseUser()`.', 'export function parseUser(raw: string) {')).toBe(false);
        expect(breaks('Never call `parseUser()`.', 'const user = parseUser(raw);')).toBe(true);
    });

    it('counts a name written as a call only where it is called', () => {
        const rule = 'Do not use `print()`.';
        expect(breaks(rule, 'print("x")', 'a.py')).toBe(true);
        expect(breaks(rule, '    the print itself reaches scrollback', 'a.py')).toBe(false);
        expect(breaks('Never call `setTimeout()`.', "import { setTimeout as delay } from 'node:timers/promises';")).toBe(false);
    });

    it('reads language keywords only as code of that language', () => {
        expect(breaks('Never use `any`.', 'function f(x: any) {')).toBe(true);
        expect(breaks('Never use `any`.', 'if any(rows):', 'a.py')).toBe(false);
        expect(breaks('Never use `any`.', '// pick any of them')).toBe(false);
        expect(breaks('Never use `var`.', 'var x = 1;', 'a.go')).toBe(false);
        expect(breaks('Never use `var`.', 'var x = 1;', 'a.js')).toBe(true);
    });

    it('matches a module by its whole name', () => {
        const rule = 'Never import `react`.';
        expect(breaks(rule, "import { useState } from 'react';")).toBe(true);
        expect(breaks(rule, "import react from '@vitejs/plugin-react'")).toBe(false);
        expect(breaks('Never import `requests`.', 'import requests', 'a.py')).toBe(true);
        expect(breaks('Never import `lodash`.', "import get from 'lodash/get';")).toBe(true);
        expect(breaks('Never import `lodash`.', "const _ = require('lodash');")).toBe(true);
        expect(breaks('Never import `lodash`.', "// import lodash from 'lodash';")).toBe(false);
        expect(breaks('Never import `lodash`.', `const example = "import lodash from 'lodash'";`)).toBe(false);
    });

    it('keeps a name as the rule writes it: a pattern, a leading underscore', () => {
        expect(names('**Never** commit `*.pem`.')).toEqual(['path:*.pem']);
        expect(breaksIn({ kind: 'path', name: '*.pem' }, 'certs/server.pem', [{ line: 1, text: 'x' }])).toHaveLength(1);
        expect(names('Never call `_reset()`.')).toEqual(['code:_reset']);
    });
});
