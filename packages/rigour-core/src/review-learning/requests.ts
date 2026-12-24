/**
 * Which review points ask for nothing: a review tool's status and scaffolding, a description of what the pull
 * request does, praise and thanks, and status reports. They are not lessons, so learning skips them and counts them
 * ("skipped: not a request").
 *
 * Conservative: a point is skipped only when it matches one of these shapes AND carries no sign of a request (an
 * instruction, a modal, a question, a "but"), or, for praise and status, of a problem ("by accident", "though").
 * A line that is wholly a tool's or a status report's own wording is skipped whatever words it uses. When unsure, it
 * is kept.
 */

import { plain } from './body-sections.js';

/** Why a point is not a request, as counted. */
export type NotRequestReason = 'review tool status' | 'describes the change' | 'praise or thanks' | 'status report';

/** An instruction, a modal, a question or a contrast: any of these and the point is kept. */
const ASKS = /\?|\b(?:should|must|need|needs|could|would|can we|can you|let'?s|please|consider|maybe|might|instead|but|however|why|avoid|don'?t|do not|never|always|make sure|ensure)\b|^(?:use|pick|keep|move|read|filter|check|change|drop|add|remove|pass|split|prefer|replace|rename|derive|select|return|validate|extract|bound|lock|fix|update|document|guard|gate|mark|explain|apply|persist|close|release|wrap|await|call|set|reuse)\b/i;

