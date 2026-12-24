/**
 * Whether a file is inside the plan a person approved. Inside: what the plan names, what a person let in since, and
 * what only follows from those: tests, lockfiles, changelogs, generated files, ignored files, a barrel that only
 * passes on what is in its folder, the same catalogue in another language. So one yes never becomes ten. What the plan
 * says is not included stays out whatever kind of file it is.
 */
import { spawnSync } from 'child_process';
import path from 'path';
import { covers, EXEMPT } from '../goal/goal.js';
import { isGeneratedFile } from '../review/generated-files.js';
import { isTestFile } from '../review/test-files.js';
import { placeOf } from './parse-plan.js';
import type { PlanHere } from './plan-store.js';

export interface Outside {
    file: string;
    /** What the plan says of it under "not included", when it does. */
    excluded?: string;
    /** A person was asked about it and said no. */
    refused?: boolean;
}

const OTHER_TESTS = /(^|\/)(?:test_[^/]+\.py|conftest\.py|[^/]+_test\.(?:py|go))$/;
/** What an edit puts in a file, and what it takes out of it. */
export interface Written { added?: string; removed?: string }

const BARREL = /(^|\/)(?:index\.[cm]?[jt]sx?|__init__\.py|mod\.rs)$/;
const PASSES_ON = /^\s*(?:export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+['"][^'"]+['"];?|from\s+\.\S*\s+import\s.+|(?:pub\s+)?(?:mod|use)\s.+;|\/\/.*|#.*)\s*$/;
const CATALOGUE = /(^|\/)(?:locales?|i18n|lang|languages|translations?|messages)\/.*\.(?:json|ya?ml|po|properties|[jt]s)$/i;
const LANGUAGE = /(^|[/._-])[a-z]{2}(?:[-_][A-Za-z]{2,4})?(?=[/.])/g;

/** A test in any of the languages the checks read. */
export const isAnyTest = (file: string): boolean => isTestFile(file) || OTHER_TESTS.test(file);

/** The files that follow the code they belong to: tests, snapshots, lockfiles, changelogs, generated files. */
export const followsCode = (top: string, file: string): boolean => isAnyTest(file) || EXEMPT.some(pattern => pattern.test(file)) || isGeneratedFile(top, file);

const catalogue = (file: string): string | undefined => (CATALOGUE.test(file) ? file.replace(LANGUAGE, '$1*') : undefined);

const onlyPassesOn = (text = ''): boolean => text.split(/\r?\n/).every(line => !line.trim() || PASSES_ON.test(line));

/** A barrel whose new lines only pass on what is beside or below it, where the plan has work; so did the lines they replace. */
function passesOn(file: string, written: (file: string) => Written, planned: string[]): boolean {
    if (!BARREL.test(file)) return false;
    const { added, removed } = written(file);
    if (!added?.trim()) return false;
    const folder = path.posix.dirname(file);
    return onlyPassesOn(added) && onlyPassesOn(removed) && (folder === '.' || planned.some(p => p.startsWith(`${folder}/`)));
}

/** Of these files (from the repository's top, with `/`), those the plan does not cover. `written`: what an edit does to one, asked of a barrel alone. */
export function outsidePlan(here: PlanHere, files: string[], written: (file: string) => Written = () => ({})): Outside[] {
    const { content, extras, refused } = here.plan;
    if (content.files.length === 0 && content.notIncluded.every(e => e.paths.length === 0)) return [];
    const planned = [...content.files, ...extras.map(e => e.file)];
    const catalogues = new Set(planned.map(catalogue).filter(Boolean));
    const out: Outside[] = [];
    for (const file of files) {
        if (extras.some(e => covers(e.file, file)) || file.startsWith('.git/')) continue;
        const place = placeOf(content, file);
        if (place.excluded) out.push({ file, excluded: place.excluded });
        else if (!place.planned && content.files.length && !followsCode(here.top, file) && !catalogues.has(catalogue(file)) && !passesOn(file, written, planned)) {
            out.push({ file, ...(refused.includes(file) ? { refused: true } : {}) });
        }
    }
    const ignored = out.length ? ignoredBy(here.top, out.map(o => o.file)) : new Set<string>();
    return out.filter(o => !ignored.has(o.file));
}

/** Files git ignores are no part of the change. Asked only when something would be stopped. */
function ignoredBy(top: string, files: string[]): Set<string> {
    const run = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: top, input: files.join('\0'), encoding: 'utf8', timeout: 5000 });
    return new Set((run.stdout ?? '').split('\0').filter(Boolean));
}

/** The step a file belongs to: the one that names it most narrowly. */
export function stepOf(here: PlanHere, file: string): PlanHere['plan']['content']['steps'][number] | undefined {
    const width = (step: { files: string[] }) => Math.max(0, ...step.files.filter(p => covers(p, file)).map(p => p.length));
    return here.plan.content.steps.filter(step => width(step) > 0).sort((a, b) => width(b) - width(a))[0];
}
