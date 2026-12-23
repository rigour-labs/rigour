import { describe, expect, it } from 'vitest';
import { branchSays, namesSomething, startsNewWork } from './new-task.js';

/**
 * Prompts as people type them after a first one, and whether each starts a new piece of work: the first list was used to
 * settle the rule in new-task.ts, the second was written at the same time and never looked at while doing so.
 * `[the work so far, the files it changed, the next prompt, whether it is new work]`.
 */
type Example = [goal: string, files: string[], prompt: string, isNew: boolean];

const PAGING = 'add cursor paging to the orders endpoint';
const PAGING_FILES = ['src/orders/list.ts', 'src/orders/list.test.ts'];
const LOGIN = 'Fix the login form so it shows an error when the password is wrong';
const LOGIN_FILES = ['web/src/auth/LoginForm.tsx'];
const RETRY = 'make the email jobs retry with backoff, PROJ-120';
const RETRY_FILES = ['src/jobs/email.ts', 'src/jobs/backoff.ts'];

const TUNED: Example[] = [
    [PAGING, PAGING_FILES, 'yes', false],
    [PAGING, PAGING_FILES, 'continue', false],
    [PAGING, PAGING_FILES, 'fix the tests', false],
    [PAGING, PAGING_FILES, 'why?', false],
    [PAGING, PAGING_FILES, 'ok go ahead and commit', false],
    [PAGING, PAGING_FILES, 'also handle an empty list', false],
    [PAGING, PAGING_FILES, 'the test for the last page still fails, can you check', false],
    [PAGING, PAGING_FILES, 'use the created_at column as the cursor instead of the id', false],
    [PAGING, PAGING_FILES, 'no, revert that', false],
    [PAGING, PAGING_FILES, 'what does the base64 encoding do there?', false],
    [PAGING, PAGING_FILES, 'run the linter and push', false],
    [PAGING, PAGING_FILES, 'Error: Cannot read properties of undefined (reading \'map\')\n    at renderInvoice (src/invoices/render.ts:12:4)\n    at main (src/server.ts:88:2)', false],
    [PAGING, PAGING_FILES, 'can you explain how the limit is validated', false],
    [PAGING, PAGING_FILES, 'looks good. now write a changelog entry for it', false],
    [PAGING, PAGING_FILES, 'rename the parameter to pageSize', false],
    [PAGING, PAGING_FILES, 'do the same for the invoices endpoint', true],
    [PAGING, PAGING_FILES, 'now add a CSV export button to the invoices page', true],
    [PAGING, PAGING_FILES, 'Next: the password reset email is sent twice, find out why and fix it', true],
    [PAGING, PAGING_FILES, 'add rate limiting to the public API', true],
    [PAGING, PAGING_FILES, 'update the webhook handler in src/webhooks/stripe.ts to verify signatures', true],
    [PAGING, PAGING_FILES, 'Great, that is done. Please migrate the user table to use uuid keys', true],
    [PAGING, PAGING_FILES, 'PROJ-311 dark mode toggle in the settings screen', true],
    [LOGIN, LOGIN_FILES, 'still no message when I type the wrong password', false],
    [LOGIN, LOGIN_FILES, 'make the text red', false],
    [LOGIN, LOGIN_FILES, 'and add a test for it', false],
    [LOGIN, LOGIN_FILES, 'the spacing in LoginForm.tsx looks off', false],
    [LOGIN, LOGIN_FILES, 'try again', false],
    [LOGIN, LOGIN_FILES, 'thanks!', false],
    [LOGIN, LOGIN_FILES, 'did you check the mobile layout too?', false],
    [LOGIN, LOGIN_FILES, 'please summarise what you changed', false],
    [LOGIN, LOGIN_FILES, 'commit this with a short message and open a pull request', false],
    [LOGIN, LOGIN_FILES, 'Refactor the invoice PDF generator to stream its output', true],
    [LOGIN, LOGIN_FILES, 'implement search over products with filters for price and brand', true],
    [LOGIN, LOGIN_FILES, 'There is a memory leak in the image resizer. Investigate and fix.', true],
    [LOGIN, LOGIN_FILES, 'set up a GitHub Actions workflow that publishes the docker image', true],
    [LOGIN, LOGIN_FILES, 'delete the deprecated `exportLegacyReport` function and everything that calls it', true],
    [RETRY, RETRY_FILES, '2 and 3 please', false],
    [RETRY, RETRY_FILES, 'cap the delay at five minutes', false],
    [RETRY, RETRY_FILES, 'make sure it never sends the same email twice', false],
    [RETRY, RETRY_FILES, 'what is left on PROJ-120?', false],
    [RETRY, RETRY_FILES, 'wait, stop. you broke the build', false],
    [RETRY, RETRY_FILES, 'start on PROJ-121', true],
    [RETRY, RETRY_FILES, 'write a script that imports customers from a spreadsheet', true],
    [RETRY, RETRY_FILES, 'bump react to 19 across the web app and fix what breaks', true],
    [RETRY, RETRY_FILES, '<task-notification>background agent finished: checkout tests reviewed</task-notification>', false],
];

const CACHE = 'cache the product catalogue in redis for ten minutes';
const CACHE_FILES = ['services/catalogue/cache.py', 'services/catalogue/views.py'];
const UPLOAD = 'let users upload an avatar image on their profile page';
const UPLOAD_FILES = ['app/profile/avatar-upload.tsx', 'app/api/avatar/route.ts'];
const CRASH = 'the nightly report crashes when a region has no sales, fix it (OPS-88)';
const CRASH_FILES = ['reports/nightly.go', 'reports/nightly_test.go'];

