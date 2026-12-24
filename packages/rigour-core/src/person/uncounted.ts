/**
 * What an agent, or anyone but a person at this machine, wrote that does not count (counted.ts), said once and plainly,
 * with how a person makes it count. A loosened setting is put to the person as a question too, so they can answer it
 * wherever Rigour asks them.
 */
import { readCompiledChecks } from '../review-learning/compiled-lessons.js';
import { ownLessons } from '../review-learning/lessons.js';
import { uncountedDismissals } from '../review/quiet.js';
import { uncountedReviewDismissals } from '../review/reviewer/context.js';
import { looserLine, settingKey, type LooserSetting } from './counted-config.js';
import { lookedEverywhere, notSaidYet } from './counted.js';
import { askPerson, openQuestions, withdrawQuestion } from './questions.js';

/**
 * The first look at everything that is a person's to decide (counted.ts), so what an agent writes afterwards is told
 * from what was there. Every hook calls it; once looked, it costs one small file read.
 */
export function takeStock(cwd: string): void {
    if (lookedEverywhere(cwd, ['dismissals', 'reviewer-dismissals', 'lessons', 'compiled-checks'])) return;
    uncountedDismissals(cwd);
    uncountedReviewDismissals(cwd);
    ownLessons(cwd);
    readCompiledChecks(cwd);
}

const NAMED = 5;
const named = (keys: string[]) => `${keys.slice(0, NAMED).join(', ')}${keys.length > NAMED ? ` and ${keys.length - NAMED} more` : ''}`;

/** The settings loosened here that do not count, said once each; asked about while they stand. */
export function looserNotes(cwd: string, looser: LooserSetting[], changed: string[] = []): string[] {
    const lines = new Map(looser.map(s => [`rigour.yml here loosens ${looserLine(s)}. That does not count: only a person loosens a setting. The person can, in their own terminal: rigour allow ${s.setting}`, s]));
    const fresh = notSaidYet(cwd, [...lines.keys()]);
    for (const line of fresh) {
        const s = lines.get(line)!;
        askPerson(cwd, { kind: 'setting', key: settingKey(s.setting, s.to), ask: `Let this checkout loosen ${looserLine(s)}?`, evidence: ['Changed in rigour.yml in the working tree; your team\'s copy has it as it was.'] });
    }
    return fresh.length && changed.length ? [...fresh, `Also changed there, and in force: ${named(changed)}.`] : fresh;
}

/** Everything in this checkout that does not count, said once: for the stop and the push. */
export function uncountedNotes(cwd: string, looser: LooserSetting[], changed: string[] = []): string[] {
    const open = new Set(looser.map(s => settingKey(s.setting, s.to)));
    for (const q of openQuestions(cwd)) if (q.kind === 'setting' && !open.has(q.key)) withdrawQuestion(cwd, 'setting', q.key);
    const dismissed = [...uncountedDismissals(cwd), ...uncountedReviewDismissals(cwd)];
    const lessons = [...new Set(ownLessons(cwd).left.map(l => l.lesson.id))];
    return [
        ...looserNotes(cwd, looser, changed),
        ...notSaidYet(cwd, [
            ...(dismissed.length ? [`${dismissed.length} dismissal(s) written in .rigour/ have no person on record for them here, so those findings stand: ${named(dismissed)}. A person confirms one with: rigour dismiss <key> --reason "…"`] : []),
            ...(lessons.length ? [`${lessons.length} lesson(s) in .rigour/review-lessons.json carry a decision no person is on record for here, so it is not followed: ${named(lessons)}. A person decides with: rigour learn-reviews --promote <id> or --reject <id>`] : []),
        ]),
    ];
}
