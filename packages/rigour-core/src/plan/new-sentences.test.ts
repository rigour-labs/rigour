import { describe, expect, it } from 'vitest';
import { newSentences } from './new-sentences.js';

const from = (file: string, lines: string[], removed: string[] = []) =>
    newSentences('/nowhere', { base: '', files: [file], removed: { [file]: removed }, added: lines.map((text, i) => ({ file, line: i + 1, text })) }).map(s => s.text);

describe('the sentences a change shows people', () => {
    it('labels however short, messages, text on a screen, translations and documentation', () => {
        expect(from('src/label.ts', ["    paused: { label: 'Paused', tone: 'grey' },", "    throw new Error('The sync is already running');"])).toEqual(['Paused', 'The sync is already running']);
        expect(from('src/Badge.tsx', ['<button title="Stop it" className="px-2 py-1 text-sm">Sync now</button>', '    Nothing to sync yet.', '    <b>{name}</b>'])).toEqual(['Stop it', 'Sync now', 'Nothing to sync yet.']);
        expect(from('locales/en.json', ['  "sync.busy": "Busy, try later",', '  "sync": {'])).toEqual(['Busy, try later']);
        expect(from('docs/SYNC.md', ['- A busy queue is skipped.', '```'])).toEqual(['A busy queue is skipped.']);
        expect(from('cli.py', ['    print("Nothing to sync today")'])).toEqual(['Nothing to sync today']);
    });

    it('not code, imports, class lists, queries, comments, tests, or a sentence that only moved', () => {
        expect(from('src/a.ts', ["import { x } from './a file here.js';", '    // a comment that says "one two three"', "const q = 'SELECT id FROM jobs WHERE done';", "const c = 'flex items-center gap-2';", "if (kind === 'busy') return;"])).toEqual([]);
        expect(from('src/a.test.ts', ["it('skips when the queue is busy', () => {"])).toEqual([]);
        expect(from('src/a.ts', ["say('The sync is already running');"], ["    throw new Error('The sync is already running');"])).toEqual([]);
    });
});
