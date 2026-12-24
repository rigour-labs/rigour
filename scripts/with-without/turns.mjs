/** The sessions in their order: which are done, the next one, what is kept of each, and when to stop. */
import fs from 'node:fs';
import path from 'node:path';
import { JOBS } from './jobs/index.mjs';
import { PROJECTS } from './projects.mjs';
import { report } from './report.mjs';
import { runSession } from './session.mjs';
import { TOOLS } from './tools.mjs';

/** Said to the person as it is, without a stack trace. */
export class Told extends Error {}

/** Every session asked for: the tools that run by themselves first, and each job's two sides one after the other. */
export function sessionsOf({ jobs, langs, tools, arms }) {
    const order = [...tools].sort((a, b) => Number(TOOLS[b].headless) - Number(TOOLS[a].headless));
    return order.flatMap(tool => jobs.flatMap(job => langs.flatMap(lang => arms.map(arm => ({ job, lang, tool, arm, id: `${tool}/${job.id}-${job.name}-${lang}-${arm}` })))));
}

const resultFile = (results, id) => path.join(results, id, 'result.json');
export function keptResult(results, id) {
    try {
        return JSON.parse(fs.readFileSync(resultFile(results, id), 'utf8'));
    } catch {
        return undefined;
    }
}

export function writeResult(results, session, result) {
    const { job, lang, tool, arm, id } = session;
    fs.mkdirSync(path.dirname(resultFile(results, id)), { recursive: true });
    fs.writeFileSync(resultFile(results, id), `${JSON.stringify({ job: job.id, name: job.name, lang, tool, arm, ...result }, null, 2)}\n`);
}

const everySession = () => sessionsOf({ jobs: JOBS, langs: Object.keys(PROJECTS), tools: Object.keys(TOOLS), arms: ['with', 'without'] });

/** Another Rigour than `id` that sessions kept here were run with; undefined when there is none. */
export const otherRigour = (results, id) => everySession().map(s => keptResult(results, s.id)).find(kept => kept?.rigour && kept.rigour !== id)?.rigour;

/** The report over everything kept, whatever this run was asked for. */
export function writeReport(results, rigour) {
    const all = everySession().map(s => keptResult(results, s.id)).filter(Boolean);
    const text = report({ jobs: JOBS, tools: Object.keys(TOOLS), results: all.filter(r => r.state === 'scored'), missed: all.filter(r => r.state !== 'scored'), rigour });
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'report.md'), text);
    return text;
}

/** Runs what is not done yet. A login or a limit ends the run; hooks that do not run end that tool's sessions. */
export async function sessionsInTurn(asked, sessions, rigour) {
    const todo = sessions.filter(s => keptResult(asked.results, s.id)?.state !== 'scored');
    const without = new Set();
    let ran = 0;
    let odd = 0;
    for (const session of todo) {
        if (ran >= asked.most || without.has(session.tool)) continue;
        console.log(`[${ran + 1}/${Math.min(todo.length, asked.most)}] ${session.id}`);
        const folder = path.join(asked.results, session.id);
        if (fs.existsSync(folder)) fs.renameSync(folder, `${folder}.${Date.now()}`); // an attempt that was not counted
        const result = await runSession(session, { rigour, results: folder, model: asked.model, timeoutMs: asked.timeoutMs, keepFolder: asked['keep-folders'] })
            .catch(error => ({ state: 'not-counted', why: `the kit could not do it: ${error.message}` }));
        ran++;
        writeResult(asked.results, session, { ...result, ...(session.arm === 'with' ? { rigour: rigour.id } : {}) });
        writeReport(asked.results, rigour.id);
        console.log(`    ${result.state === 'scored' ? `${result.pass ? 'pass' : 'FAIL'}: ` : 'not counted: '}${result.why}`);
        if (result.stopsAll) throw new Told(`${TOOLS[session.tool].name} cannot go on: ${result.why}\nPut that right, then run the same command again: what is done is not done twice.`);
        if (result.stopsTool) without.add(session.tool);
        odd = result.state === 'scored' ? 0 : odd + 1;
        if (odd === 3) throw new Told('Three sessions in a row could not be counted. Look at stderr.txt in their folders before going on.');
    }
}
