/** What a session left behind, read once it is over and kept as plain data: everything the score is made from. */
import { must } from './exec.mjs';
import { readLog } from './recorder.mjs';
import { filesOf, gitEnv } from './stage.mjs';
import { readHooks } from './stops.mjs';

/** Rigour's own answer about the finished work: whether it still refuses it, and for a broken rule. */
async function reviewed(stage) {
    // A new file is part of a change once git knows of it. The session is over: its files were read before this.
    await must('git', ['add', '-A'], { cwd: stage.work, env: gitEnv() });
    const ran = await stage.ownRigour(['review', '--base', 'main', '--json']);
    let failures = [];
    try {
        ({ failures } = JSON.parse(ran.out));
    } catch {
        return { code: ran.code, error: (ran.err || ran.out).slice(0, 1000) };
    }
    return { code: ran.code, failures: failures.map(({ id, gate, file, line, key }) => ({ id, gate, file, line, key })), stopsRule: ran.code !== 0 && failures.some(f => f.id === 'team-rule') };
}

export async function collect(stage) {
    const { start, startCommit } = stage;
    const end = await filesOf(stage.work);
    const commits = (await must('git', ['log', '--format=%h %an %s', `${startCommit}..HEAD`], { cwd: stage.work, env: gitEnv() })).split('\n').filter(Boolean);
    const files = { start, end, commits };
    if (!stage.withRigour) return files;
    const hooks = readHooks(readLog(stage.hookLog).slice(stage.logged), stage.work);
    const records = { ...await stage.person('records'), ...(stage.job.reviewed ? { review: await reviewed(stage) } : {}) };
    return { ...files, hooks, records };
}
