// What the runner uses of Rigour's own core, from its build: the backtest that replays a commit, the reviewer, the
// judges' command lines and isolation, and the spending caps. One place, so a renamed export fails here and by name.
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';

const packageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/rigour-core');
if (!fs.existsSync(path.join(packageDir, 'dist', 'index.js'))) throw new Error('build Rigour first: pnpm install && pnpm build');
const load = file => import(pathToFileURL(path.join(packageDir, 'dist', file)).href);

export const { ConfigSchema, runBacktest } = await load('index.js');
export const { reviewChange } = await load('review/review.js');
export const { defaultExec, runReviewer } = await load('review/reviewer.js');
export const { reviewerInputs } = await load('review/reviewer/context.js');
export const { ADAPTERS, resolveAdapter } = await load('review/reviewer/adapters.js');
export const { backtestJudgeHomes, judgeIsolation, withJudgeHome } = await load('review/reviewer/judge-isolation.js');
export const { judgeUnset } = await load('review/reviewer/judge-env.js');
export const { codexModel, judgeRefusal, readOnlyConfig } = await load('review/reviewer/codex-model.js');
export const { pricedAnswer } = await load('review/reviewer/judge-cost.js');
export const { overBudget } = await load('review/reviewer/caps.js');
export const { resolveReviewer } = await load('review/reviewer/settings.js');
export const { VerdictStore } = await load('review/reviewer/store.js');
export const { resolveSwitch } = await load('switches.js');
export const { appliedProfile } = await load('utils/profile.js');

/** Core's own YAML parser: the runner adds no dependency. */
export const yaml = createRequire(path.join(packageDir, 'package.json'))('yaml');
