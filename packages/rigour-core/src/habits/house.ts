/**
 * The project's own way to something: everyone imports `useLocale` from `@acme/i18n` and almost no one the package
 * under it. No linter knows such a habit, and an agent that does not either writes the import it has seen everywhere
 * else. Found from the imports: names most files take from one module of the repository, whose own code is built on an
 * outside package (or on `fetch`, `console`, `process.env`), while at most one file in ten goes to that directly.
 */
import { stems } from '../brief/words.js';
import { GLOBAL_NAMES, readDeclarations, type UsedFrom } from './declarations.js';
import { gather } from './gather.js';
import { byFamily, type HousePlace } from './house-family.js';
import { houses, type House, type Use } from './house-names.js';
import type { JsFacts } from './js-facts.js';
import type { Modules } from './modules.js';
import { readSource } from './repo-files.js';
import { compare, habitFrom, placesOf, type Repository } from './tally.js';
import type { Habit, Sighting, Trait } from './types.js';

/** A name this short to its outside package, with nothing else of the project's between, only passes it on. */
const THIN_LINES = 12;
const THIN_PACKAGES = 2;
/** What a project's own version of each of these is called. */
const STANDS_IN: Array<{ outside: RegExp; called: RegExp }> = [
    { outside: /^(?:console|pino|winston|bunyan|tslog|loglevel|consola|signale)$/, called: /log/i },
    { outside: /^(?:fetch|axios|ky|got|undici|node-fetch|superagent|ofetch)$/, called: /fetch|http|request|api|client/i },
    { outside: /^process\.env$/, called: /env|config|settings/i },
];
/** Packages every use of which makes one more thing of the project's own (a store, a schema, a query), never a stand-in for the package. */
const MAKES_ONE_MORE = /^(?:zustand|jotai|recoil|valtio|xstate|@xstate\/.*|mobx.*|redux|react-redux|@reduxjs\/.*|swr|@tanstack\/.*|react-query|zod|yup|joi|valibot|class-validator|class-transformer|react|react-dom|preact|vue|svelte|solid-js|@nestjs\/(?:common|core|swagger|config))(?:\/|$)/;
/** The parts a package is put together from (a driver, an adapter): no code would use one in place of the project's own. */
const A_PART = /(^|[/-])(?:adapters?|plugins?|extensions?|drivers?|presets?|ext)([/-]|$)/;
/** A name is the project's own version of another when it says at least this much of it, these words aside. */
const ALIKE = 0.5;
const SAYS_NOTHING = new Set(['get', 'set', 'create', 'init', 'setup', 'use', 'react', 'next', 'core', 'lib', 'server', 'client', 'node', 'utils', 'util', 'index', 'provider', 'context']);
/** What helps with a package is not in place of it. */
const HELPS = /(?:Helpers?|Utils?|Types?|Config|Constants?)$/;
const LOGGER = /^(?:logger|log|getLogger|createLogger)$/i;

const JS_FILES = '*.{ts,tsx,js,jsx}';

/** One of a house's names, and the outside thing it stands in for. */
interface StandIn { house: House; name: string; used: UsedFrom }

/** Each module of the repository that stands in for something, asked about once: beside the closest thing it stands in for. */
export function houseHabits(cwd: string, facts: JsFacts[], modules: Modules, repository: Repository): Habit[] {
    const byFile = new Map(facts.map(f => [f.file, f]));
    const byOutside = new Map<string, StandIn[]>();
    for (const house of houses(facts, modules)) {
        for (const standIn of standInsOf(cwd, house, byFile.get(house.file), modules)) {
            gather(byOutside, standIn.used.from, standIn);
        }
    }
    const told = new Map<string, string>();
    const places = [...byOutside].sort(([a], [b]) => rank(a) - rank(b) || compare(a, b))
        .flatMap(([outside, all]) => sharingNames(all).map(standIns => ({ outside, standIns }))).flatMap(({ outside, standIns }): HousePlace[] => {
        const trait = traitFor(outside, standIns, facts);
        const own = placesOf(trait, repository).filter(({ way: home }) => (told.get(home) ?? outside) === outside);
        for (const { way: home } of own) told.set(home, outside);
        return own.map(found => ({ outside, home: found.way, ...importOf(found.way, standIns.filter(s => s.house.file === found.way)), found }));
    });
    return byFamily(places).map(({ outside, found }) => habitFrom({ about: `own-${outside}`, files: JS_FILES }, found));
}