const HELD_OUT: Example[] = [
    [CACHE, CACHE_FILES, 'sounds good', false],
    [CACHE, CACHE_FILES, 'yes please do that', false],
    [CACHE, CACHE_FILES, 'go on', false],
    [CACHE, CACHE_FILES, 'five minutes is enough actually', false],
    [CACHE, CACHE_FILES, 'what happens when redis is down?', false],
    [CACHE, CACHE_FILES, 'clear the cache when a product changes', false],
    [CACHE, CACHE_FILES, 'CI is red, take a look', false],
    [CACHE, CACHE_FILES, 'don\'t touch views.py', false],
    [CACHE, CACHE_FILES, 'add logging so I can see hits and misses', false],
    [CACHE, CACHE_FILES, 'is this safe with several workers?', false],
    [CACHE, CACHE_FILES, 'put the timeout in the settings file', false],
    [CACHE, CACHE_FILES, 'ship it', false],
    [CACHE, CACHE_FILES, 'Build an admin screen where staff can refund an order', true],
    [CACHE, CACHE_FILES, 'create an endpoint that returns the current user\'s notifications', true],
    [CACHE, CACHE_FILES, 'OK next task: switch the test suite from unittest to pytest', true],
    [CACHE, CACHE_FILES, 'fix the timezone bug in services/billing/invoice.py', true],
    [CACHE, CACHE_FILES, 'Add type hints to the shipping module', true],
    [UPLOAD, UPLOAD_FILES, 'limit it to 2 MB', false],
    [UPLOAD, UPLOAD_FILES, 'the preview is blurry', false],
    [UPLOAD, UPLOAD_FILES, 'undo the last change', false],
    [UPLOAD, UPLOAD_FILES, 'can we crop it to a circle?', false],
    [UPLOAD, UPLOAD_FILES, 'only allow png and jpeg', false],
    [UPLOAD, UPLOAD_FILES, 'TypeError: file.arrayBuffer is not a function', false],
    [UPLOAD, UPLOAD_FILES, 'now the types: tsc says route.ts has two errors', false],
    [UPLOAD, UPLOAD_FILES, 'show me the diff', false],
    [UPLOAD, UPLOAD_FILES, 'why did you use a route handler and not a server action', false],
    [UPLOAD, UPLOAD_FILES, 'rebase on main and resolve the conflicts', false],
    [UPLOAD, UPLOAD_FILES, 'I want a weekly digest email for team owners. Can you add that?', true],
    [UPLOAD, UPLOAD_FILES, 'remove the old billing code under app/legacy-billing', true],
    [UPLOAD, UPLOAD_FILES, 'please translate the onboarding screens to Spanish', true],
    [UPLOAD, UPLOAD_FILES, 'Now let\'s move on to keyboard shortcuts for the editor', true],
    [CRASH, CRASH_FILES, 'the same crash happens for an empty month', false],
    [CRASH, CRASH_FILES, 'add a regression test', false],
    [CRASH, CRASH_FILES, 'good, now commit and mention OPS-88', false],
    [CRASH, CRASH_FILES, 'are you sure?', false],
    [CRASH, CRASH_FILES, 'format the zero as a dash', false],
    [CRASH, CRASH_FILES, 'OPS-91: the backup job never deletes old archives', true],
    [CRASH, CRASH_FILES, 'speed up the customer search, it takes eight seconds', true],
    [CRASH, CRASH_FILES, 'write a CLI command that prints the queue length', true],
    [CRASH, CRASH_FILES, 'Implement OAuth login with Google for the dashboard', true],
];

const wrong = (examples: Example[]) => examples.filter(([said, files, prompt, isNew]) => startsNewWork(prompt, { said, files }) !== isNew).map(([, , prompt, isNew]) => `${isNew ? 'missed' : 'needless'}: ${prompt}`);

describe('a new piece of work in a session', () => {
    it('is told from a follow-up in every example it was settled on', () => {
        expect(wrong(TUNED)).toEqual([]);
    });

    it('is told on 39 of 40 examples it was not settled on: one follow-up gets a briefing nobody needed', () => {
        expect(wrong(HELD_OUT)).toEqual(['needless: add logging so I can see hits and misses']);
    });

    it('knows a file beside the work in hand, whichever way its path is written', () => {
        const work = { said: PAGING, files: ['src\\orders\\list.ts'] };
        expect(startsNewWork('fix the bug in src/orders/total.ts', work)).toBe(false);
        expect(startsNewWork('fix the rounding bug in src/invoices/total.ts', work)).toBe(true);
    });

    it('reads a standard as no ticket, and a branch by its words or its ticket', () => {
        expect(startsNewWork('UTF-8 names break it', { said: PAGING, files: [] })).toBe(false);
        expect(branchSays('feat/orders-paging', { said: PAGING, files: [] })).toBe(true);
        expect(branchSays('proj-120-x', { said: RETRY, files: [] })).toBe(true);
        expect(branchSays('fix/invoice-rounding', { said: PAGING, files: [] })).toBe(false);
        expect(namesSomething('/fix-issue 12')).toBe(false);
        expect(namesSomething('/plan add paging to the orders list')).toBe(true);
        expect(startsNewWork('/plan add a CSV export to the invoices page', { said: PAGING, files: [] })).toBe(true);
        expect(startsNewWork('/commit', { said: PAGING, files: [] })).toBe(false);
    });
});
