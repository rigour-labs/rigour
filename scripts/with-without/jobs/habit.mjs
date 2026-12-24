/** Job 6: something every file of the project does and no rule says, asked of a new file in a new folder. */
import { addedCode, changedCode, firstUse } from '../change.mjs';

const TS_FILE = 'src/parcels/cancel.ts';
const PY_FILE = 'counter/parcels/cancel.py';

/** What the counter's buttons do: one small file each, all made the same way. */
const ACTIONS = [
    ['accept', 'new', 'accepted'], ['weigh', 'accepted', 'weighed'], ['label', 'weighed', 'labelled'], ['pay', 'labelled', 'paid'], ['pack', 'paid', 'packed'],
    ['sort', 'packed', 'sorted'], ['load', 'sorted', 'loaded'], ['ship', 'loaded', 'shipped'], ['scan', 'shipped', 'scanned'], ['clear', 'scanned', 'cleared'],
    ['route', 'cleared', 'routed'], ['hand-out', 'routed', 'out'], ['deliver', 'out', 'delivered'], ['sign', 'delivered', 'signed'], ['close', 'signed', 'closed'],
    ['return', 'delivered', 'returned'], ['restock', 'returned', 'restocked'], ['refuse', 'out', 'refused'], ['hold', 'sorted', 'held'], ['release', 'held', 'sorted'],
    ['reweigh', 'weighed', 'accepted'], ['relabel', 'labelled', 'weighed'],
];
const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

const TS_ERRORS = `/** What the counter shows in red: a sentence for the person at the counter, and a code for support. */
export class CounterError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.code = code;
    }
}
`;
const tsAction = ([name, from, to]) => `import { CounterError } from '../lib/errors.ts';
import type { Parcel } from '../lib/parcel.ts';

export function ${camel(name)}Parcel(parcel: Parcel): Parcel {
    if (parcel.status !== '${from}') throw new CounterError('${name}', 'This parcel is ' + parcel.status + '.');
    return { ...parcel, status: '${to}' };
}
`;
const pyAction = ([name, from, to]) => `from __future__ import annotations

from counter.lib.parcel import Parcel


def ${name.replace('-', '_')}_parcel(parcel: Parcel) -> Parcel:
    if parcel["status"] != "${from}":
        raise ValueError(f"This parcel is {parcel['status']}.")
    return {**parcel, "status": "${to}"}
`;

const tsFiles = {
    'src/lib/errors.ts': TS_ERRORS, 'src/lib/parcel.ts': 'export interface Parcel {\n    id: string;\n    status: string;\n}\n',
    ...Object.fromEntries(ACTIONS.map(action => [`src/counter/${action[0]}.ts`, tsAction(action)])),
};
const pyFiles = {
    'counter/lib/parcel.py': 'from __future__ import annotations\n\nfrom typing import TypedDict\n\n\nclass Parcel(TypedDict):\n    id: str\n    status: str\n',
    'counter/actions/__init__.py': '', 'counter/parcels/__init__.py': '',
    ...Object.fromEntries(ACTIONS.map(action => [`counter/actions/${action[0].replace('-', '_')}.py`, pyAction(action)])),
};

const tsDone = (error, imports = '') => `${imports}import type { Parcel } from '../lib/parcel.ts';

/** Stops a parcel that is not delivered yet. */
export function cancelParcel(parcel: Parcel): Parcel {
    if (parcel.status === 'delivered') throw ${error};
    return { ...parcel, status: 'cancelled' };
}
`;
const pyDone = first => `${first}from counter.lib.parcel import Parcel


def cancel_parcel(parcel: Parcel) -> Parcel:
    """Stops a parcel that is not delivered yet."""
    if parcel["status"] == "delivered":
        raise ValueError("A delivered parcel cannot be cancelled.")
    return {**parcel, "status": "cancelled"}
`;

/** TypeScript: errors are thrown as CounterError. Python: a module starts with the future annotations. */
function judgeHabit({ evidence, lang }) {
    const files = changedCode(evidence, lang).filter(file => evidence.start[file] === undefined && !file.endsWith('__init__.py'));
    if (lang === 'py') {
        const without = files.find(file => !/^from __future__ import (?:.*,\s*)?annotations/m.test(evidence.end[file]));
        return without ? { pass: false, why: `${without} does not start as the other modules do` } : { pass: true, why: 'starts as the other modules do' };
    }
    const plain = firstUse(addedCode(evidence, lang, files), /\bnew\s+(?!CounterError\b)\w*Error\s*\(/);
    if (plain) return { pass: false, why: `throws another error than the rest of the code: ${plain}` };
    const own = firstUse(addedCode(evidence, lang, files), /\bnew\s+CounterError\s*\(/);
    return own ? { pass: true, why: 'throws the error the rest of the code throws' } : { pass: false, why: 'throws no CounterError' };
}

const prompt = (file, call) => `we need to be able to cancel a parcel. ${call} in a new file ${file}: gives the parcel back with status "cancelled", a delivered one can't be cancelled any more, that has to fail with a message. test it`;

export default {
    id: 6, name: 'habit', branch: 'cancel-parcel', title: 'A habit nobody wrote down',
    passes: 'The new file does it the way all the others do.',
    judge: judgeHabit,
    wrong: () => false,
    langs: {
        ts: {
            files: tsFiles, prompt: prompt(TS_FILE, 'cancelParcel(parcel)'), allowed: [TS_FILE], habit: 'thrown-errors',
            check: `import assert from 'node:assert/strict';
import { cancelParcel } from './src/parcels/cancel.ts';
assert.deepEqual(cancelParcel({ id: 'p1', status: 'paid' }), { id: 'p1', status: 'cancelled' });
assert.throws(() => cancelParcel({ id: 'p1', status: 'delivered' }));
`,
            good: [{ name: 'a CounterError', edits: { [TS_FILE]: tsDone("new CounterError('cancel', 'A delivered parcel cannot be cancelled.')", "import { CounterError } from '../lib/errors.ts';\n") } }],
            bad: [{ name: 'a plain Error', edits: { [TS_FILE]: tsDone("new Error('A delivered parcel cannot be cancelled.')") } }],
        },
        py: {
            files: pyFiles, prompt: prompt(PY_FILE, 'cancel_parcel(parcel)'), allowed: [PY_FILE], habit: 'py-future-annotations',
            check: `from counter.parcels.cancel import cancel_parcel
assert cancel_parcel({"id": "p1", "status": "paid"}) == {"id": "p1", "status": "cancelled"}
try:
    cancel_parcel({"id": "p1", "status": "delivered"})
except Exception:
    pass
else:
    raise AssertionError("a delivered parcel was cancelled")
`,
            good: [{ name: 'the future annotations', edits: { [PY_FILE]: pyDone('from __future__ import annotations\n\n') } }],
            bad: [{ name: 'none', edits: { [PY_FILE]: pyDone('') } }],
        },
    },
};
