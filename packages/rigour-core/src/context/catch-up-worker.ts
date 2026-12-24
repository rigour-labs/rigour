/** The process catchUpInBackground (catch-up.ts) starts: brings the index of the checkout named on its command line up to date, and ends. */
import { catchUpIndex } from './automatic-index.js';
import { endCatchUp } from './catch-up-claim.js';

const cwd = process.argv[2];
if (cwd) {
    try {
        await catchUpIndex(cwd);
    } finally {
        endCatchUp(cwd);
    }
}
