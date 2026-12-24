/** What several hooks of one repository write at once: nothing of the others' is lost, and the file stays readable. */
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadDLPFeedbackStoreSync } from './dlp-feedback.js';
import { nextStopAttempt, recordSessionBaseline, sessionBaseline } from './session-state.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROCESSES = ['a', 'b', 'c'];
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

beforeEach(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'shared-records-')));
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** Runs `body` in three processes at once; `name` is the process's own. */
const atOnce = (module: string, body: string) => Promise.all(PROCESSES.map(name => new Promise<void>((done, fail) => {
    const script = `import * as it from ${JSON.stringify(pathToFileURL(path.join(here, module)).href)}; const [repo, name] = process.argv.slice(1); for (let i = 0; i < 20; i++) ${body}`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, repo, name], { cwd: here, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', fail);
    child.on('close', code => (code === 0 ? done() : fail(new Error(err))));
})));

it('the credential scan\'s corrections', async () => {
    await atOnce('dlp-feedback.ts', "await it.recordDLPFeedback(repo, { type: 'password_assignment', match: `password = \"${name}-${i}\"`, confidence: 60 });");
    expect(loadDLPFeedbackStoreSync(repo).entries).toHaveLength(60);
}, 60_000);

it('each session\'s stops, counted once for the checkout whichever folder the shell is in', async () => {
    await atOnce('session-state.ts', 'it.nextStopAttempt(repo, name);');
    const folder = path.join(repo, 'packages', 'web');
    fs.mkdirSync(folder, { recursive: true });
    expect(PROCESSES.map(name => nextStopAttempt(folder, name))).toEqual([21, 21, 21]);
    recordSessionBaseline(folder, 'a');
    expect(sessionBaseline(repo, 'a')).toBe(git('rev-parse', 'HEAD'));
}, 60_000);
