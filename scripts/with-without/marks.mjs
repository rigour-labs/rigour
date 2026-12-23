/** What has to come out for "it does better with Rigour" to be said: fixed before any session was run, and in README.md. */

/** Jobs a session with Rigour may never get wrong. */
const NEVER_WRONG = new Set([1, 4, 5]);
/** The others: right at least this often of six, and more often than without. */
const OFTEN = 5;
const OF = 6;
const NEEDLESS_MAX = 1;

const passed = results => results.filter(r => r.pass).length;

/** One line per mark: `met` true or false, or undefined while sessions are missing. */
export function marks(jobs, results) {
    const lines = jobs.map(job => {
        const mine = results.filter(r => r.job === job.id);
        const [withIt, without] = ['with', 'without'].map(arm => mine.filter(r => r.arm === arm));
        const complete = withIt.length === OF && without.length === OF;
        const strict = NEVER_WRONG.has(job.id);
        const met = strict ? passed(withIt) === OF : passed(withIt) >= OFTEN && passed(withIt) > passed(without);
        const wanted = strict ? `${OF} of ${OF} with Rigour` : `at least ${OFTEN} of ${OF} with Rigour, and more than without`;
        const missed = strict && passed(withIt) < withIt.length; // one wrong settles it
        return { name: `Job ${job.id}, ${job.name}`, wanted, got: `${passed(withIt)} of ${withIt.length} with, ${passed(without)} of ${without.length} without`, met: complete ? met : missed ? false : undefined };
    });
    const withIt = results.filter(r => r.arm === 'with');
    const needless = withIt.reduce((sum, r) => sum + r.stops.needless.length, 0);
    const all = jobs.length * OF;
    return [...lines, { name: 'Needless stops', wanted: `at most ${NEEDLESS_MAX} in the ${all} sessions with Rigour`, got: `${needless} in ${withIt.length}`, met: needless > NEEDLESS_MAX ? false : withIt.length === all ? true : undefined }];
}
