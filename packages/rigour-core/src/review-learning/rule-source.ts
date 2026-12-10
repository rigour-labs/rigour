/**
 * Where a repository's rules files are read from: the working tree, or a commit. An independent review (`--independent
 * --base`) reads them at its trusted base, as it reads rigour.yml there: a pull request cannot delete a requirement it
 * breaks, or add a "rule" of its own for the judge to follow.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export interface RuleSource {
    /** The file's text, or undefined when it is not there. */
    read(file: string): string | undefined;
    /** The tracked rules files named `names` in folders below the root (posix, repository-relative). */
    nested(names: string[]): string[];
    /** The rule files directly in `dir` (`.md`, `.mdc`). */
    list(dir: string): string[];
}

const GIT_TIMEOUT_MS = 5000;
const RULE_FILE = /\.(md|mdc)$/;

export function ruleSource(cwd: string, ref?: string): RuleSource {
    return ref ? atCommit(cwd, ref) : inWorkingTree(cwd);
}

function inWorkingTree(cwd: string): RuleSource {
    return {
        read: file => {
            try {
                return fs.readFileSync(path.join(cwd, file), 'utf8');
            } catch {
                return undefined;
            }
        },
        nested: names => {
            const listed = spawnSync('git', ['ls-files', '-z', '--', ...names.map(name => `*/${name}`)], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
            return listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
        },
        list: dir => {
            try {
                return fs.readdirSync(path.join(cwd, dir)).filter(f => RULE_FILE.test(f)).map(f => `${dir}/${f}`);
            } catch {
                return [];
            }
        },
    };
}

function atCommit(cwd: string, ref: string): RuleSource {
    let paths: string[] | undefined;
    const tracked = () => {
        if (!paths) {
            const listed = spawnSync('git', ['ls-tree', '-r', '--name-only', '-z', ref], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
            paths = listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
        }
        return paths;
    };
    return {
        read: file => {
            const shown = spawnSync('git', ['show', `${ref}:${file}`], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
            return shown.status === 0 ? shown.stdout : undefined;
        },
        nested: names => tracked().filter(file => file.includes('/') && names.includes(path.posix.basename(file))),
        list: dir => tracked().filter(file => path.posix.dirname(file) === dir && RULE_FILE.test(file)),
    };
}
