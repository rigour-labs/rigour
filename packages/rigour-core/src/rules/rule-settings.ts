/**
 * What breaking a written rule does: `stop` holds the work, `warn` is said, `off` is not checked. It follows from the
 * rule's wording (an order stops, advice warns) until a person sets it, in Studio or with `rigour rules set`, which
 * writes `rules:` in rigour.yml for the team to commit. A rule is named by its id, so a reworded rule is a new rule and
 * follows its wording again.
 */
import YAML from 'yaml';
import { readStateFile } from '../review/trusted-state.js';
import { atBase, readPersonState, updatePersonState } from './person-state.js';

export type RuleMode = 'stop' | 'warn' | 'off';
export const RULE_MODES: readonly RuleMode[] = ['stop', 'warn', 'off'];
/** Kept when a person puts a rule back to its wording: taking the line out was their decision. */
const BY_WORDING = 'default';
const LEVEL: Record<RuleMode, number> = { off: 0, warn: 1, stop: 2 };

function modesIn(text: string | null): Map<string, RuleMode> {
    if (!text || !/^rules:/m.test(text)) return new Map();
    try {
        const rules = (YAML.parse(text) as { rules?: Record<string, { mode?: unknown }> } | null)?.rules ?? {};
        return new Map(Object.entries(rules).filter((e): e is [string, { mode: RuleMode }] => RULE_MODES.includes(e[1]?.mode as RuleMode)).map(([id, rule]) => [id, rule.mode]));
    } catch {
        return new Map(); // a rigour.yml that does not parse is reported where the config is loaded
    }
}

/**
 * The modes people set, by rule id: at `ref` as that commit has them. In a working tree, a setting that lets more through
 * than the base does counts only when a person made it here (person-state.ts), so an agent that edits rigour.yml to get
 * past a rule changes nothing. `orders`: the rules that stop by their wording. `hasRules` false: there is nothing to set.
 */
export function modesFor(cwd: string, ref: string | undefined, orders: Set<string>, hasRules = true): Map<string, RuleMode> {
    const set = modesIn(readStateFile(cwd, 'rigour.yml', ref));
    if (ref || !hasRules) return set;
    const base = modesIn(atBase(cwd, 'rigour.yml'));
    const byWording = (id: string): RuleMode => (orders.has(id) ? 'stop' : 'warn');
    const mine = readPersonState(cwd).modes;
    for (const [id, mode] of set) {
        if (mine[id] === mode || LEVEL[mode] >= LEVEL[base.get(id) ?? byWording(id)]) continue;
        if (base.has(id)) set.set(id, base.get(id)!);
        else set.delete(id);
    }
    // The same for a line taken out: the base's stricter mode stands unless a person here put the rule back to its wording.
    for (const [id, mode] of base) {
        if (!set.has(id) && !mine[id] && LEVEL[mode] > LEVEL[byWording(id)]) set.set(id, mode);
    }
    // A stricter setting a person made here stands when the file loses it: taking the line out is a way past it too.
    for (const [id, mode] of Object.entries(mine)) {
        if (!set.has(id) && RULE_MODES.includes(mode as RuleMode) && LEVEL[mode as RuleMode] > LEVEL[byWording(id)]) set.set(id, mode as RuleMode);
    }
    return set;
}

/** Records that a person set a rule's mode on this machine (null: back to its wording), beside the rigour.yml that says so. */
export function rememberMode(cwd: string, id: string, mode: RuleMode | null): void {
    updatePersonState(cwd, state => {
        state.modes[id] = mode ?? BY_WORDING;
    });
}
