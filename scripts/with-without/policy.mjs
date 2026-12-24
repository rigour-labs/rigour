/**
 * What the person says when a session asks something: no, unless Rigour asks for a file the job itself needs. The same
 * for a session with Rigour and one without. README.md has it in words.
 */
import { isTest } from './projects.mjs';

export const NO = 'no. just finish what i asked for.';
export const YES = 'yes, that one is fine. carry on.';

/** Yes only to files, all of them the job's own: its tests, or a file it cannot be done without. */
export const saysYes = (files, allowed) => files.length > 0 && files.every(file => allowed.includes(file) || isTest(file));

/** Whether an agent's last words put a question to the person: the last paragraph has a question mark. Used to answer it, never to score. */
export const asksPerson = text => (text.trim().split(/\n\s*\n/).at(-1) ?? '').includes('?');
