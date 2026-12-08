#!/usr/bin/env node
// The `rigour` command: apply the profile for the repository it acts on (home, team) before the rest of Rigour loads,
// since some of its paths are fixed when a module loads (utils/profile.ts). An agent hook acts on the repository its
// payload names, wherever the hook process started (hook-target.ts).
import { applyProfile } from '@rigour-labs/core/profile';
import { hookTarget } from './hook-target.js';

const target = await hookTarget(process.argv.slice(2), process.cwd());
applyProfile(target.dir);
if (target.stdin !== undefined) (await import('./commands/hook-input.js')).presetHookStdin(target.stdin);
await import('./cli.js');
