/** The process embedInBackground (embed-job.ts) starts: makes the vectors of the checkout named on its command line, and ends. */
import { embedIndex } from './embed-job.js';

const cwd = process.argv[2];
if (cwd) await embedIndex(cwd);
