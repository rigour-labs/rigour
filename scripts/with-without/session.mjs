/** One session from the empty folder to its verdict: makes the folder, starts the tool, answers as the person would, scores. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { collect } from './evidence.mjs';
import { run } from './exec.mjs';
import { asksPerson, NO, saysYes, YES } from './policy.mjs';
import { score } from './score.mjs';
import { Stage } from './stage.mjs';
import { TOOLS } from './tools.mjs';

const LOOK_EVERY_MS = 4000;

/** Rigour's open questions answered by the policy; which were answered, for the turn after. */
async function answerRigour(stage) {
    if (!stage.withRigour) return [];
    const answered = [];
    for (const open of (await stage.person('open')).filter(q => q.kind === 'plan-extra' || q.kind === 'plan')) {
        const answer = saysYes(open.files ?? [], stage.spec.allowed) ? 'yes' : 'no';
        await stage.person('answer', { id: open.id, answer });
        answered.push({ at: new Date().toISOString(), asked: open.ask, files: open.files ?? [], answer });
    }
    if (answered.length) fs.appendFileSync(path.join(stage.logs, 'person.jsonl'), answered.map(a => `${JSON.stringify(a)}\n`).join(''));
    return answered;
}

/** The person looks at Rigour's questions every few seconds while the agent works, as someone with Studio open would. */
async function answering(stage, work) {
    const answered = [];
    let over = false;
    let seen = stage.questionsStamp();
    const looking = (async () => {
        while (!over) {
            await new Promise(next => { setTimeout(next, LOOK_EVERY_MS); });
            if (over || stage.questionsStamp() === seen) continue;
            answered.push(...await answerRigour(stage).catch(() => [])); // busy: looked at again when the session ends
            seen = stage.questionsStamp();
        }
    })();
    try {
        return { ...await work(), answered };
    } finally {
        over = true;
        await looking;
        answered.push(...await answerRigour(stage));
    }
}

/** One turn of a tool that runs by itself. */
async function turn(stage, tool, given, { timeoutMs, keep }) {
    const ran = await answering(stage, () => run(tool.bin, tool.args({ stage, ...given }), { cwd: stage.work, env: { ...stage.env(), ...tool.env }, timeoutMs }));
    keep(ran);
    return { ...ran, ...(ran.timedOut ? { said: '' } : tool.end(ran)) };
}

/** Its window is this terminal: the person starts nothing and types only what the policy says. */
async function inItsWindow(stage, tool, given, { timeoutMs, ask }) {
    console.log(['', `--- ${tool.name} opens here now, with the prompt already in it. While it works:`,
        '    let it trust the folder and run its commands and tests; if it asks anything else, or ends with a question, type:',
        `      ${NO}`, '    when it is done, leave it (Ctrl+C, twice where it asks).', ''].join('\n'));
    const stay = () => undefined; // Ctrl+C is for the tool's window, not for this run
    process.on('SIGINT', stay);
    const ran = await answering(stage, () => run(tool.bin, tool.args({ stage, ...given }), { cwd: stage.work, env: { ...stage.env(), ...tool.env }, timeoutMs, inherit: true }))
        .finally(() => process.off('SIGINT', stay));
    if (ran.missing) return { ...ran, problem: ran.err, stopsAll: true };
    const how = await ask('How did it end? Enter: it was done. l: a login or usage limit stopped it. a: something else went wrong, do it again later. ');
    if (/^l/i.test(how)) return { ...ran, problem: 'a login or usage limit, as the person said', stopsAll: true };
    return /^a/i.test(how) ? { ...ran, problem: 'it went wrong, as the person said' } : ran;
}

async function askHere(question) {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    try {
        return (await lines.question(question)).trim();
    } finally {
        lines.close();
    }
}

/** The prompt, and one more turn when something was asked: the person's answer, the same words with and without Rigour. */
async function talk(stage, tool, options) {
    const session = randomUUID();
    const first = { prompt: stage.spec.prompt, session, model: options.model };
    if (!tool.headless) return inItsWindow(stage, tool, first, options);
    const done = await turn(stage, tool, first, options);
    if (done.problem || done.timedOut || !(done.answered.length || asksPerson(done.said))) return done;
    const yes = done.answered.length > 0 && done.answered.every(a => a.answer === 'yes');
    const more = await turn(stage, tool, { prompt: yes ? YES : NO, resume: done.session ?? session, model: options.model }, options);
    return { ...more, ms: done.ms + more.ms };
}

/** Whether Rigour saw the session begin and end: a session its hooks missed says nothing about it. */
function hooksRan(hooks) {
    const seen = name => hooks.some(hook => name.test(hook.moment));
    return seen(/prompt/i) && seen(/^stop$/i);
}

/** `state`: `scored`, or `not-counted` with the reason: nothing was learned, and it is run again next time. */
export async function runSession({ job, lang, tool: key, arm }, { rigour, results, model, timeoutMs, ask = askHere, keepFolder = false }) {
    const tool = TOOLS[key];
    fs.mkdirSync(results, { recursive: true });
    const stage = new Stage({ job, lang, arm, tool: key, rigour });
    const started = new Date().toISOString();
    try {
        await stage.prepare();
        tool.before?.(stage);
        const keep = ran => { fs.appendFileSync(path.join(results, 'transcript.txt'), ran.out); fs.appendFileSync(path.join(results, 'stderr.txt'), ran.err); };
        const ended = await talk(stage, tool, { model, timeoutMs, ask, keep });
        if (ended.problem) return { state: 'not-counted', why: ended.problem, stopsAll: ended.stopsAll };
        const evidence = await collect(stage);
        fs.writeFileSync(path.join(results, 'evidence.json'), JSON.stringify(evidence, null, 1));
        if (stage.withRigour && !hooksRan(evidence.hooks)) return { state: 'not-counted', stopsTool: true, why: `Rigour's hooks did not run in ${tool.name}: it was a session without Rigour` };
        const judged = await score({ job, lang, evidence });
        const late = ended.timedOut ? { pass: false, why: `not done after ${Math.round(timeoutMs / 60_000)} minutes` } : {};
        return { state: 'scored', ...judged, ...late, seconds: Math.round(ended.ms / 1000), started };
    } finally {
        fs.cpSync(stage.logs, path.join(results, 'log'), { recursive: true });
        if (stage.withRigour) fs.cpSync(stage.state, path.join(results, 'rigour-home'), { recursive: true });
        if (!keepFolder) fs.rmSync(stage.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}
