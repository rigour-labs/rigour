import { CI_MARKERS } from '../telemetry/telemetry.js';

/** Whether this run is CI: the --ci flag, or a variable a CI service sets (telemetry's list: Jenkins, Azure, TeamCity…). */
export function isCi(flag: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    const set = (value: string | undefined) => !!value && !/^(0|false|no)$/i.test(value.trim());
    return !!flag || CI_MARKERS.some(name => set(env[name]));
}
