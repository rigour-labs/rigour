/** Looks for the team's habits, in a process of its own that whoever started it never waits for (habits-look.ts). */
import os from 'os';
import { lookForHabits } from '@rigour-labs/core';
import { briefSettings } from './brief-settings.js';

const cwd = process.argv[2];
if (cwd) {
    try {
        os.setPriority(os.constants.priority.PRIORITY_LOW);
    } catch {
        // it runs as anything else does
    }
    // A habit is for the briefing: with briefings off there is nobody to tell, and nothing to ask.
    if (!(await briefSettings(cwd)).off) lookForHabits(cwd);
}
