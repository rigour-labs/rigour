/**
 * The scorer tried on work whose verdict is known: for every job, in both languages, a good session has to pass and each
 * bad one has to fail, without Rigour and through its hooks. Runs before any real session, which does not start unless
 * every verdict here is right.
 */
import { cases, checkMadeUp, checkWithRigour } from './cases.mjs';
import { pool } from './exec.mjs';
import { PROJECTS } from './projects.mjs';

/** One group per job and project; the tools take turns, so each tool's hooks are in it. */
const groupsOf = all => [...Map.groupBy(all, at => `${at.job.id}${at.lang}`).values()];

/** Everything that is wrong, one line each; empty when real sessions may start. */
export async function selfCheck({ rigour, tools, parent, size = 4, say = () => undefined }) {
    const all = cases();
    say(`Checking the scorer on ${all.length} made-up sessions without Rigour...`);
    const wrong = await pool(size, all, at => checkMadeUp(at));
    say(`...and on the same ${all.length} through the hooks of the Rigour under test (a few minutes)...`);
    const groups = groupsOf(all);
    const turn = (_, i) => [...tools.slice(i % tools.length), ...tools.slice(0, i % tools.length)];
    wrong.push(...(await pool(size, groups, async (group, i) => {
        const found = await checkWithRigour(group, { rigour, tools: turn(group, i), parent });
        say(`  job ${group[0].job.id} in ${PROJECTS[group[0].lang].name}: ${found.length ? 'WRONG' : 'right'}`);
        return found;
    })).flat());
    return wrong.filter(Boolean);
}
