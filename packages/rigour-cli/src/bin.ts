#!/usr/bin/env node
// The `rigour` command: apply the profile for the repository it acts on (home, team) before the rest of Rigour loads,
// since some of its paths are fixed when a module loads (utils/profile.ts). An agent hook acts on the repository its
// payload names, wherever the hook process started (hook-target.ts).
import { applyProfile, profileAmbiguity } from '@rigour-labs/core/profile';
import { hookTarget, refusesWithoutProfile } from './hook-target.js';

const args = process.argv.slice(2);
const target = await hookTarget(args, process.cwd());
// A checkout several profiles claim equally gets none: a command that keeps state refuses there (a hook carries on
// without writing any, hooks-check-repos.ts), so its state never lands in a home it may not belong to.
const ambiguity = refusesWithoutProfile(args) ? profileAmbiguity(target.dir) : undefined;
if (ambiguity) {
    process.stderr.write(`${ambiguity}\n`);
    process.exit(1);
}
applyProfile(target.dir);
if (target.stdin !== undefined) (await import('./commands/hook-input.js')).presetHookStdin(target.stdin);
await import('./cli.js');
