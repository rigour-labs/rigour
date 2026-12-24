/**
 * Once a day, at the first prompt of a session or when Studio starts: looks for the team's habits, behind everyone's
 * back (core habits/look.ts). What it finds waits for the person in Studio, their terminal and the agents' chats.
 */
import { beginHabitsLook } from '@rigour-labs/core';
import { runBehind } from './behind.js';

export function lookForHabitsInBackground(root: string): void {
    try {
        if (beginHabitsLook(root)) runBehind('habits-worker', root);
    } catch {
        // a home that cannot be written: nothing is asked
    }
}
