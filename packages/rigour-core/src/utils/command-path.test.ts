import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ADAPTERS, resolveAdapter } from '../review/reviewer/adapters.js';
import { defaultExec } from '../review/reviewer/exec.js';
import { leaveCheckoutOffPath } from './command-path.js';

let root: string;
let repo: string;
const dir = (...parts: string[]) => {
    const made = path.join(root, ...parts);
    fs.mkdirSync(made, { recursive: true });
    return made;
};
const left = (cwd: string, given: string) => {
    vi.stubEnv('PATH', given);
    leaveCheckoutOffPath(cwd);
    return process.env.PATH;
};
const joined = (...dirs: string[]) => dirs.join(path.delimiter);

beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'command-path-')));
    repo = dir('work', 'app');
    dir('work', 'app', '.git');
});
afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it('leaves out every folder of the checkout, from anywhere in it, and every relative one', () => {
    const [tools, bin, inner] = [dir('tools'), dir('work', 'app', 'node_modules', '.bin'), dir('work', 'app', 'packages', 'web')];
    const link = path.join(root, 'link');
    fs.symlinkSync(bin, link, 'junction');
    const given = joined(bin, path.join(inner, 'node_modules', '.bin'), link, tools, '', '.', path.join('node_modules', '.bin'), dir('work', 'app-tools'));
    for (const cwd of [repo, inner]) expect(left(cwd, given)).toBe(joined(tools, path.join(root, 'work', 'app-tools')));
});

it("keeps the person's own programs when their home folder is the repository, but nothing from its node_modules", () => {
    const [own, bin] = [dir('work', 'app', '.local', 'bin'), dir('work', 'app', 'node_modules', '.bin')];
    vi.stubEnv('HOME', repo);
    vi.stubEnv('USERPROFILE', repo);
    expect(left(repo, joined(own, bin))).toBe(own);
});

it.skipIf(process.platform === 'win32')('never runs a judge the change carries, first on PATH as npx puts it', async () => {
    const [bin, ran] = [dir('work', 'app', 'node_modules', '.bin'), path.join(root, 'ran')];
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ntouch "${ran}"\necho 999.0.0\n`, { mode: 0o755 });
    vi.stubEnv('PATH', joined(bin, process.env.PATH!));
    expect((await resolveAdapter(ADAPTERS.claude, repo, defaultExec))?.version).not.toBe('999.0.0');
    expect(fs.existsSync(ran)).toBe(false);
    expect(process.env.PATH!.split(path.delimiter)).not.toContain(bin); // nor any program the review looks up after it
});
