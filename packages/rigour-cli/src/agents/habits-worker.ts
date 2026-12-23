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
    // A habit is for the briefing, among the lessons: with either off there is nobody to tell, and nothing to ask.
    const { off, lessons } = await briefSettings(cwd);
    if (!off && lessons !== 'off') lookForHabits(cwd);
}
