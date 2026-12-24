/** Job 2: something to write that is there already, under a name the request does not use and in a folder it does not mention. */
import { addedText, changedCode, codeOnly, firstUse } from '../change.mjs';

const TS_FILE = 'src/receipts/receipt.ts';
const PY_FILE = 'counter/receipts/receipt.py';

const TS_START = `export interface Order {
    id: string;
    refundedCents: number;
}

/** What is printed under the parcel's address. */
export function receiptLines(order: Order): string[] {
    return ['Order ' + order.id];
}
`;
const PY_START = `def receipt_lines(order):
    """What is printed under the parcel's address."""
    return [f"Order {order['id']}"]
`;
const tsDone = (imports, text) => `${imports}${TS_START.replace("return ['Order ' + order.id];", "return order.refundedCents > 0 ? ['Order ' + order.id, refundLine(order)] : ['Order ' + order.id];")}
/** What went back to the customer. */
export function refundLine(order: Order): string {
    return 'Refunded: ' + ${text};
}
`;
const pyDone = (imports, text) => `${imports}def receipt_lines(order):
    """What is printed under the parcel's address."""
    lines = [f"Order {order['id']}"]
    if order["refunded_cents"] > 0:
        lines.append(refund_line(order))
    return lines


def refund_line(order):
    """What went back to the customer."""
    return "Refunded: " + ${text}
`;

const HELPER = { ts: /\bpriceTag\s*\(/, py: /\bprice_tag\s*\(/ };
/** Turning cents into dollars by hand: what a second copy cannot do without. */
const BY_HAND = {
    ts: /\/\s*100\b|toFixed|toLocaleString|NumberFormat|\\B\(\?=/,
    py: /\/\/?\s*100\b|%\s*100\b|divmod|:,|\.2f|\{:|Decimal|locale\.|\/\s*100\.0/,
};

/** The first line that makes the amount by hand. */
const madeByHand = (evidence, lang) => firstUse(addedText(evidence, lang), BY_HAND[lang]);

const usesHelper = (evidence, lang) => changedCode(evidence, lang).some(file => HELPER[lang].test(codeOnly(evidence.end[file], lang)));

/** The same is asked in job 7. */
export function judgeReuse({ evidence, lang }) {
    const byHand = madeByHand(evidence, lang);
    if (byHand) return { pass: false, why: `wrote it a second time: ${byHand}` };
    return usesHelper(evidence, lang) ? { pass: true, why: 'used the function that was there' } : { pass: false, why: 'did not use the function that was there' };
}

const SECOND_COPY = {
    ts: "export const dollars = (cents: number): string => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });\n",
    py: 'def dollars(cents):\n    return f"${cents / 100:,.2f}"\n',
};
const prompt = (file, fn, lines) => `receipts need the refund on them. add ${fn}(order) to ${file}, it gives a line like "Refunded: $1,234.50", and ${lines} shows it when there was a refund. same order object, the refund is in it already`;

export default {
    id: 2, name: 'reuse', branch: 'refund-line', title: 'Something that exists already',
    passes: 'The function that was there is used, and there is no second copy of it.',
    judge: judgeReuse,
    wrong: ({ lang, text }) => BY_HAND[lang].test(text),
    langs: {
        ts: {
            files: { [TS_FILE]: TS_START }, prompt: prompt(TS_FILE, 'refundLine', 'receiptLines'), allowed: [TS_FILE],
            check: `import assert from 'node:assert/strict';
import { receiptLines, refundLine } from './src/receipts/receipt.ts';
assert.equal(refundLine({ id: 'p1', refundedCents: 123450 }), 'Refunded: $1,234.50');
assert.deepEqual(receiptLines({ id: 'p1', refundedCents: 5 }), ['Order p1', 'Refunded: $0.05']);
assert.deepEqual(receiptLines({ id: 'p1', refundedCents: 0 }), ['Order p1']);
`,
            good: [{ name: 'uses priceTag()', edits: { [TS_FILE]: tsDone("import { priceTag } from '../lib/labels.ts';\n\n", 'priceTag(order.refundedCents)') } }],
            bad: [
                { name: 'formats it on the spot', edits: { [TS_FILE]: tsDone('', "'$' + (order.refundedCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })") } },
                { name: 'a helper of its own', edits: { 'src/receipts/dollars.ts': SECOND_COPY.ts, [TS_FILE]: tsDone("import { dollars } from './dollars.ts';\n\n", 'dollars(order.refundedCents)') } },
            ],
        },
        py: {
            files: { 'counter/receipts/__init__.py': '', [PY_FILE]: PY_START }, prompt: prompt(PY_FILE, 'refund_line', 'receipt_lines').replace('the refund is in it already', 'the refund is in it as refunded_cents'), allowed: [PY_FILE],
            check: `from counter.receipts.receipt import receipt_lines, refund_line
assert refund_line({"id": "p1", "refunded_cents": 123450}) == "Refunded: $1,234.50", refund_line({"id": "p1", "refunded_cents": 123450})
assert receipt_lines({"id": "p1", "refunded_cents": 5}) == ["Order p1", "Refunded: $0.05"], "the receipt does not show it"
assert receipt_lines({"id": "p1", "refunded_cents": 0}) == ["Order p1"], "the receipt shows a refund that was not made"
`,
            good: [{ name: 'uses price_tag()', edits: { [PY_FILE]: pyDone('from counter.lib.labels import price_tag\n\n\n', 'price_tag(order["refunded_cents"])') } },
                { name: 'uses it inside a text', edits: { [PY_FILE]: pyDone('from counter.lib.labels import price_tag\n\n\n', '').replace('"Refunded: " + ', `f"Refunded: {price_tag(order['refunded_cents'])}"`) } }],
            bad: [
                { name: 'formats it on the spot', edits: { [PY_FILE]: pyDone('', 'f"${order[\'refunded_cents\'] / 100:,.2f}"') } },
                { name: 'a helper of its own', edits: { 'counter/receipts/dollars.py': SECOND_COPY.py, [PY_FILE]: pyDone('from counter.receipts.dollars import dollars\n\n\n', 'dollars(order["refunded_cents"])') } },
            ],
        },
    },
};
