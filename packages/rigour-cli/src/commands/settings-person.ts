/**
 * Loosening a setting is a person's decision: `rigour allow <setting>` at their own terminal says that a rigour.yml
 * changed in the working tree is their doing, before the team has it. Studio's own changes record the same.
 */
import chalk from 'chalk';
import { allowSettings, countedKeys, loadCountedConfig, looserLine, repositoryTop } from '@rigour-labs/core';
import { decider } from './git-identity.js';
import { notAPerson, typed } from './rules-person.js';

/** The person's report-only switch for this clone (report-only.ts), as their record names it. */
const REPORT_ONLY = { setting: 'this clone.report_only', to: true };

export async function allowCommand(from: string, named: string[]): Promise<void> {
    const cwd = repositoryTop(from) ?? from;
    const { looser } = loadCountedConfig(cwd);
    if (named.length === 0) {
        if (looser.length === 0) return console.log('Nothing waits: rigour.yml here loosens nothing your team has, or you are on record for it.');
        console.log(`rigour.yml here loosens these, and no person is on record for it, so your team's values apply:\n${looser.map(s => `  ${looserLine(s)}`).join('\n')}\nAllow one: rigour allow <setting>`);
        return;
    }
    const picked = looser.filter(s => named.includes(s.setting));
    const unknown = named.filter(name => !picked.some(s => s.setting === name));
    if (unknown.length) return fail(`Nothing to allow for ${unknown.join(', ')}: rigour.yml here does not loosen it, or you allowed it already. \`rigour allow\` lists what waits.`);
    const refused = notAPerson('Loosening a setting');
    if (refused) return fail(refused);
    if (!await typed(`\n${picked.map(s => `  ${looserLine(s)}`).join('\n')}\nLet this checkout go by what rigour.yml says here?`, 'allow')) return fail('Not allowed: your team\'s values still apply.');
    allowSettings(cwd, picked, { by: decider(cwd), via: 'terminal' });
    console.log(chalk.green('✔ Allowed here. Commit rigour.yml so your team sees it; it is everyone\'s once it is merged.'));
}

/** Runs what writes rigour.yml for Rigour itself (setup's template, a migration): what that loosened is Rigour's doing, not an agent's. */
export async function writtenByRigour<T>(cwd: string, write: () => T | Promise<T>): Promise<T> {
    const looser = () => {
        try {
            return loadCountedConfig(cwd).looser;
        } catch {
            return []; // a rigour.yml that does not parse is reported where it is used
        }
    };
    const before = new Set(looser().map(looserLine));
    const result = await write();
    allowSettings(cwd, looser().filter(s => !before.has(looserLine(s))), { by: 'rigour setup', via: 'terminal' });
    return result;
}

/** Whether the person's report-only switch counts: they, or setup's first run here, are on record for it. */
export const reportOnlyCounts = (cwd: string, on: boolean): boolean =>
    countedKeys(cwd, 'report-only', 'setting', on ? [`${REPORT_ONLY.setting}=true`] : [], () => []).size > 0;

export const allowReportOnly = (cwd: string, by: string): void => allowSettings(cwd, [REPORT_ONLY], { by, via: 'terminal' });

function fail(message: string): void {
    console.error(chalk.red(message));
    process.exitCode = 1;
}
