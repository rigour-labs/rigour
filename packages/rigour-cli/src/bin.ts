#!/usr/bin/env node
// The `rigour` command: apply the profile for the repository it acts on (home, team) before the rest of Rigour loads,
// since some of its paths are fixed when a module loads (utils/profile.ts). An agent hook acts on the repository its
// payload names, wherever the hook process started (hook-target.ts).
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { applyProfile, profileAmbiguity } from '@rigour-labs/core/profile';
import { enabledHere } from './enabled-marker.js';
import { hookTarget, readsPayload, refusesWithoutProfile } from './hook-target.js';
import { keepCompiled, onlyNotes, runInBackground } from './quick-start.js';

// Git's pre-push hook through npx (hooks-git.ts) asks to be told that Rigour started: a failure after this is the
// gate's, not npx's. Said once: nothing this process starts inherits the request.
const started = process.env.RIGOUR_STARTED_FILE;
if (started) {
    delete process.env.RIGOUR_STARTED_FILE;
    try { writeFileSync(started, ''); } catch { /* the hook then also says npx failed: the gate's own output is above it */ }
}

const args = process.argv.slice(2);
// Rigour's own reviewer runs an agent too, which may load the person's hooks: it is briefed and held by no one.
if (process.env.RIGOUR_JUDGE && readsPayload(args)) process.exit(0);
// Rigour's launcher (commands/launcher.ts) may have read a machine hook's payload already, to answer --if-enabled.
const launched = (globalThis as { __RIGOUR_HOOK_STDIN__?: string }).__RIGOUR_HOOK_STDIN__;
delete (globalThis as { __RIGOUR_HOOK_STDIN__?: string }).__RIGOUR_HOOK_STDIN__;
const target = await hookTarget(args, process.cwd(), process.env, process.stdin, launched);
// A machine hook in a repository nobody switched on (`--if-enabled`): silent, and gone before the rest of Rigour loads.
if (args.includes('--if-enabled') && !enabledHere(target.dir)) process.exit(0);
// A checkout several profiles claim equally gets none: a command that keeps state refuses there (a hook carries on
// without writing any, hooks-check-repos.ts), so its state never lands in a home it may not belong to.
const ambiguity = refusesWithoutProfile(args) ? profileAmbiguity(target.dir) : undefined;
if (ambiguity) {
    process.stderr.write(`${ambiguity}\n`);
    process.exit(1);
}
applyProfile(target.dir);
if (onlyNotes(args, target.stdin) && await runInBackground(fileURLToPath(import.meta.url), args, target.stdin!)) process.exit(0);
keepCompiled(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
if (target.stdin !== undefined) (await import('./commands/hook-input.js')).presetHookStdin(target.stdin);
await import('./cli.js');
