/**
 * Under RIGOUR_OFFLINE=1, an address that comes from rigour.yml (the deprecated-dependencies `registry`, the API judge's
 * `url` and `key_env`) is the team's only when the base has the same value: in a local review rigour.yml is the
 * checkout's, so a branch could add an address (and, with `key_env`, choose which variable is sent to it). A run that
 * already reads its config at a trusted ref (--independent) passes no base and is allowed; so is a run with no base to
 * compare against (plain `rigour check`), which doctor and docs/GATEWAY.md say.
 *
 * In CI the API judge's address is held to the base online too (apiAddressRefusal): the job holds the key it would send.
 */
import yaml from 'yaml';
import { ConfigSchema, type Config } from '../types/index.js';
import { readStateFile } from './trusted-state.js';
import { isOffline, offlineRefusal } from '../utils/offline.js';
import { safeAddress } from '../utils/url-display.js';

type Env = Record<string, string | undefined>;

/**
 * Why a key held by this CI job is not sent to `address`: the change under review names it, and the base does not. A
 * change must not choose which of the job's variables goes where. Undefined when the base has the same value.
 */
function ciKeyRefusal(cwd: string, base: ConfigBase, address: CheckoutAddress): string | undefined {
    if (sameAtBase(cwd, base.ref, address)) return undefined;
    return `not contacting ${safeAddress(address.url)}: in CI ${address.setting} must be what rigour.yml has at the base${base.ref ? ` (${shortRef(base.ref)}). It is used once merged` : ', which could not be found. Fetch it'}`;
}

function sameAtBase(cwd: string, ref: string | undefined, address: CheckoutAddress): boolean {
    const atBase = ref ? configAt(cwd, ref) : undefined;
    return !!atBase && address.pick(atBase) === address.value;
}

const shortRef = (ref: string) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 9) : ref);

/** rigour.yml as committed at `ref`, parsed, or undefined (none there, or it does not parse). */
export function configAt(cwd: string, ref: string): Config | undefined {
    const text = readStateFile(cwd, 'rigour.yml', ref);
    if (text === null) return undefined;
    try {
        const parsed = ConfigSchema.safeParse(yaml.parse(text) ?? {});
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}

export interface CheckoutAddress {
    /** The setting(s) compared, as named in the refusal: `review.reviewer.api.url and key_env`. */
    setting: string;
    /** What rigour.yml gives, read from a parsed config: compared with the checkout's `value`. */
    pick: (config: Config) => string | undefined;
    value: string;
    /** The URL the refusal names. */
    url: string;
}

/**
 * The base a run compares rigour.yml with: undefined when the run asked for none (a plain local `rigour check`), else
 * the commit it found, `ref` unset when it asked and could not find one (a shallow clone, a missing ref, unrelated
 * history).
 */
export interface ConfigBase {
    ref?: string;
    /** When `ref` is unset: what is missing and how to fetch it, for the command that asked (ci-base.ts). */
    hint?: string;
}

/**
 * Why `address` (from this checkout's rigour.yml) is refused under offline, or undefined when it may be used: offline
 * off, no base asked for, or the base's rigour.yml gives the same value. A base asked for and not found refuses, as
 * run_code does (run-code-base.ts): there is nothing to show the address is the team's.
 */
export function checkoutAddressRefusal(cwd: string, base: ConfigBase | undefined, address: CheckoutAddress, env: Env = process.env): string | undefined {
    if (!isOffline(env) || !base) return undefined;
    if (!base.ref) {
        return offlineRefusal(safeAddress(address.url), `${address.setting} comes from this checkout's rigour.yml and ${base.hint ?? 'the base could not be found (a shallow clone, a missing ref or unrelated history); fetch the base so it can be found'}`);
    }
    if (sameAtBase(cwd, base.ref, address)) return undefined;
    return offlineRefusal(safeAddress(address.url),
        `${address.setting} in this checkout's rigour.yml is not the base's (${shortRef(base.ref)}); offline, an address from rigour.yml is used only when the base has the same one`);
}

/** Why the API judge is not run with this checkout's `url` and `key_env`, or undefined when they are the base's or need not be. */
export function apiAddressRefusal(cwd: string, base: string | undefined, api: { url: string; key_env: string }, ci: boolean): string | undefined {
    const address: CheckoutAddress = {
        setting: 'review.reviewer.api.url and key_env', url: api.url, value: `${api.url} ${api.key_env}`,
        pick: config => config.review?.reviewer?.api ? `${config.review.reviewer.api.url} ${config.review.reviewer.api.key_env}` : undefined,
    };
    return checkoutAddressRefusal(cwd, { ref: base }, address) ?? (ci ? ciKeyRefusal(cwd, { ref: base }, address) : undefined);
}
