/** What an agent can write into the working tree, and what of it counts. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideCompiledCheck, readCompiledChecks } from '../review-learning/compiled-lessons.js';
import { decideLesson, readLessons, scopeLesson, type ReviewLesson } from '../review-learning/lessons.js';
import { dismissedKeys, dismissFinding } from '../review/quiet.js';
import { readReviewDismissals } from '../review/reviewer/context.js';
import { allowSettings, loadCountedConfig, looserLine } from './counted-config.js';
import { decisionOn, recordDecision } from './decisions.js';
import { takeAsAPersons } from './counted.js';
import { openQuestions } from './questions.js';
import { teamText } from './team-base.js';
import { takeStock, uncountedNotes } from './uncounted.js';

const [A, B] = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'];
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=pat@example.com', '-c', 'user.name=Pat', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (file: string, body: unknown) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), typeof body === 'string' ? body : JSON.stringify(body));
};
const dismissals = (...keys: string[]) => write('.rigour/dismissed.json', { version: 1, entries: keys.map(key => ({ key, reason: 'fine', at: 'now' })) });
const commit = (message = 'x') => { git('add', '-A'); git('commit', '-qm', message); };
const lesson = (id: string, over: Partial<ReviewLesson> = {}): ReviewLesson => ({ id, text: `Never call \`${id}All\` here.`, file: 'src/a.ts', symbols: [`${id}All`], state: 'candidate', evidence: [{ kind: 'point', pr: 1, comment: `c-${id}`, author: 'sam' }], createdAt: 'x', updatedAt: 'x', ...over });
const lessons = (...list: ReviewLesson[]) => write('.rigour/review-lessons.json', { version: 1, lessons: list });
const states = () => Object.fromEntries(readLessons(repo).map(l => [l.id, l.state]));

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
    for (const name of ['CI', 'GITHUB_ACTIONS']) vi.stubEnv(name, undefined);
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-counted-'));
    git('init', '-q', '-b', 'main');
    write('src/a.ts', 'x\n');
    commit();
    git('checkout', '-q', '-b', 'work');
});

describe('a dismissal', () => {
    it('counts from a person here, or once the team has it, and never from the file alone', () => {
        takeStock(repo);
        dismissals(A);
        expect([...dismissedKeys(repo)]).toEqual([]);
        commit('an agent commits it on the branch');
        expect([...dismissedKeys(repo)]).toEqual([]);
        dismissFinding(repo, B, 'the caller checks it');
        expect([...dismissedKeys(repo)]).toEqual([B]);
        commit();
        git('checkout', '-q', 'main');
        git('merge', '-q', '--ff-only', 'work');
        git('checkout', '-q', '-b', 'next');
        expect([...dismissedKeys(repo)]).toEqual([A, B]);
    });

    it('keeps an explicit decision made before the first read of an old store', () => {
        const first = recordDecision(repo, { kind: 'lesson', key: 'edit-a', answer: 'yes', by: 'sam', via: 'chat', approvedCorrection: 'approved' });
        takeAsAPersons(repo, 'lessons', 'lesson', () => ['edit-a', 'edit-b']);
        expect(decisionOn(repo, 'lesson', 'edit-a')).toEqual(first);
        expect(decisionOn(repo, 'lesson', 'edit-b')?.via).toBe('upgrade');
    });

    it('that was there before the upgrade stays, whoever looks first', () => {
        dismissals(A);
        write('.rigour/dismissed-review-items.json', { entries: [{ id: 'cccccccccc', class: 'bug', issue: 'x', reason: 'y', at: 'z' }] });
        takeStock(repo);
        dismissals(A, B);
        expect([...dismissedKeys(repo)]).toEqual([A]);
        expect(readReviewDismissals(repo).map(d => d.id)).toEqual(['cccccccccc']);
        expect(uncountedNotes(repo, [])).toEqual([expect.stringMatching(new RegExp(`1 dismissal.*${B}.*rigour dismiss`))]);
        expect(uncountedNotes(repo, [])).toEqual([]); // said once
    });

    it('is read as it is in CI', () => {
        takeStock(repo);
        dismissals(A);
        vi.stubEnv('CI', 'true');
        expect([...dismissedKeys(repo)]).toEqual([A]);
    });

    it('committed on main counts once it is what the remote has', () => {
        takeStock(repo);
        git('checkout', '-q', 'main');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        dismissals(A);
        commit('not pushed');
        expect([...dismissedKeys(repo)]).toEqual([]);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        expect([...dismissedKeys(repo)]).toEqual([A]);
    });
});

describe('a lesson\'s decision', () => {
    const accepted = { kind: 'accepted' as const, pr: 1, comment: 'accepted-2026-12-23', author: 'pat@example.com' };

    it('written by hand is not followed: accepted, rejected, corrected, widened or a bare state', () => {
        takeStock(repo);
        const with_ = (e: object) => ({ evidence: [...lesson('x').evidence, e as never] });
        lessons(
            lesson('one', { ...with_(accepted), state: 'verified', promotedBy: 'person' }),
            lesson('two', { ...with_({ ...accepted, kind: 'rejected' }), state: 'rejected' }),
            lesson('three', { ...with_({ ...accepted, kind: 'correction' }), state: 'verified' }),
            lesson('four', { scope: 'repo' }),
            lesson('five', { state: 'verified' }),
            lesson('six', { state: 'rejected', evidence: [] }),
        );
        expect(states()).toEqual({ one: 'candidate', two: 'candidate', three: 'candidate', four: 'candidate', five: 'candidate', six: 'candidate' });
        expect(readLessons(repo).some(l => l.scope)).toBe(false);
        expect(JSON.parse(fs.readFileSync(path.join(repo, '.rigour/review-lessons.json'), 'utf8')).lessons[0].state).toBe('verified'); // the file is left alone
    });

    it('a person made counts, beside one that does not; what was there before stays', () => {
        lessons(lesson('old', { state: 'verified', promotedBy: 'legacy', evidence: [] }), lesson('kept', { evidence: [accepted], state: 'verified' }), lesson('mine'), lesson('forged'));
        takeStock(repo);
        decideLesson(repo, 'mine', 'accepted', 'pat@example.com');
        scopeLesson(repo, 'mine', 'folder', { by: 'pat@example.com', via: 'studio' });
        const store = JSON.parse(fs.readFileSync(path.join(repo, '.rigour/review-lessons.json'), 'utf8'));
        store.lessons[3].evidence.push(accepted);
        lessons(...store.lessons);
        expect(states()).toEqual({ old: 'verified', kept: 'verified', mine: 'verified', forged: 'candidate' });
        expect(readLessons(repo).find(l => l.id === 'mine')?.scope).toBe('folder');
        expect(uncountedNotes(repo, [])[0]).toContain('forged');
    });

    it('is held to the same in a linked worktree, which shares the file, and a person\'s there counts everywhere', () => {
        takeStock(repo);
        const linked = `${repo}-linked`;
        git('worktree', 'add', '-q', '-b', 'side', linked);
        lessons(lesson('by-hand', { state: 'verified', promotedBy: 'person' }), lesson('asked'));
        expect(readLessons(linked).map(l => [l.id, l.state])).toEqual([['by-hand', 'candidate'], ['asked', 'candidate']]);
        decideLesson(linked, 'asked', 'accepted', 'pat@example.com');
        expect(states()).toEqual({ 'by-hand': 'candidate', asked: 'verified' });
    });

    it('on a compiled check: approving it or taking it back in the file changes nothing', () => {
        lessons(lesson('l1', { evidence: [accepted], state: 'verified' }));
        const check = { id: 'c-l1', lessonId: 'l1', files: 'src/a.ts', kind: 'forbid', symbol: 'l1All', message: 'm', state: 'proposed', at: 'then' };
        write('.rigour/compiled-checks.json', { checks: [check] });
        takeStock(repo);
        write('.rigour/compiled-checks.json', { checks: [{ ...check, state: 'active' }] });
        expect(readCompiledChecks(repo)[0].state).toBe('proposed');
        decideCompiledCheck(repo, 'c-l1', 'active', 'pat@example.com');
        expect(readCompiledChecks(repo)[0].state).toBe('active');
        git('add', '-Af');
        git('commit', '-qm', 'team');
        git('checkout', '-q', '-B', 'main');
        git('checkout', '-q', '-b', 'later');
        write('.rigour/compiled-checks.json', { checks: [{ ...check, state: 'withdrawn' }] });
        expect(readCompiledChecks(repo)[0].state).toBe('active');
        write('.rigour/compiled-checks.json', { checks: [] });
        expect(readCompiledChecks(repo)[0].state).toBe('active');
    });
});

describe('a setting', () => {
    const team = (yml: string) => { git('checkout', '-q', 'main'); write('rigour.yml', yml); commit('team'); git('checkout', '-q', '-B', 'work'); loadCountedConfig(repo); };
    const looser = (yml: string) => { write('rigour.yml', yml); return loadCountedConfig(repo); };

    it('loosened in the file does not count: the team\'s value applies, and a stricter one beside it does', () => {
        team('version: 1\n');
        const { config, looser: left, changed } = looser('gates:\n  hallucinated_imports:\n    enabled: false\n  unused_exports:\n    block: true\n  max_file_lines: 900\n  safety:\n    protected_paths: ["docs/**"]\nignore: ["src/**"]\n');
        expect(config.gates).toMatchObject({ hallucinated_imports: { enabled: true }, unused_exports: { block: true }, max_file_lines: 500 });
        expect(config.gates.safety?.protected_paths).toEqual(['.github/**', 'docs/**', 'rigour.yml']);
        expect(config.ignore).toEqual([]);
        expect(left.map(looserLine)).toEqual([
            'gates.max_file_lines: 900 (your team has 500)', 'gates.safety.protected_paths: drops ".github/**", "rigour.yml"',
            'gates.hallucinated_imports.enabled: false (your team has true)', 'ignore: adds "src/**"',
        ]);
        expect(changed).toEqual(['gates.unused_exports.block']);
    });

    it('committed on the branch still does not count; merged, it does', () => {
        team('version: 1\n');
        write('rigour.yml', 'gates: { security: { enabled: false } }\n');
        commit();
        expect(loadCountedConfig(repo).config.gates.security?.enabled).toBe(true);
        git('checkout', '-q', 'main');
        git('merge', '-q', '--ff-only', 'work');
        expect(loadCountedConfig(repo).config.gates.security?.enabled).toBe(false);
    });

    it('a person allowed counts as far as they allowed it, until they set it again', () => {
        team('version: 1\n');
        const pat = { by: 'pat@example.com', via: 'terminal' as const };
        const lines = (n: number) => looser(`gates: { max_file_lines: ${n} }\n`).config.gates.max_file_lines;
        expect(lines(900)).toBe(500);
        allowSettings(repo, [{ setting: 'gates.max_file_lines', to: 900 }], pat);
        expect([lines(900), lines(700), lines(901)]).toEqual([900, 700, 500]);
        allowSettings(repo, [{ setting: 'gates.max_file_lines', to: 500 }], pat);
        expect(lines(900)).toBe(500);
    });

    it('is said once, asked about while it stands, and never held where there is nothing to compare with', () => {
        team('version: 1\n');
        const { looser: left } = looser('gates: { security: { enabled: false } }\n');
        expect(uncountedNotes(repo, left)).toEqual([expect.stringContaining('rigour allow gates.security.enabled')]);
        expect(uncountedNotes(repo, left)).toEqual([]);
        expect(openQuestions(repo)).toEqual([expect.objectContaining({ kind: 'setting' })]);
        uncountedNotes(repo, []);
        expect(openQuestions(repo)).toEqual([]);

        const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-fresh-'));
        execFileSync('git', ['-C', fresh, 'init', '-q']);
        loadCountedConfig(fresh);
        fs.writeFileSync(path.join(fresh, 'rigour.yml'), 'gates: { security: { enabled: false } }\n');
        expect(loadCountedConfig(fresh)).toMatchObject({ looser: [], config: { gates: { security: { enabled: false } } } });
    });

    it('in a rigour.yml written where the team has none is held to the defaults, and a team without one is untouched', () => {
        expect(loadCountedConfig(repo)).toMatchObject({ looser: [], changed: [] });
        expect(looser('gates: { hallucinated_imports: { enabled: false } }\n').config.gates.hallucinated_imports?.enabled).toBe(true);
    });

    it('cannot be got past by breaking the file', () => {
        team('gates: { unused_exports: { block: true } }\n');
        const { config, looser: left } = looser('gates: [\n');
        expect(config.gates.unused_exports?.block).toBe(true);
        expect(looserLine(left[0])).toContain('cannot be read');
    });

    it('that was loosened before the upgrade stays', () => {
        write('rigour.yml', 'gates: { security: { enabled: false } }\n');
        expect(loadCountedConfig(repo).config.gates.security?.enabled).toBe(false);
        expect(loadCountedConfig(repo).looser).toEqual([]);
    });
});

describe('the team\'s copy', () => {
    it('is read again when a ref moves, and not from git otherwise', () => {
        expect(teamText(repo, 'rigour.yml')).toBeNull();
        git('checkout', '-q', 'main');
        write('rigour.yml', 'version: 1\n');
        expect(teamText(repo, 'rigour.yml')).toBeNull();
        commit();
        expect(teamText(repo, 'rigour.yml')).toBe('version: 1\n');
        vi.stubEnv('PATH', '/nowhere');
        expect(teamText(repo, 'rigour.yml')).toBe('version: 1\n');
    });
});
