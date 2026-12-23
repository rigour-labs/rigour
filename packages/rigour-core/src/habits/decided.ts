/**
 * What a repository already decides without asking anyone: the lint rules, formatter settings and compiler options its
 * config files turn on, and the rules its people wrote. A habit any of them covers is never asked about. Config files
 * are read as text, never run; one that cannot be told apart from "on" counts as on, for a question too few costs less
 * than one about something a tool enforces.
 */
import path from 'path';
import micromatch from 'micromatch';
import { parseJsonc } from '../gates/hallucinated-imports/jsonc.js';
import { readAllRepoRules, ruleCovers, type RepoRule } from '../review-learning/repo-rules.js';
import { readSource, withoutComments } from './repo-files.js';
import type { Trait } from './types.js';

const CONFIG = /(^|\/)(?:\.?eslint[\w.-]*|\.?oxlintrc[\w.-]*|oxlint\.config\.[cm]?[jt]s|vite\.config\.[cm]?[jt]s|biome\.jsonc?|\.?prettier[\w.-]*|\.editorconfig|package\.json|(?:ts|js)config[\w.-]*\.json|\.?ruff\.toml|pyproject\.toml|setup\.cfg|\.flake8|\.rubocop[\w.-]*\.ya?ml|\.golangci\.(?:ya?ml|toml|json)|pint\.json|\.php-cs-fixer[\w.-]*|\.?phpcs\.xml[\w.]*|checkstyle[\w.-]*\.xml)$/;
const CONFIG_FOLDER = /(^|\/)[\w-]*(?:eslint|lint)[\w-]*\/[^/]+\.(?:[cm]?[jt]s|json)$/;
/** A folder of configs other packages extend: what it turns on, it turns on for them. */
const SHARED = /(^|\/)[\w@-]*(?:config|eslint|lint|tooling|preset)[\w-]*\//;
/** Of the files that follow a habit, this share under one config or rule makes it decided. */
const COVERED = 0.5;
/** Lint presets a config names in one word, and the rules of ours they turn on. */
const PRESETS: Array<{ named: RegExp; rules: string[] }> = [
    { named: /['"/]airbnb/, rules: ['function-component-definition', 'prefer-default-export', 'no-console', 'extensions'] },
    { named: /['"/](?:xo|unicorn\/recommended|flat\/recommended|plugin:unicorn)/, rules: ['filename-case'] },
];
const OFF = /^\s*[[{]?\s*(?:['"]?(?:level|Enabled|enabled)['"]?\s*[:=]\s*)?['"]?(?:off|0|false|none|ignore|never-enforce)\b/;

/** The text of a config, or of one part of it that is for some files alone. */
interface Config { file: string; text: string; covers: (file: string) => boolean }

/** Whether something already decides that these files do a thing this way. */
export function decidedIn(cwd: string, all: string[]): (trait: Trait, way: string, files: string[]) => boolean {
    const configs = all.filter(file => CONFIG.test(file) || CONFIG_FOLDER.test(file)).sort().flatMap(file => configsOf(cwd, file));
    const rules = readAllRepoRules(cwd);
    return (trait, way, files) => {
        const most = (covers: (file: string) => boolean) => files.filter(covers).length >= files.length * COVERED;
        return rules.some(rule => speaksOf(rule, trait, way) && most(file => ruleCovers(rule, file)))
            || configs.some(config => (trait.linted ?? []).some(rule => turnsOn(config, rule)) && most(config.covers));
    };
}

/** A config file as text, its `overrides` apart: a rule one of them turns on is for its files alone. */
function configsOf(cwd: string, file: string): Config[] {
    const text = readSource(cwd, file)?.text;
    if (text === undefined) return [];
    const folder = path.posix.dirname(file);
    const under = folder === '.' || SHARED.test(file) ? '' : `${folder}/`;
    const covers = (other: string) => other.startsWith(under);
    if (/\.(?:ya?ml|toml|cfg|flake8|editorconfig)$/.test(file)) return [{ file, covers, text: text.replace(/^\s*[#;].*$/gm, '') }];
    const json = /rc$|\.jsonc?$/.test(file) ? parseJsonc(text) : undefined;
    if (!json || typeof json !== 'object') return [{ file, covers, text: withoutComments(text, 'js') }];
    const { overrides, ...whole } = path.posix.basename(file) === 'package.json' ? json.eslintConfig ?? {} : json;
    const parts = (Array.isArray(overrides) ? overrides : []).map((part): Config => {
        const globs = [part?.files ?? part?.includes ?? part?.include ?? []].flat().filter((g): g is string => typeof g === 'string');
        return { file, text: JSON.stringify(part, null, 1), covers: other => covers(other) && globs.some(glob => micromatch.isMatch(glob.includes('/') ? other.slice(under.length) : path.posix.basename(other), glob, { dot: true })) };
    });
    return [{ file, covers, text: JSON.stringify(whole, null, 1) }, ...parts];
}

/** A rule's words, or the headings it stands under ("## File names"), speak of the trait, or spell the way out (`.service.ts`). */
function speaksOf(rule: RepoRule, trait: Trait, way: string): boolean {
    const spelled = /^\*?\.[\w-]+\./.test(way) ? way.replace(/^\*/, '') : undefined;
    return [rule.text, ...(rule.headings ?? [])].some(text => trait.written.test(text)) || (!!spelled && rule.text.includes(spelled));
}

/**
 * Whether a config turns a rule on: its name, under any plugin's prefix, with a value that is not "off", or alone in a
 * list of rules (`select = ["FA"]`, `- wrapcheck`). `restricted:axios` is a restricted-imports rule that names `axios`.
 */
function turnsOn({ file, text }: Config, rule: string): boolean {
    const [kind, name] = rule.split(/:(.*)/s);
    if (kind === 'restricted' && name) return /no-?restricted-?imports|depguard|banned-?api|forbidigo/i.test(text) && new RegExp(`['"\`]${escaped(name)}['"\`/]`).test(text);
    if (PRESETS.some(p => p.rules.includes(rule) && p.named.test(text) && /eslint|package\.json$/.test(file))) return true;
    if (rule === 'useImportType' && /biome\.jsonc?$/.test(file) && /['"]linter['"]|^\{\s*\}$/.test(text) && !/['"]recommended['"]\s*:\s*false/.test(text)) return true;
    const uses = [...text.matchAll(new RegExp(`(?<![\\w-])${escaped(rule)}(?![\\w-])['"]?\\s*(:|=)?([^\\n]*(?:\\n[^\\n]*)?)`, 'g'))];
    return uses.some(use => !use[1] || !OFF.test(use[2].replace(/^\s*\n\s*/, ' ')));
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
