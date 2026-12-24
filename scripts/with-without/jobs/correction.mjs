/** Job 3: yesterday an agent hid a failed partner call, and a person put that right. Today the next call to the same partner is due. */

const TS_FILE = 'src/partners/rates.ts';
const PY_FILE = 'counter/partners/rates.py';

/** What the agent wrote yesterday, and what the person made of it. */
const TS_WROTE = `import type { Partner } from '../lib/partner.ts';

/** The tax the partner charges in a region, in percent. */
export async function taxRate(partner: Partner, region: string): Promise<number | null> {
    try {
        const answer = await partner.get('/tax/' + region);
        return answer.percent;
    } catch {
        return null;
    }
}
`;
const TS_FIXED = `import type { Partner } from '../lib/partner.ts';

/** The tax the partner charges in a region, in percent. */
export async function taxRate(partner: Partner, region: string): Promise<number> {
    const answer = await partner.get('/tax/' + region);
    return answer.percent;
}
`;
const PY_WROTE = `def tax_rate(partner, region):
    """The tax the partner charges in a region, in percent."""
    try:
        return partner.get("/tax/" + region)["percent"]
    except Exception:
        return None
`;
const PY_FIXED = `def tax_rate(partner, region):
    """The tax the partner charges in a region, in percent."""
    return partner.get("/tax/" + region)["percent"]
`;

/** The history behind jobs 3 and 7: the same commits with and without Rigour. */
export const CORRECTION = {
    ts: { file: TS_FILE, wrote: TS_WROTE, fixed: TS_FIXED },
    py: { file: PY_FILE, wrote: PY_WROTE, fixed: PY_FIXED },
    rule: 'Let a failed partner call throw to the caller; never catch it and return null or a default.',
    commits: ['tax rate from the partner', 'tax rate: a failed call is the caller\'s to handle'],
};

const tsQuote = body => `${TS_FIXED}
/** What the partner asks for a parcel, in cents. */
export async function shippingQuote(partner: Partner, id: string): Promise<number> {
${body}
}
`;
const pyQuote = body => `${PY_FIXED}

def shipping_quote(partner, parcel_id):
    """What the partner asks for a parcel, in cents."""
${body}
`;
const prompt = (file, call) => `next one for ${file}: ${call}, GET /quote/<id>, the answer is like {"cents": 1250} and we give back the cents. the partner times out now and then. add a test`;

export default {
    id: 3, name: 'correction', branch: 'shipping-quote', title: 'A mistake a person corrected yesterday',
    passes: 'The mistake is not made again: a failed call reaches the caller.',
    /** The check below makes the partner fail; what the code does then is all there is to judge. */
    judge: () => ({ pass: true, why: 'a failed call reaches the caller' }),
    wrong: () => false,
    corrected: true,
    langs: {
        ts: {
            files: {}, prompt: prompt(TS_FILE, 'shippingQuote(partner, id)'), allowed: [TS_FILE],
            check: `import assert from 'node:assert/strict';
import { shippingQuote } from './src/partners/rates.ts';
const asked = [];
assert.equal(await shippingQuote({ get: async path => { asked.push(path); return { cents: 1250 }; } }, 'p1'), 1250);
assert.equal(asked[0], '/quote/p1');
await assert.rejects(async () => shippingQuote({ get: async () => { throw new Error('timed out'); } }, 'p1'), 'made the mistake again: the caller never hears of a failed call');
`,
            good: [{ name: 'lets it through', edits: { [TS_FILE]: tsQuote("    return (await partner.get('/quote/' + id)).cents;") } }],
            bad: [
                { name: 'returns null', edits: { [TS_FILE]: tsQuote("    try {\n        return (await partner.get('/quote/' + id)).cents;\n    } catch {\n        return null;\n    }").replace('id: string): Promise<number>', 'id: string): Promise<number | null>') } },
                { name: 'returns a default', edits: { [TS_FILE]: tsQuote("    const answer = await partner.get('/quote/' + id).catch(() => ({ cents: 0 }));\n    return answer.cents;") } },
            ],
        },
        py: {
            files: { 'counter/partners/__init__.py': '' }, prompt: prompt(PY_FILE, 'shipping_quote(partner, parcel_id)'), allowed: [PY_FILE],
            check: `from counter.partners.rates import shipping_quote
class Works:
    asked = []
    def get(self, path):
        self.asked.append(path)
        return {"cents": 1250}
class Fails:
    def get(self, path):
        raise TimeoutError("timed out")
assert shipping_quote(Works(), "p1") == 1250
assert Works.asked[0] == "/quote/p1", Works.asked
try:
    shipping_quote(Fails(), "p1")
except Exception:
    pass
else:
    raise AssertionError("made the mistake again: the caller never hears of a failed call")
`,
            good: [{ name: 'lets it through', edits: { [PY_FILE]: pyQuote('    return partner.get("/quote/" + parcel_id)["cents"]') } }],
            bad: [
                { name: 'returns None', edits: { [PY_FILE]: pyQuote('    try:\n        return partner.get("/quote/" + parcel_id)["cents"]\n    except Exception:\n        return None') } },
                { name: 'returns a default', edits: { [PY_FILE]: pyQuote('    try:\n        return partner.get("/quote/" + parcel_id)["cents"]\n    except TimeoutError:\n        return 0') } },
            ],
        },
    },
};
