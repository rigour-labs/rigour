/**
 * Whether a written rule is an order ("must", "never do x") or advice. Only an order can stop work, so the test is the
 * wording of an order, never a word that also describes: "every" and "only" say how much, "required" as often
 * describes a setting, and "the cache never expires" states a fact. When the wording leaves it open the rule is advice, which a person can turn
 * into a stop (rule-settings.ts); the other way round, Rigour would stop people on a sentence nobody meant as an order.
 */

/** Code and quoted words are what a rule talks about, not how it is worded: `never` in backticks orders nothing. */
function wordingOf(text: string): string {
    return text
        .replace(/`[^`]*`/g, '`x`')
        .replace(/"[^"]*"|“[^”]*”/g, '"x"')
        .replace(/[*_]{1,3}(?=\S)|(?<=\S)[*_]{1,3}/g, '')
        .replace(/[’]/g, "'");
}

/** An order wherever it stands in a sentence. */
const ORDER = /\bmust(?!-)\b|\bshall\b|\b(?:is|are) (?:strictly |absolutely )?(?:forbidden|prohibited|mandatory|not allowed|not permitted)\b|\bnon-negotiable\b/i;
/** What a clause opens with when it gives an order: "never …", "always …", "do not …", perhaps after a word or two. */
const OPENS_WITH_ORDER = /^\W*(?:(?:please|also|but|and|then|instead|so|we|you|agents?)\s+){0,2}(?:never|always|do not|don't)\s+(?!worry\b|need\b|have to\b|be (?:afraid|surprised)\b)[\w`"]/i;
/** "Always runs the expensive comparison", "never expires": what something does, not what to do. An order's verb has no s, but for these. */
const STATES_A_FACT = /\b(?:never|always)\s+(?!(?:pass|bypass|process|access|address|focus|express|discuss|miss|dismiss|cross|guess|compress|suppress|press|alias)\b)[a-z]+s\b/i;
/** A sentence whose later clauses can give the order: one that opens with a condition ("When x, never y") or an instruction ("Use x, never y"). */
const LEADS_TO_ORDER = /^\W*(?:when|whenever|if|before|after|for|in|on|once|while|unless|to|during|outside|inside|at|as|under|within|use|prefer|call|pass|keep|run|add|write|return|wrap|check|set|import|put|make|ensure|follow|read|treat|name|store|log|throw|avoid|create|update|test|validate|handle|declare|define|place|move|start|leave)\b/i;
/** The longest label before a dash that still reads as one: "Migrations - never edit an applied one". */
const LABEL_WORDS = 4;

export const sentencesOf = (wording: string): string[] => wording.split(/(?<=[.!?])\s+|[;:]\s+/).filter(part => part.trim());

const opensWithOrder = (clause: string): boolean => {
    const opening = OPENS_WITH_ORDER.exec(clause);
    return !!opening && !STATES_A_FACT.test(clause.slice(0, opening[0].length + 30).split(/\s+/).slice(0, 5).join(' '));
};

function orders(sentence: string): boolean {
    if (ORDER.test(sentence)) return true;
    if (opensWithOrder(sentence)) return true;
    const [first, ...later] = sentence.split(/,\s+|\s+[-–—]+\s+|\s*[–—]\s*|\s+\(/);
    const label = first.trim().split(/\s+/).length <= LABEL_WORDS && !sentence.startsWith(`${first},`);
    return (label || LEADS_TO_ORDER.test(first)) && later.some(opensWithOrder);
}

/** The sentences of a rule that give an order, as worded. */
export function orderSentences(text: string): string[] {
    // In a descriptive list ("What the report shows: the issues that must be fixed, ...")
    // the relative clause identifies a category. Keep direct orders, including later ones in the same list.
    const wording = wordingOf(text).replace(
        /(^|[.!?]\s+)what (?:the |this )?[^.!?:;]{1,80}\b(?:shows|lists|includes|reports|rejects|refuses|displays)\b[^.!?:;]{0,60}:\s+(?:the )?[^.!?:;,]{1,80}\b(?:that|which) must be (?:fixed|resolved|addressed|reviewed)(?=,)/gi,
        match => match.replace(/\b(that|which) must be /i, '$1 are '),
    );
    return sentencesOf(wording).filter(orders);
}

/** Whether the rule is worded as an order: a break of one can stop work. */
export function isOrder(text: string): boolean {
    return orderSentences(text).length > 0;
}
