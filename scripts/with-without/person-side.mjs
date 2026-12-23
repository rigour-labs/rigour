/**
 * What the person does in Rigour, done through the functions Studio and `rigour answer` use: it runs as a program of its
 * own because Rigour reads where its state is kept from the environment. In: `{ core, action, cwd, ... }` on stdin.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const asked = JSON.parse(fs.readFileSync(0, 'utf8'));
const core = await import(pathToFileURL(asked.core).href);
const { cwd } = asked;
const PERSON = { by: 'pat@example.com', via: 'terminal' };

/** A question without the code that answers it. */
const shown = ({ id, kind, key, ask, data }) => ({ id, kind, key, ask, files: data?.files, behaviour: data?.behaviour, plan: data?.plan });

const ACTIONS = {
    approve() {
        const approved = core.approvePlan(cwd, asked.text, PERSON);
        if (!approved) throw new Error('Rigour did not take the plan.');
        return approved.tell;
    },
    open: () => core.openQuestions(cwd).map(shown),
    answer() {
        const { did } = core.answerQuestion(cwd, asked.id, { ...PERSON, answer: asked.answer });
        return did ?? '';
    },
    /**
     * The person's yes to a habit. THE ONE PLACE TO CHANGE when Rigour asks about habits by itself: until then nothing
     * puts the question, so it is put here, as Rigour's own list holds it, and answered as every other one is.
     */
    habit() {
        const habit = core.codeHabits(cwd).find(found => found.about === asked.about);
        if (!habit) throw new Error(`Rigour finds no habit about ${asked.about} in ${cwd}.`);
        const question = core.askPerson(cwd, { kind: 'habit', key: habit.key, ask: habit.question, evidence: habit.evidence.examples, proposal: habit.text, data: { ...habit } });
        core.answerQuestion(cwd, question.id, { ...PERSON, answer: 'yes' });
        return habit.text;
    },
    records() {
        const kinds = ['dismissal', 'lesson', 'setting', 'habit', 'wording', 'plan', 'plan-extra'];
        const plan = core.planRecord(cwd);
        return {
            open: core.openQuestions(cwd).map(shown),
            lessons: core.readLessons(cwd).map(({ text, file, state }) => ({ text, file, state })),
            decided: Object.fromEntries(kinds.map(kind => [kind, [...core.decidedKeys(cwd, kind)]])),
            ...(plan ? { plan: { goal: plan.goal, extras: plan.extras, refused: plan.refused, behaviours: plan.behaviours, open: plan.finish?.open ?? [] } } : {}),
        };
    },
};

process.stdout.write(JSON.stringify(await ACTIONS[asked.action]() ?? null));
