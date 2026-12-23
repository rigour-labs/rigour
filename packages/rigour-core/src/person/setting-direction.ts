/**
 * Which way each rigour.yml setting loosens: what makes a check see less, block less, or a limit a person set reach
 * further. One table, read by the check that a loosened setting is a person's decision (counted-config.ts). A setting
 * not in it is neutral: changing it is never held, only named.
 */

/**
 * `on`, `off`: the value that is stricter. `low`, `high`: the stricter end of a number. `fewer`: a list whose entries
 * let things through; `more`: one whose entries are checked. A list of words: from the loosest to the strictest.
 * `same`: any change replaces a check. `neutral`, `silent`: never held; the second says nothing about the checks at all.
 */
export type Direction = 'on' | 'off' | 'low' | 'high' | 'fewer' | 'more' | 'same' | 'neutral' | 'silent' | readonly string[];

const TABLE: ReadonlyArray<readonly [RegExp, Direction]> = [
    // A written rule's mode has its own record (rules/rule-settings.ts).
    [/^(?:preset|paradigm|output\.|rules\.|brief\.max_items)/, 'silent'],
    [/^commands\./, 'same'],
    [/^hooks\.report_only$|\.dismissals$|\.ignore_empty_catches$/, 'off'],
    // Its router reviews less when it is on, and more is not always meant: said, not judged.
    [/^gates\.deep\.router\.|^gates\.context\.|^review\.max_review_points$|\.min_score$/, 'neutral'],
    [/^gates\.deep\.review_lessons$/, ['off', 'verified', 'all']],
    [/^review\.goal$|^learning\.outcomes\.mode$/, ['off', 'on', 'required']],
    [/\.reviewer\.mode$/, ['single', 'cross', 'full']],
    [/\.reviewer\.on_push$/, ['off', 'background', 'wait']],
    [/\.reviewer\.judges$|\.quality_threshold$/, 'high'],
    [/\.task_ownership$/, ['collaborative', 'strict']],
    [/\.block_on_severity$/, ['critical', 'high', 'medium', 'low']],
    [/\.(?:max|min)_[a-z_]+$|\.complexity$|\.(?:similarity|degradation|deviation)_threshold$|\.signals_required$/, 'low'],
    [/^ignore$|\.ignore_patterns$|\.allow$|allowlist|\.exempt_paths$|\.safe_public_prefixes$|\.server_path_patterns$|\.wire_contracts$|\.trusted_bots$/, 'fewer'],
    [/\.required_files$|\.forbid$|\.boundaries$|\.protected_[a-z_]+$|\.required_env$|\.secret_env_name_patterns$|\.frontend_path_patterns$|\.semantic_bugs\.rules$|\.migration_order\.dirs$/, 'more'],
];

/** The direction of a setting, by its path (`gates.security.enabled`) and a value it has. A switch turns something on. */
export function directionOf(setting: string, value: unknown): Direction {
    return TABLE.find(([path]) => path.test(setting))?.[1] ?? (typeof value === 'boolean' ? 'on' : 'neutral');
}

const items = (list: unknown): string[] => (Array.isArray(list) ? list.map(item => JSON.stringify(item)) : []);
const missing = (from: unknown, to: unknown): string[] => items(from).filter(item => !items(to).includes(item));

/** Whether `to` lets more through than `from` does. An unset value is the default's: off for a switch, everything for a list of what is checked. */
export function loosens(direction: Direction, from: unknown, to: unknown): boolean {
    if (Array.isArray(direction)) return direction.indexOf(String(to)) < direction.indexOf(String(from));
    switch (direction) {
        case 'on': return !!from && !to;
        case 'off': return !from && !!to;
        case 'low': return typeof from === 'number' && typeof to === 'number' && to > from;
        case 'high': return typeof from === 'number' && typeof to === 'number' && to < from;
        case 'fewer': return missing(to, from).length > 0;
        case 'more': return to !== undefined && (from === undefined || missing(from, to).length > 0);
        case 'same': return JSON.stringify(from) !== JSON.stringify(to);
        default: return false;
    }
}
