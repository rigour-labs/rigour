/**
 * Semantic Bugs Gate: type-aware rules that prove a defect before reporting it.
 *
 * Each rule traces a value from where it enters to where it does harm, across
 * files when needed (see src/semantic/). A finding names both ends; anything
 * the engine cannot resolve produces no finding.
 */
import { Gate, GateContext } from './base.js';
import { Failure, Provenance } from '../types/index.js';
import { FileScanner } from '../utils/scanner.js';
import { Logger } from '../utils/logger.js';
import { ALL_RULES, analyzeFiles, BUILT_IN_RULES } from '../semantic/engine.js';
import { compileLearnedRule, LEARNED_PREFIX } from '../semantic/learn/compile.js';
import { loadLearnedRules } from '../semantic/learn/store.js';
import type { SemanticFinding, SemanticRule } from '../semantic/types.js';
import { clipAtWord } from '../utils/finding-text.js';

export interface SemanticBugsConfig {
    enabled?: boolean;
    /** Rule ids to run (`learned/<id>` for a learned rule); all rules when omitted. */
    rules?: string[];
}

const SOURCE_PATTERNS = ['**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}'];
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

export class SemanticBugsGate extends Gate {
    constructor(private readonly config: SemanticBugsConfig = {}) {
        super('semantic-bugs', 'Semantic Bug Detection');
    }

    protected get provenance(): Provenance { return 'traditional'; }

    async run(context: GateContext): Promise<Failure[]> {
        const files = (await FileScanner.findFiles({
            cwd: context.cwd,
            patterns: context.patterns || SOURCE_PATTERNS,
            ignore: context.ignore,
        })).filter(file => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file) && !/\.d\.[cm]?ts$/i.test(file) && !TEST_FILE.test(file));
        if (files.length === 0) return [];

        const rules = this.selectRules(context.cwd);
        if (rules.length === 0) return [];
        Logger.info(`Semantic Bugs: analyzing ${files.length} files with ${rules.length} rule(s)`);
        return analyzeFiles(context.cwd, files, { rules }).map(finding => this.toFailure(finding));
    }

    /** Built-in rules plus the repository's learned rules (`.rigour/rules/`), filtered by config. */
    private selectRules(cwd: string): SemanticRule[] {
        const learned = loadLearnedRules(cwd).map(rule => compileLearnedRule(rule));
        const wanted = this.config.rules;
        // Named rules may include opt-in candidates; unnamed, only the default set runs.
        return wanted?.length ? [...ALL_RULES, ...learned].filter(rule => wanted.includes(rule.id)) : [...BUILT_IN_RULES, ...learned];
    }

    private toFailure(finding: SemanticFinding): Failure {
        const failure = this.createFailure(
            `${finding.message}\n${finding.evidence.map(e => `  at ${e}`).join('\n')}`,
            [finding.file],
            finding.hint,
            `[${finding.rule}] ${headline(finding.message)}`,
            finding.line,
            finding.endLine,
            finding.severity,
        );
        const category = finding.rule.startsWith(LEARNED_PREFIX) ? 'learned-rule' : finding.rule;
        const certainty = finding.certainty ?? 'proven';
        return {
            ...failure,
            provenance: finding.provenance, source: 'ast', category,
            verified: certainty === 'proven', confidence: certainty === 'proven' ? 1 : 0.6, certainty,
            // Keyed without its line, so a dismissal holds when edits above move it: a rule's own key (learned rules), or
            // the rule, the function it is in, and its message and evidence (lines are left out by quiet.ts findingKey).
            keyDetails: finding.key ?? [finding.rule, finding.scope ?? '', finding.message, ...finding.evidence].join('\u0000'),
            // What it was keyed on before: a learned rule's key, the engine's own rules their details.
            ...(finding.key ? { legacyKeyDetails: finding.key } : {}),
        };
    }
}

const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf)$/i;

/**
 * The finding's first sentence, whole: it ends at a `.` or `;` followed by a space or the end, outside parentheses
 * and not after an abbreviation (`e.g.`). Shortened only past 160 characters, by `clipAtWord`.
 */
function headline(message: string): string {
    let end = message.length;
    let depth = 0;
    for (let i = 0; i < message.length; i++) {
        const c = message[i];
        if (c === '(') depth++;
        else if (c === ')') depth = Math.max(0, depth - 1);
        else if ((c === '.' || c === ';') && depth === 0 && (i + 1 === message.length || /\s/.test(message[i + 1])) && !ABBREVIATION.test(message.slice(0, i))) {
            end = i;
            break;
        }
    }
    return clipAtWord(message.slice(0, end));
}
