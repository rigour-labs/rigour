/**
 * The person at Claude Code's own permission prompt, in both arms: Claude Code runs this when it would ask (its
 * PermissionRequest hook), since in `claude -p` nobody is there. A shell command runs in Claude Code's sandbox, which is
 * what keeps it in its folder, so it may go ahead; a file Rigour or Claude Code asks about gets the policy's answer.
 * Started with the path of a JSON file: `{ work, allowed, log }`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NO, saysYes } from './policy.mjs';

const { work, allowed, log } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const asked = JSON.parse(fs.readFileSync(0, 'utf8'));
const file = asked.tool_input?.file_path ?? asked.tool_input?.notebook_path;
const named = file ? [path.relative(work, path.resolve(work, file)).split(path.sep).join('/')] : [];
const yes = asked.tool_name === 'Bash' || saysYes(named, allowed);
fs.appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), asked: asked.tool_name, files: named, answer: yes ? 'yes' : 'no' })}\n`);
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: yes ? { behavior: 'allow' } : { behavior: 'deny', message: NO } } }));
