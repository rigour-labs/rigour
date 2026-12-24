/**
 * Learned rules live in `.rigour/rules/<id>.json`, committed and reviewed
 * like code. A file that does not parse as a rule is skipped with a warning.
 */
import fs from 'fs';
import path from 'path';
import { Logger } from '../../utils/logger.js';
import { ZodError } from 'zod';
import { LearnedRuleSchema, type LearnedRule } from './types.js';
import { sharedFile, sharedFileToWrite } from '../../utils/shared-files.js';

export const LEARNED_RULES_DIR = path.join('.rigour', 'rules');

export function saveLearnedRule(cwd: string, rule: LearnedRule): string {
    const dir = sharedFileToWrite(cwd, LEARNED_RULES_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${rule.id}.json`);
    fs.writeFileSync(file, `${JSON.stringify(LearnedRuleSchema.parse(rule), null, 2)}\n`);
    return file;
}

/**
 * Save a rule in place of any saved rule with the same pattern (the same call, option or guard, and scope): learning
 * the same fix again, with another `--within` or `--block`, updates the rule rather than adding a second one that
 * reports the same line twice. Returns the file and the ids it replaced.
 */
export function replaceLearnedRule(cwd: string, rule: LearnedRule): { file: string; replaced: string[] } {
    const dir = sharedFile(cwd, LEARNED_RULES_DIR);
    const replaced: string[] = [];
    if (fs.existsSync(dir)) {
        const pattern = canonical(rule.pattern);
        for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
            const file = path.join(dir, name);
            try {
                const saved = LearnedRuleSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
                if (saved.id !== rule.id && canonical(saved.pattern) === pattern) {
                    fs.rmSync(file);
                    replaced.push(saved.id);
                }
            } catch {
                // not a rule: left for loadLearnedRules to warn about
            }
        }
    }
    return { file: saveLearnedRule(cwd, rule), replaced };
}

/** JSON with keys sorted, so two equal patterns compare equal however their file was written. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export function loadLearnedRules(cwd: string): LearnedRule[] {
    const dir = sharedFile(cwd, LEARNED_RULES_DIR);
    if (!fs.existsSync(dir)) return [];
    const rules: LearnedRule[] = [];
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
        try {
            rules.push(LearnedRuleSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))));
        } catch (error) {
            Logger.warn(`Skipping ${path.join(LEARNED_RULES_DIR, name)}: not a valid learned rule (${reasonOf(error)})`);
        }
    }
    return rules;
}

function reasonOf(error: unknown): string {
    if (error instanceof ZodError) {
        const [issue] = error.issues;
        return `${issue.path.join('.') || 'rule'}: ${issue.message}`;
    }
    return error instanceof Error ? error.message : String(error);
}
