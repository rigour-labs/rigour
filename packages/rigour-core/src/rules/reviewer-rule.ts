/** Whether an open finding of the AI reviewer is a broken must rule: a person accepts one, however it was found. */
import { spawnSync } from 'child_process';
import { defaultExec } from '../review/reviewer/exec.js';
import { VerdictStore } from '../review/reviewer/store.js';
import type { OpenItem } from '../review/reviewer/verdict.js';

export async function isOpenRule(cwd: string, id: string): Promise<boolean> {
    const store = await VerdictStore.open(cwd, defaultExec);
    const branch = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5000 }).stdout?.trim();
    const state = store && branch ? store.branchState(branch) : undefined;
    const open = state ? store!.readJson<OpenItem[]>(store!.openPath(state.verdict)) ?? [] : [];
    return open.some(item => item.id === id && item.kind === 'rule');
}