/** The stand-ins of one package apart by what of it they stand in for: a module over its client says nothing of one over its types. */
function sharingNames(standIns: StandIn[]): StandIn[][] {
    const groups: Array<{ homes: Set<string>; names: Set<string>; list: StandIn[] }> = [];
    for (const s of standIns) {
        const joined = groups.filter(g => g.homes.has(s.house.file) || g.names.has(s.used.name));
        const group = { homes: new Set([s.house.file]), names: new Set([s.used.name]), list: [s] };
        for (const g of joined) {
            groups.splice(groups.indexOf(g), 1);
            g.homes.forEach(home => group.homes.add(home));
            g.names.forEach(name => group.names.add(name));
            group.list.unshift(...g.list);
        }
        groups.push(group);
    }
    return groups.map(g => g.list);
}

/** What an agent would reach for first: `console` rather than the logger's package, a package rather than `fetch`. */
const rank = (outside: string): number => (outside === 'console' || outside === 'process.env' ? 0 : outside === 'fetch' ? 2 : 1);

function standInsOf(cwd: string, house: House, facts: JsFacts | undefined, modules: Modules): StandIn[] {
    const source = facts && readSource(cwd, house.file);
    if (!source) return [];
    const usedBy = readDeclarations(source, facts);
    const file = house.file.replace(/\/index\.\w+$/, '').replace(/^.*\//, '').replace(/\.\w+$/, '');
    return [...house.names.keys()].sort().flatMap(name => {
        const used = usedBy(name);
        const outside = used.filter(u => !MAKES_ONE_MORE.test(u.from) && !A_PART.test(u.from) && (GLOBAL_NAMES.has(u.from) || modules.packageOf(house.file, u.from)));
        const thin = outside.length === used.length && new Set(outside.map(u => u.from)).size <= THIN_PACKAGES && (used[0]?.lines ?? 0) <= THIN_LINES;
        const own = name === 'default' ? file : name;
        const standIns = outside.filter(u => standsIn(own, file, u, thin));
        if (LOGGER.test(own) && !standIns.some(u => u.from === 'console')) standIns.push({ from: 'console', name: '*', lines: 0 });
        return standIns.map(u => ({ house, name, used: u }));
    });
}

/** Whether a house name is the project's version of the outside one: known as such, a hook around a hook, so short that it only passes it on, or named alike. */
function standsIn(own: string, file: string, used: UsedFrom, thin: boolean): boolean {
    const known = STANDS_IN.find(s => s.outside.test(used.from));
    if (known?.called.test(own) || known?.called.test(file)) return true;
    if (GLOBAL_NAMES.has(used.from) || HELPS.test(own)) return false;
    return thin || (/^use[A-Z]/.test(own) && /^use[A-Z]/.test(used.name)) || Math.max(...likeness(`${own} ${file}`, used)) >= ALIKE;
}

/** How much of an outside name, and of its package's name, a house name says too: all of `react-select` in `Select`, a third of `sequelize-strict-attributes` in `sequelize`. */
function likeness(own: string, used: UsedFrom): [name: number, module: number] {
    const mine = stems(own);
    const part = (text: string) => {
        const words = [...stems(text)].filter(word => !SAYS_NOTHING.has(word));
        return words.length ? words.filter(word => mine.has(word)).length / words.length : 0;
    };
    return [/^(?:default|\*)$/.test(used.name) ? 0 : part(used.name), part(used.from.replace(/^@[^/]+\//, ''))];
}

function traitFor(outside: string, standIns: StandIn[], facts: JsFacts[]): Trait {
    const homes = new Map<string, StandIn[]>();
    for (const s of standIns) gather(homes, s.house.file, s);
    const { names, whole } = stoodInFor(outside, standIns);
    // A house name around the whole package (`import * as Primitive`) stands in for each of its names.
    const goesDirect = (f: JsFacts) => f.globals.includes(outside) || f.imports.some(i => i.from === outside && i.values.some(v => names.has('*') || names.has(v.name) || v.name === '*'));
    const sightings = facts.filter(f => !homes.has(f.file)).flatMap((f): Sighting[] => {
        const ways = [...homes].filter(([, list]) => list.some(s => s.house.names.get(s.name)?.has(f.file))).map(([home]) => home);
        const direct = goesDirect(f);
        return ways.length || direct ? [{ file: f.file, ways: direct ? [] : ways, ...(direct ? {} : { otherOwn: true }) }] : [];
    });
    const instead = insteadOf(outside, whole ? new Set() : names);
    const said = new Map([...homes].map(([home, list]) => [home, importOf(home, list)]));
    const modules = [...said.values()].map(s => `${escaped(s.module)}(?![\\w-])`);
    const ticked = [outside, ...[...said.values()].flatMap(s => s.names)].map(name => `\`${escaped(name)}(?:\\(\\))?\``);
    return {
        about: `own-${outside}`,
        files: JS_FILES,
        sightings,
        say: home => {
            const { names: own, module } = said.get(home)!;
            const what = own.length > 1 ? `from \`${module}\` (${own.map(n => `\`${n}\``).join(', ')}…)` : `\`${own[0]}\` from \`${module}\``;
            return { text: `Import ${what}, the project's own, instead of ${instead}.`, does: `import ${what} instead of ${instead}`, which: 'that need one or the other' };
        },
        // By its path anywhere, by a bare name only in backticks: `Select` and `Switch` are words too.
        written: new RegExp([...modules, ...ticked].join('|')),
        linted: outside === 'console' ? ['no-console', 'noConsole'] : outside === 'process.env' ? ['no-process-env', 'noProcessEnv'] : [`restricted:${outside}`],
    };
}

/**
 * What of the package these names stand in for: the names they are called after (`showToast` for `toast`), or the whole
 * package, when it is known for one thing or its own name is the closer one (`rateLimiter` for `rate-limiter-flexible`).
 */
function stoodInFor(outside: string, standIns: StandIn[]): { names: Set<string>; whole: boolean } {
    const scored = standIns.map(s => ({ name: s.used.name, like: likeness(`${s.name} ${s.house.file.replace(/^.*\//, '')}`, s.used), hook: /^use[A-Z]/.test(s.used.name) }));
    const best = Math.max(...scored.map(s => s.like[0]));
    const known = STANDS_IN.some(s => s.outside.test(outside));
    const only = (keep: (s: typeof scored[number]) => boolean) => new Set(scored.filter(keep).map(s => s.name));
    if (!known && best < ALIKE && scored.some(s => s.hook)) return { names: only(s => s.hook), whole: false };
    const whole = known || best < ALIKE || Math.max(...scored.map(s => s.like[1])) >= best;
    return { names: only(s => whole || s.like[0] === best), whole };
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function insteadOf(outside: string, names: Set<string>): string {
    if (GLOBAL_NAMES.has(outside)) return `\`${outside}\``;
    const named = [...names].filter(n => n !== '*' && n !== 'default').sort();
    if (named.length > 2 || !named.length || named[0] === outside) return `the \`${outside}\` package`;
    return `${named.map(n => `\`${n}\``).join(' or ')} from \`${outside}\``;
}

/** The module as most files write it (a package path or an alias before a relative one, else the file), and the name they take, or a few where no one name leads. */
function importOf(home: string, standIns: StandIn[]): { names: string[]; module: string } {
    const usesOf = (s: StandIn): Use[] => [...(s.house.names.get(s.name)?.values() ?? [])];
    const byUse = [...standIns].sort((a, b) => usesOf(b).length - usesOf(a).length || (a.name < b.name ? -1 : 1));
    const users = new Set(standIns.flatMap(s => [...(s.house.names.get(s.name)?.keys() ?? [])])).size;
    const leads = usesOf(byUse[0]).length * 2 >= users;
    return {
        names: byUse.slice(0, leads ? 1 : 3).map(s => commonest(usesOf(s).map(u => u.local))),
        module: commonest(standIns.flatMap(usesOf).map(u => u.from).filter(from => !from.startsWith('.'))) || home,
    };
}

function commonest(values: string[]): string {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? '';
}
