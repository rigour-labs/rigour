/**
 * The typed checks in a process of their own (bounded.ts): the job comes on stdin as JSON, the result goes to stdout
 * as JSON. Started with its own heap cap, so a program too large for it ends this process, never the review.
 */
import { typedChecks } from './redundancy.js';
import type { TypedJob } from './bounded.js';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
    const job = JSON.parse(input) as TypedJob;
    const changedLines = Object.fromEntries(Object.entries(job.changedLines).map(([file, lines]) => [file, new Set(lines)]));
    process.stdout.write(JSON.stringify(typedChecks(job.cwd, changedLines, job.config, job.options)));
});
