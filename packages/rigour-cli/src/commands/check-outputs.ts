import path from 'path';
import { repoStateDir } from '@rigour-labs/core';

/**
 * Where a check writes its report and fix packet: the paths rigour.yml names, in the repository. Without a rigour.yml
 * (a personal setup, or none) they go to Rigour's own folder for this repository, so nothing lands in the working tree;
 * `rigour explain` reads the report from the same place.
 */
export function checkOutputs(cwd: string, reportPath: string, hasConfigFile: boolean): { report: string; fixPacket: string } {
    const dir = hasConfigFile ? cwd : repoStateDir(cwd);
    return { report: path.resolve(dir, reportPath), fixPacket: path.join(dir, 'rigour-fix-packet.json') };
}
