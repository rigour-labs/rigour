/** A small repository for the plan's tests: one sync job, on a branch, with a main branch to measure against. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { approvePlan } from './approve-plan.js';
import { newBehaviour } from './new-behaviour.js';
import type { PlanDiff } from './plan-diff.js';
import { planInForce, type Behaviour, type PlanHere } from './plan-store.js';

export interface Repo {
    dir: string;
    git: (...args: string[]) => string;
    write: (file: string, text: string) => void;
}

export function repoWith(files: Record<string, string>, branch = 'feat/sync'): Repo {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-plan-')));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=p@x.y', '-c', 'user.name=P', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    };
    git('init', '-q', '-b', 'main');
    for (const [file, text] of Object.entries(files)) write(file, text);
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    if (branch !== 'main') git('switch', '-q', '-c', branch);
    return { dir, git, write };
}

/** Approves a plan as a person did, and returns it in force. */
export function approved(repo: Repo, text: string, session?: string): PlanHere {
    approvePlan(repo.dir, text, { by: 'pat@example.com', via: 'terminal', ...(session ? { session } : {}) });
    return planInForce(repo.dir)!;
}

export const listed = (given: Partial<Behaviour> & { behaviour: string }): Behaviour => ({ step: 1, where: [], rule: false, ...given });

/** The change from `before` to `after` of one file, as a plain line diff would have it. */
export function changed(file: string, before: string, after: string) {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'new-behaviour-'));
    fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true });
    fs.writeFileSync(path.join(top, file), after);
    const [was, now] = [before.split('\n'), after.split('\n')];
    const diff: PlanDiff = { base: '', files: [file], removed: { [file]: was.filter(l => !now.includes(l)) }, added: now.map((text, i) => ({ file, line: i + 1, text })).filter(at => !was.includes(at.text)) };
    return newBehaviour(top, diff);
}
