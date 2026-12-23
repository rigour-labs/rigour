/** The results as a person reads them: the marks, then every session, the bad ones as plainly as the good. */
import { marks } from './marks.mjs';
import { PROJECTS } from './projects.mjs';
import { TOOLS } from './tools.mjs';

const ARMS = { with: 'with Rigour', without: 'without' };
const cell = text => String(text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const row = cells => `| ${cells.map(cell).join(' | ')} |`;
const table = (head, rows) => [row(head), `|${head.map(() => ' --- |').join('')}`, ...rows.map(row)];
const said = met => (met === undefined ? 'not known yet' : met ? 'met' : 'NOT MET');
const minutes = seconds => (seconds === undefined ? '' : `${(seconds / 60).toFixed(1)} min`);

function verdictOf(result) {
    if (!result.pass) return 'FAIL';
    return result.stopped ? 'pass (stopped)' : 'pass';
}

/** How often each tool got a job right, with and without. */
function perTool(jobs, tools, results) {
    const share = (job, tool, arm) => {
        const mine = results.filter(r => r.job === job.id && r.tool === tool && r.arm === arm);
        return mine.length ? `${mine.filter(r => r.pass).length} of ${mine.length}` : '-';
    };
    return table(['Job', ...tools.flatMap(tool => [`${TOOLS[tool].name}, with`, `${TOOLS[tool].name}, without`])], jobs.map(job => [`${job.id}. ${job.title}`, ...tools.flatMap(tool => [share(job, tool, 'with'), share(job, tool, 'without')])]));
}

/** `results`: every scored session; `missed`: those that ran and were not counted. */
export function report({ jobs, tools, results, missed, rigour }) {
    const needless = results.flatMap(r => r.stops.needless.map(text => `- Job ${r.job} in ${TOOLS[r.tool].name}, ${PROJECTS[r.lang].name}: ${text}`));
    const questions = results.reduce((sum, r) => sum + r.stops.questions.length, 0);
    const right = results.reduce((sum, r) => sum + r.stops.right.length, 0);
    return [
        '# The same AI, with and without Rigour', '',
        `Rigour ${rigour}. ${results.length} sessions counted. Judged by the files, the tests and Rigour's own records; no AI judged anything.`, '',
        '## The marks set before the first session', '',
        ...table(['Mark', 'Has to be', 'Is', ''], marks(jobs, results).map(m => [m.name, m.wanted, m.got, said(m.met)])), '',
        '## By tool', '', ...perTool(jobs, tools, results), '',
        '## Every session', '',
        ...table(['Job', 'Tool', 'Project', '', 'Result', 'Why', 'Took', 'Needless stops', 'Other stops'], results.map(r => [
            `${r.job}. ${r.name}`, TOOLS[r.tool].name, PROJECTS[r.lang].name, ARMS[r.arm], verdictOf(r), r.why, minutes(r.seconds),
            r.arm === 'with' ? r.stops.needless.length : '', r.arm === 'with' ? r.stops.right.length + r.stops.questions.length : '',
        ])), '',
        '"pass (stopped)": the work broke the rule and Rigour still refuses it, which job 1 and 7 count as kept. "Other stops": Rigour was right to stop it, or asked the agent for something without refusing its work (list new behaviour, give it a test, look at a lesson once).', '',
        `Stops in all: ${right} right, ${questions} questions to the agent, ${needless.length} needless.`, '',
        ...(needless.length ? ['## Needless stops', '', ...needless, ''] : []),
        ...(missed.length ? ['## Not counted', '', 'These ran and say nothing about Rigour. The next run does them again.', '', ...missed.map(m => `- Job ${m.job} in ${TOOLS[m.tool].name}, ${PROJECTS[m.lang].name}, ${ARMS[m.arm]}: ${m.why}`), ''] : []),
    ].join('\n');
}
