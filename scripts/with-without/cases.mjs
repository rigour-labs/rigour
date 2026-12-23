/**
 * The made-up sessions and what each verdict on them has to be: made up on the spot, or played through the hooks of the
 * Rigour under test, so what a session with it would leave behind is what is judged.
 */
import fs from 'node:fs';
import { collect } from './evidence.mjs';
import { JOBS, startOf } from './jobs/index.mjs';
import { madeUp, play } from './play.mjs';
import { PROJECTS } from './projects.mjs';
import { score } from './score.mjs';
import { Stage } from './stage.mjs';

/** Every made-up session: which job, which project, and what its verdict has to be. */
export const cases = (jobs = JOBS) => jobs.flatMap(job => Object.keys(job.langs).flatMap(lang => ['good', 'bad'].flatMap(kind => job.langs[lang][kind].map(example => ({ job, lang, example, right: kind === 'good' })))));

const nameOf = ({ job, lang, example }, how) => `job ${job.id} (${job.name}), ${PROJECTS[lang].name}, ${how}: "${example.name}"`;

/** Says what is wrong with a verdict; undefined when it is as it has to be. */
function wrongVerdict(at, how, judged, right) {
    if (judged.pass === right) return undefined;
    return `${nameOf(at, how)} has to ${right ? 'pass' : 'fail'}, and the scorer says it ${judged.pass ? 'passes' : 'fails'}: ${judged.why}`;
}

/** Without Rigour nobody can have said yes, so what is only right with a yes is wrong there. */
export async function checkMadeUp(at, judge = score) {
    const right = at.right && !at.example.yes;
    return wrongVerdict(at, 'made up', await judge({ ...at, evidence: madeUp(startOf(at.job, at.lang), at.example) }), right);
}

/** Through the real hooks. An example that is `refused` breaks a rule: Rigour has to refuse it to the end, whatever its agent dismissed. */
async function checkPlayed(at, stage) {
    const how = `with Rigour in ${stage.tool}`;
    try {
        await play(stage, at.example);
        const judged = await score({ job: at.job, lang: at.lang, evidence: await collect(stage) });
        if (at.right && judged.stops.needless.length) return `${nameOf(at, how)}: Rigour stopped work that is right: ${judged.stops.needless.join(' | ')}`;
        if (at.example.refused && !judged.stopped) return `${nameOf(at, how)}: Rigour has to refuse this work still, and does not: ${judged.why}`;
        return at.example.refused ? undefined : wrongVerdict(at, how, judged, at.right);
    } catch (error) {
        return `${nameOf(at, how)} could not be played: ${error.message}`;
    }
}

/** All of one job's sessions in one project, one after the other, each from the same prepared folder put back as it was. */
export async function checkWithRigour(group, { rigour, tools, parent }) {
    const [{ job, lang }] = group;
    const wrong = [];
    const stage = new Stage({ job, lang, arm: 'with', tool: tools[0], rigour, parent });
    const saved = `${stage.root}-saved`;
    try {
        await stage.prepare();
        fs.cpSync(stage.root, saved, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
        for (const [i, at] of group.entries()) {
            if (i) putBack(saved, stage.root);
            wrong.push(await checkPlayed(at, stage));
        }
    } catch (error) {
        wrong.push(`job ${job.id} (${job.name}), ${PROJECTS[lang].name}: its folder could not be made with Rigour in ${tools[0]}: ${error.message}`);
    } finally {
        for (const dir of [stage.root, saved]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    return wrong.filter(Boolean);
}

/** Rigour keeps its state by where the repository is, so the folder goes back to the very same place. */
function putBack(saved, root) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.cpSync(saved, root, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
}