/** A review tool's own scaffolding: verdict banners, overview headings, review metadata, prompts to rerun it. */
const TOOL_STATUS = /^(?:changes recommended|approval recommended|copilot review overview|pull request overview|review details|file summaries|what changed in this pr|suppressed comments|previously missed|files reviewed:|comments generated:|review effort(?: level)?:|findings:|open \(\d+\)|get a fresh assessment|once you've addressed the issues|learn more in the docs|add a code-review agent skill)/i;

/**
 * What a review tool says about itself and its run, whatever the tool: its settings and how to change them, how to call
 * it, a request for feedback, its footer. Each pattern takes the line's own words, never a topic: "You can disable this
 * check by passing `force`" is about the code, and "Use `@Transactional`" is no command to a bot.
 */
const TOOL_LINES = [
    /^(?:configuration used|review profile|(?:last )?reviewed commit|actionable comments posted|review (?:triggered|requested) by|run id):/i,
    /^files (?:selected for processing|processed|skipped from review|ignored due to path filters|with no reviewable changes)(?: \(\d+\))?$/i,
    /^[\w@.~/[\]()+-]+\.\w+ \(\d+ hunks?\)$/i,
    /^(?:reviewing files that changed (?:from|between)|currently (?:processing|reviewing) (?:new |the )?changes in this)\b/i,
    /^(?:re-?)?review (?:is )?(?:in progress|queued|skipped|paused|complete|completed|finished)\W*$/i,
    /^review (?:was )?triggered by (?:a |the )?(?:push|commit|comment|schedule|request)\b[^,;:]*$/i,
    /^(?:(?:pro )?tips?:? )?you can (?:disable|enable|customi[sz]e|configure|turn (?:off|on)|mute|change|adjust) (?=.*\b(?:reviews?|status message|summary|walkthrough|these comments|bot)\b).*\b(?:config|configuration|settings?|dashboard|\.?\w+\.(?:ya?ml|json|toml))(?: file| page)?\W*$/i,
    /^(?:comment|reply|type|use|mention|tag|say)(?: with| to)? @[\w-]+ .*\b(?:to (?:re-?)?(?:trigger|request|start|stop|pause|resume|run|generate)\b.*\b(?:reviews?|summary)|to (?:see|get|show|list)\b.*\b(?:commands?|help|options))\b/i,
    /^(?:was this (?:\w+ )?(?:helpful|useful)\b|react with (?:(?:an? )?(?:thumbs|emoji|reaction)|or |to )|thanks? (?:you )?for using\b)/i,
    /^(?:generated|powered|posted|reviewed|summary|review) by \S*(?:bot|review|assistant)\S*(?: (?:for|on|at)\b[^,;:]*)?\W*$/i,
    /^this (?:review|comment|summary|message) (?:was|is) (?:auto-?generated|(?:generated|posted|created) automatically|automatically (?:generated|posted|created))(?: (?:by|for|on)\b[^,;:]*| and may contain (?:mistakes|errors))?\W*$/i,
];

/** Words a report on a round of review is made of: a line of nothing else says what was read, not what is wrong. */
const ROUND = 'again|all|the|this|these|latest|last|newest|new|changed|modified|updated|\\d+|of|out|in|on|and|after|since|for|with|found|generated|left|no|issues?|comments?|findings?|suggestions?|pull|request|pr|push|commits?|changes?|files?|round|revision|update|version|once|more';
const COMMIT = '(?:commits? )?[0-9a-f]{7,40}\\b';
/** A report on the state of the review, the whole line of it: no word left over that could name a problem. */
const REPORTS = [
    new RegExp(`^(?:all |both )?(?:addressed|fixed|resolved|done|handled|applied|implemented|corrected|pushed)(?: (?:this|these|it|both|all))? (?:in|by|as of|with) (?:${COMMIT}(?:(?:,| to| and|,? and) ${COMMIT})*|(?:the|my|this) (?:latest|last|newest|new|next)? ?(?:push|commit|revision|round|version))(?:\\W*$|[,.;]? (?:see|thanks|thank you|ptal)\\b)`, 'i'),
    new RegExp(`^(?:re-?)?review(?:ed|ing)(?:[\\s,/]+(?:${ROUND})\\b)+\\W*$`, 'i'),
    /^\d+ ?(?:of|\/|out of) ?\d+ (?:required |ci |status )?(?:checks?|tests?|jobs?|builds?|suites?) (?:have |are |is )?(?:pass(?:ed|ing)?|fail(?:ed|ing)?|green|succeeded|successful|completed?)\W*$/i,
    /^no (?:(?:new|further|more|other|major|blocking|actionable|critical|significant) )*(?:issues?|comments?|findings?|problems?|concerns?|changes)(?: (?:(?:were|was|are) )?(?:found|detected|identified|raised|requested|needed|required|from me|to report))?(?: (?:in|on|since|with) (?:this|the) (?:(?:latest|last|new|whole) )?(?:pr|pull request|push|commit|round|review|changes?|diff|revision|update|version))?\W*$/i,
    /^nothing (?:else|more|further|blocking|to (?:add|flag|report))(?: (?:from me|from my side|here))?\W*$/i,
    /^(?:the |all )*(?:ci|build|pipeline|lint|tests?|checks?) (?:(?:is|are|has|have|all) )*(?:passed|passing|green|succeeded|successful)(?: (?:now|again|in [\dhms. ]+|(?:after|on|since) (?:the|this) (?:rebase|merge|push|latest \w+|last \w+)))?\W*$/i,
    /^(?:\w+ )?coverage (?:is|:|at|stays at) ?\d+(?:\.\d+)?%(?: \([^)]*\))?(?: (?:compared to|against|vs\.?|on) (?:the )?(?:base|main|master|target)(?: branch)?)?\W*$/i,
];

/** A sign that praise or a status report goes on to a problem: with one, the point is kept. */
const PROBLEM = /\b(?:not|only|though|although|except|unless|because|unsure|doubt|whether|if|by accident|wrong|none|skipped|missing|\w*leaks?|fails?|failing|breaks?|broken|has no|have no|still (?!main|next|master))\b|n't\b/i;

/**
 * A sentence describing what the pull request does, as an overview writes it: a third-person verb first. Only in a
 * review body: on a line, from a person, the same shape states a defect ("Loads every row on each request.").
 */
const DESCRIBES = /^(?:adds|updates|introduces|extends|integrates|restricts|supports|implements|defines|refactors|moves|renames|replaces|improves|enables|exposes|persists|propagates|localizes|guards|tests|covers|documents|applies|uses|reads|builds|creates|loads|renders|styles|provides|preserves|parses|bumps|upgrades|migrates|wires|allows|reworks|simplifies|splits|consolidates)\b/i;

