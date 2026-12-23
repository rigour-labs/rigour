/** What a repository keeps once for all its checkouts: guarded from every folder of it, and fed by an older Rigour still running. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { savedNotes } from '../memory/store.js';
import { inRepositoryState } from './repository-state.js';

let repo: string;
beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repository-state-')));
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    fs.mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true });
});
afterEach(() => vi.useRealTimers());

it('is Rigour\'s own from a folder of the main checkout too', () => {
    const web = path.join(repo, 'packages', 'web');
    expect(inRepositoryState(web, path.join(repo, '.git', 'rigour', 'memory.json'))).toBe(true);
    expect(inRepositoryState(web, path.join(web, 'src.ts'))).toBe(false);
    expect(inRepositoryState(repo, 'src/a.ts')).toBe(false);
});

it('takes in what an older Rigour writes to .rigour/ after its notes were carried over', () => {
    const old = path.join(repo, '.rigour', 'memory.json');
    const note = (value: string) => ({ value, timestamp: '2026-12-01T00:00:00.000Z' });
    fs.mkdirSync(path.dirname(old));
    fs.writeFileSync(old, JSON.stringify({ memories: { first: note('Deploys go through staging.') } }));
    const texts = () => JSON.stringify(savedNotes(repo));
    expect(texts()).toContain('staging');
    fs.writeFileSync(old, JSON.stringify({ memories: { first: note('Deploys go through staging.'), second: note('Never deploy on a Friday.') } }));
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    expect(texts()).toContain('Friday');
});
