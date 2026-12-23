/**
 * Report-only: a team's first week. Every gate (the edit check, the stop review, the push gate, git's pre-push hook
 * included) says what it would have blocked and lets the work through; `rigour setup --block` makes them block.
 * A real credential is the exception everywhere: the scan before a tool call keeps denying it, and the push gate keeps
 * refusing a push that adds one (hooks-push.ts).
 *
 * Read at run time, so the hook commands never change between the first week and after: from rigour.yml
 * (`hooks.report_only`, a team's choice, written by `rigour setup --team --report-only`) or from a marker in the
 * repository's git directory (a person's, written by `rigour setup --report-only`, never in the working tree). The
 * marker alone is not enough: someone is on record for it (settings-person.ts), so an agent cannot let itself through.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { Config } from '@rigour-labs/core';
import { allowReportOnly, reportOnlyCounts } from './settings-person.js';

const MARKER = 'rigour-report-only';

/** What a gate says instead of blocking: this gate did not block (a credential is still refused where the gate says so). */
export const REPORT_ONLY_PREFIX = 'Rigour (report only: not blocked; `rigour setup --block` makes it block):';

function markerPath(cwd: string): string | undefined {
    const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' });
    return common.status === 0 ? path.join(common.stdout.trim(), MARKER) : undefined;
}

/**
 * Whether this repository's gates only report. The team's rigour.yml decides when it says either way: an explicit
 * `hooks.report_only: false` is a floor a person's switch never lowers, as with the reviewer's caps. Unset, the
 * person's switch applies.
 */
export function reportOnly(cwd: string, config?: Config): boolean {
    const team = config?.hooks?.report_only;
    const marker = markerPath(cwd);
    const personal = reportOnlyCounts(cwd, !!marker && fs.existsSync(marker));
    if (team === false && personal) process.stderr.write(`${TEAM_REQUIRES_BLOCKING}\n`);
    return team ?? personal;
}

/** What a person's switch says where the team's rigour.yml requires blocking. */
export const TEAM_REQUIRES_BLOCKING = "Rigour: report-only is on for this clone, but the team's rigour.yml requires blocking here (hooks.report_only: false), so the gates block.";

/** Sets or clears the switch for this repository, on `by`'s word; false outside a git repository. The caller has made sure who is deciding. */
export function setReportOnlyHere(cwd: string, on: boolean, by = ''): boolean {
    const marker = markerPath(cwd);
    if (!marker) return false;
    if (on) allowReportOnly(cwd, by);
    if (on) fs.writeFileSync(marker, 'Rigour reports and never blocks here (rigour setup --report-only). `rigour setup --block` makes it block.\n');
    else fs.rmSync(marker, { force: true });
    return true;
}