/** Praise and thanks that close or open a review. */
const PRAISE = /^(?:lgtm|looks good|looks great|looks fine|nice(?! to have)|great|thanks|thank you|thx|awesome|well done|good catch|love (?:this|it)|perfect|excellent|approved(?=\W*$|[,.!;])|approving(?=\W*$|[,.!;])|ship it|good to (?:go|merge)|ready to merge)\b|\b(?:is|are|looks?) (?:correct|fine|right|good|great|excellent)\b\W*$/i;
/** What follows an opening word of praise: a whole statement there ("Nice, the second branch keeps the handle open.") is a point of its own. */
const AFTER_PRAISE = /^[^,.;:!—–]*(?:[,.;:!—–]+|\s-\s)\s*(.+)$/;
const STATEMENT_WORDS = 4;

/** A report on the state of the pull request rather than a request about its code. */
const STATUS = /\b(?:\d+ tests? (?:pass(?:ing|ed)?|green)|all tests pass(?:ing|ed)?|ci (?:is )?(?:green|passing)|tests? (?:are )?(?:passing|green)|lint (?:went|goes) from|base branch (?:stays|is still)|rebased (?:on|onto)|merged (?:main|master|next) in)\b/i;

/** Where a point was made: a comment on lines of code, or a review body (where a tool or the author summarises). */
export type PointPlace = 'inline' | 'body';

/** Whether a point reads as a description of the change: a third-person verb first ("Adds…", "Splits…"). */
export function describesChange(point: string): boolean {
    return DESCRIBES.test(plain(point));
}

/** Whether a point carries a sign of a request: an instruction, a modal, a question, a contrast. */
export function asksSomething(point: string): boolean {
    return ASKS.test(plain(point));
}

/** Praise and nothing more: no sign of a problem, and no statement of its own after the praise. */
function onlyPraise(text: string): boolean {
    if (!PRAISE.test(text)) return false;
    const rest = AFTER_PRAISE.exec(text)?.[1];
    return !rest || rest.split(/\s+/).length < STATEMENT_WORDS || PRAISE.test(rest) || REPORTS.some(shape => shape.test(rest));
}

/** Whether a sentence says that something is wrong or asks for something: what follows a word of thanks and is the point. */
export function raisesSomething(sentence: string): boolean {
    return !notARequest(sentence, 'inline') && (asksSomething(sentence) || PROBLEM.test(plain(sentence)));
}

/** Why this point asks for nothing, or undefined when it may ask for something (kept). */
export function notARequest(point: string, place: PointPlace): NotRequestReason | undefined {
    const text = plain(point);
    if (!text) return undefined;
    if (TOOL_STATUS.test(text) || TOOL_LINES.some(shape => shape.test(text))) return 'review tool status';
    if (REPORTS.some(shape => shape.test(text))) return 'status report';
    if (asksSomething(text)) return undefined;
    if (!PROBLEM.test(text)) {
        if (STATUS.test(text)) return 'status report';
        if (onlyPraise(text)) return 'praise or thanks';
    }
    if (place === 'body' && describesChange(text)) return 'describes the change';
    return undefined;
}

/**
 * Why a body point's place makes it ask for nothing: a tool's help block is never review; a change summary's bullet,
 * a praise list's and a list of what was fixed since the last round are skipped unless they ask for something. A
 * person's "## Summary" often lists defects as plain statements, so there the bullet must also read as a description;
 * in a bot's body the place is enough.
 */
export function skippedByPlace(point: string, place: NotRequestReason | undefined, source: 'person' | 'bot' | undefined): NotRequestReason | undefined {
    if (place === 'review tool status') return place;
    if (!place || asksSomething(point)) return undefined;
    if (place === 'describes the change') return source === 'bot' || describesChange(point) ? place : undefined;
    return place;
}
