/** The one place there is for a run of catch-up.ts, so that sessions started meanwhile do not pile up runs of their own. */
import fs from 'fs';
import path from 'path';
import { besideIndex } from '../pattern-index/index-changes.js';
import { getDefaultIndexPath } from '../pattern-index/index-store.js';

/** A run this old was killed: another may start. */
const GIVEN_UP_MS = 10 * 60 * 1000;

const claimPath = (cwd: string) => besideIndex(getDefaultIndexPath(cwd), 'catching-up');

/** Takes the one place there is for a run; false while another has it. */
export function beginCatchUp(cwd: string): boolean {
    const claim = claimPath(cwd);
    try {
        const since = fs.statSync(claim, { throwIfNoEntry: false })?.mtimeMs;
        if (since !== undefined && Date.now() - since > GIVEN_UP_MS) fs.rmSync(claim, { force: true });
        fs.mkdirSync(path.dirname(claim), { recursive: true });
        fs.writeFileSync(claim, String(process.pid), { flag: 'wx' });
        return true;
    } catch {
        return false;
    }
}

export const endCatchUp = (cwd: string): void => fs.rmSync(claimPath(cwd), { force: true });
