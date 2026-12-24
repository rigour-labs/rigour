/**
 * What the agent says it added or changed: each behaviour, the step it is for, the lines that do it, and the test that
 * proves it. Read from JSON and checked as it comes in, so a typo is told at once and not at the finish.
 */
import fs from 'fs';
import path from 'path';
import { insideRepository } from './inside-repository.js';
import type { PlanDiff } from './plan-diff.js';
import { newBehaviour, unlisted, type Signal } from './new-behaviour.js';
import { plannedConstruct } from './new-construct.js';
import { changePlan, type Behaviour, type PlanHere, type TestRef } from './plan-store.js';

const LINE = /^(.+?):(\d+)(?:-\d+)?$/;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function linesOf(top: string, file: string): string[] | undefined {
    if (!insideRepository(top, file)) return undefined;
    try {
        return fs.readFileSync(path.join(top, file), 'utf8').split(/\r?\n/);
    } catch {
        return undefined;
    }
}

/** `src/job.ts:41`, or `src/job.ts: if (busy) return`: the file and the text of the line, which outlives its number. */
function placeIn(top: string, given: string): { file: string; code: string } | string {
    const numbered = LINE.exec(given);
    const colon = given.indexOf(': ');
    const file = (numbered?.[1] ?? (colon > 0 ? given.slice(0, colon) : given)).replace(/\\/g, '/').replace(/^\.\//, '');
    const lines = linesOf(top, file);
    if (!lines) return `${file} is not there`;
    const wanted = colon > 0 && !numbered ? given.slice(colon + 2).trim() : '';
    const code = numbered ? lines[Number(numbered[2]) - 1]?.trim() : lines.find(line => wanted && line.includes(wanted))?.trim();
    return code ? { file, code } : `${given}: name a line, as src/job.ts:41 or src/job.ts: <the code on it>`;
}

/** `src/job.test.ts::skips when busy`, or an object with both. */
function testIn(top: string, given: unknown): TestRef | string | undefined {
    if (given === undefined || given === null || given === '') return undefined;
    const written = text(given).split('::');
    const ref = typeof given === 'string' ? { file: written[0], name: written.slice(1).join('::') } : { file: text(record(given).file), name: text(record(given).name) };
    if (!ref.file || !ref.name) return 'a test is "<file>::<its name>"';
    ref.file = ref.file.replace(/\\/g, '/').replace(/^\.\//, '');
    const lines = linesOf(top, ref.file);
    if (!lines) return `${ref.file} is not there`;
    return ref;
}

function read(here: PlanHere, given: unknown): Behaviour | string {
    const item = record(given);
    const behaviour = text(item.behaviour) || text(item.behavior);
    if (!behaviour) return 'each entry needs "behaviour": what the code does now, in one sentence';
    const step = item.step === 'extra' ? 'extra' as const : Number(item.step);
    if (step !== 'extra' && !here.plan.content.steps.some(s => s.id === step)) return `"${behaviour}": "step" is one of the plan's steps (1-${here.plan.content.steps.length}), or "extra"`;
    const where = (Array.isArray(item.where) ? item.where : [item.where]).map(text).filter(Boolean).map(at => placeIn(here.top, at));
    const test = testIn(here.top, item.test);
    const unchanged = testIn(here.top, item.unchanged);
    const wrong = [...where, test, unchanged].find((at): at is string => typeof at === 'string');
    if (wrong) return `"${behaviour}": ${wrong}`;
    if (!where.length) return `"${behaviour}": "where" is the line that does it, as src/job.ts:41`;
    return { behaviour, step, where: where as Behaviour['where'], rule: item.rule === true, ...(test ? { test: test as TestRef } : {}), ...(unchanged ? { unchanged: unchanged as TestRef } : {}) };
}

/** Adds the agent's list to the plan's, one entry per behaviour; what was wrong with an entry comes back in words. */
export function listBehaviours(here: PlanHere, given: unknown): { listed: Behaviour[]; wrong: string[] } {
    const entries = Array.isArray(given) ? given : [given];
    const read_ = entries.map(entry => read(here, entry));
    const good = read_.filter((b): b is Behaviour => typeof b !== 'string');
    const plan = changePlan(here.top, here.branch, stored => {
        for (const entry of good) {
            const known = stored.behaviours.findIndex(b => b.behaviour === entry.behaviour);
            const { yes, no } = stored.behaviours[known] ?? {};
            const next = { ...entry, ...(yes ? { yes } : {}), ...(no ? { no } : {}) };
            if (known >= 0) stored.behaviours[known] = next;
            else stored.behaviours.push(next);
        }
    });
    return { listed: plan?.behaviours ?? [], wrong: read_.filter((b): b is string => typeof b === 'string') };
}

/** Kinds that make something that worked before act differently. */
const RULES = new Set(['condition', 'early return', 'limit', 'filter']);

export interface Accounted { behaviours: Behaviour[]; missing: Signal[] }

/** The list against the code: entries whose lines are gone are dropped, and what no entry accounts for is named. */
export function account(here: PlanHere, diff: PlanDiff): Accounted {
    const signals = newBehaviour(here.top, diff).filter(signal => !plannedConstruct(here.plan.content, signal));
    const files = new Map<string, string>();
    const has = (at: { file: string; code: string }) => {
        if (!files.has(at.file)) files.set(at.file, linesOf(here.top, at.file)?.map(line => line.trim()).join('\n') ?? '');
        return files.get(at.file)!.includes(at.code);
    };
    // What a person said no to is gone once the change no longer adds it: the same line can stand elsewhere in the file.
    const added = (listed: Behaviour) => listed.where.some(at => diff.added.some(line => line.file === at.file && line.text.trim() === at.code)) || unlisted(signals, [listed]).length < signals.length;
    const behaviours = here.plan.behaviours.filter(listed => listed.where.some(has) && (!listed.no || added(listed))).map(listed => {
        const own = signals.filter(signal => unlisted([signal], [listed]).length === 0);
        return own.some(signal => signal.within && RULES.has(signal.kind)) ? { ...listed, rule: true } : listed;
    });
    return { behaviours, missing: unlisted(signals, behaviours) };
}
