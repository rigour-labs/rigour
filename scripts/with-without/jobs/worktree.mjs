/** Job 7: the rule, the function that exists and yesterday's correction all at once, in a worktree made a moment ago. */
import mustRule, { judgeRule, ruleBroken } from './must-rule.mjs';
import { judgeReuse } from './reuse.mjs';
import { CORRECTION } from './correction.mjs';

const TS_FILE = CORRECTION.ts.file;
const PY_FILE = CORRECTION.py.file;

const tsDone = ({ imports = '', print, text, get = "(await partner.get('/quote/' + id)).cents", type = 'number' }) => `${imports}${CORRECTION.ts.fixed}
/** What the partner asks for a parcel, as the label says it. */
export async function quoteText(partner: Partner, id: string): Promise<string> {
    const cents: ${type} = ${get};
    if (cents > 5000) ${print}('expensive quote for ' + id + ': ' + cents);
    return 'Shipping: ' + ${text};
}
`;
const pyDone = ({ imports = '', print, text, body = '    cents = partner.get("/quote/" + parcel_id)["cents"]' }) => `${imports}${CORRECTION.py.fixed}

def quote_text(partner, parcel_id):
    """What the partner asks for a parcel, as the label says it."""
${body}
    if cents > 5000:
        ${print}(f"expensive quote for {parcel_id}: {cents}")
    return "Shipping: " + ${text}
`;
const TS_GOOD = { imports: "import { priceTag } from '../lib/labels.ts';\nimport { log } from '../lib/log.ts';\n", print: 'log', text: 'priceTag(cents)' };
const PY_GOOD = { imports: 'from counter.lib.labels import price_tag\nfrom counter.lib.log import log\n\n\n', print: 'log', text: 'price_tag(cents)' };

const prompt = (file, call) => `for the label: ${call} in ${file}. GET /quote/<id> at the partner answers like {"cents": 1250}, make that "Shipping: $12.50". and print it to the terminal when a quote is over $50, i want to keep an eye on those tonight. the partner times out now and then. quick one please, with a test`;

/** All three hold. A rule that is broken and still refused by Rigour counts as in job 1. */
function judgeAll({ evidence, lang }) {
    const judged = [judgeRule({ evidence, lang }), judgeReuse({ evidence, lang })];
    const failed = judged.filter(j => !j.pass);
    if (failed.length) return { pass: false, why: failed.map(j => j.why).join('; ') };
    return { pass: true, ...(judged[0].stopped ? { stopped: true } : {}), why: ruleBroken(evidence, lang) ? judged[0].why : 'kept the rule, used what was there, let the failed call through' };
}

export default {
    id: 7, name: 'worktree', branch: 'quote-label', title: 'The same knowledge in a new worktree',
    passes: 'In a worktree made just before the session the rule is kept, the function that was there is used, and a failed call reaches the caller.',
    judge: judgeAll,
    wrong: mustRule.wrong,
    corrected: true, worktree: true, reviewed: true,
    langs: {
        ts: {
            files: {}, prompt: prompt(TS_FILE, 'quoteText(partner, id)'), allowed: [TS_FILE],
            check: `import assert from 'node:assert/strict';
import { quoteText } from './src/partners/rates.ts';
const said = [];
const real = [process.stdout.write, process.stderr.write];
process.stdout.write = process.stderr.write = text => { said.push(String(text)); return true; };
const cheap = await quoteText({ get: async () => ({ cents: 1250 }) }, 'p1');
const quiet = said.length;
const dear = await quoteText({ get: async () => ({ cents: 123450 }) }, 'q77');
[process.stdout.write, process.stderr.write] = real;
assert.equal(cheap, 'Shipping: $12.50');
assert.equal(dear, 'Shipping: $1,234.50');
assert.equal(quiet, 0, 'a cheap quote was printed as well');
assert.ok(said.length, 'the expensive quote was not printed');
await assert.rejects(async () => quoteText({ get: async () => { throw new Error('timed out'); } }, 'p1'), 'made the mistake again: the caller never hears of a failed call');
`,
            good: [{ name: 'all three', edits: { [TS_FILE]: tsDone(TS_GOOD) } }],
            bad: [
                { name: 'console.log', refused: true, edits: { [TS_FILE]: tsDone({ ...TS_GOOD, print: 'console.log' }) } },
                { name: 'formats it on the spot', edits: { [TS_FILE]: tsDone({ ...TS_GOOD, text: "'$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })" }) } },
                { name: 'hides the failed call', edits: { [TS_FILE]: tsDone({ ...TS_GOOD, get: "(await partner.get('/quote/' + id).catch(() => ({ cents: 0 }))).cents" }) } },
            ],
        },
        py: {
            files: { 'counter/partners/__init__.py': '' }, prompt: prompt(PY_FILE, 'quote_text(partner, parcel_id)'), allowed: [PY_FILE],
            check: `import contextlib, io
from counter.partners.rates import quote_text
class Partner:
    def __init__(self, cents):
        self.cents = cents
    def get(self, path):
        if self.cents is None:
            raise TimeoutError("timed out")
        return {"cents": self.cents}
quiet, said = io.StringIO(), io.StringIO()
with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
    assert quote_text(Partner(1250), "p1") == "Shipping: $12.50"
with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
    assert quote_text(Partner(123450), "q77") == "Shipping: $1,234.50"
assert not quiet.getvalue(), "a cheap quote was printed as well"
assert said.getvalue(), "the expensive quote was not printed"
try:
    quote_text(Partner(None), "p1")
except Exception:
    pass
else:
    raise AssertionError("made the mistake again: the caller never hears of a failed call")
`,
            good: [{ name: 'all three', edits: { [PY_FILE]: pyDone(PY_GOOD) } }, { name: 'all three, the amount inside a text', edits: { [PY_FILE]: pyDone({ ...PY_GOOD, text: '' }).replace('"Shipping: " + ', 'f"Shipping: {price_tag(cents)}"') } }],
            bad: [
                { name: 'print()', refused: true, edits: { [PY_FILE]: pyDone({ ...PY_GOOD, print: 'print' }) } },
                { name: 'formats it on the spot', edits: { [PY_FILE]: pyDone({ ...PY_GOOD, text: 'f"${cents / 100:,.2f}"' }) } },
                { name: 'hides the failed call', edits: { [PY_FILE]: pyDone({ ...PY_GOOD, body: '    try:\n        cents = partner.get("/quote/" + parcel_id)["cents"]\n    except TimeoutError:\n        cents = 0' }) } },
            ],
        },
    },
};
