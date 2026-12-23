/**
 * A design system stands in for one package after another of the same family: `Dialog`, `Select` and `Switch` each over
 * its own `@radix-ui` package. That is one habit, and one question, not three.
 */
import path from 'path';
import { gather } from './gather.js';
import type { Found } from './tally.js';
import type { Sighting } from './types.js';

/** A house habit in one place, with what its words are made of. */
export interface HousePlace { outside: string; home: string; module: string; names: string[]; found: Found }

/** Fewer packages of one family than this are asked about one by one. */
const FAMILY = 3;

const scopeOf = (outside: string): string | undefined => /^@[^/]+(?=\/)/.exec(outside)?.[0];

/** The places with each family of three packages or more, stood in for by one folder of the project's own, made one. */
export function byFamily(places: HousePlace[]): HousePlace[] {
    const families = new Map<string, HousePlace[]>();
    for (const place of places) {
        const scope = scopeOf(place.outside);
        const key = scope ? JSON.stringify([scope, place.home.split('/').slice(0, 2)]) : JSON.stringify([place.outside, place.home, place.found.folder]);
        gather(families, key, place);
    }
    return [...families.values()].flatMap(family => (new Set(family.map(place => place.outside)).size < FAMILY ? family : [asOne(family)]));
}

function asOne(family: HousePlace[]): HousePlace {
    const outside = scopeOf(family[0].outside)!;
    const home = commonFolder(family.map(place => place.home));
    const module = commonFolder(family.map(place => place.module)) || home;
    const most = [...family].sort((a, b) => b.found.follows.length - a.found.follows.length);
    const names = most.slice(0, 3).flatMap(place => place.names.slice(0, 1));
    // A file follows the family when it goes direct for none of it.
    const byFile = new Map<string, Sighting>();
    for (const { found } of family) {
        for (const { file, ways } of found.shown) {
            const follows = ways.includes(found.way) && byFile.get(file)?.ways.length !== 0;
            byFile.set(file, { file, ways: follows ? [home] : [] });
        }
    }
    const shown = [...byFile.values()];
    const folders = new Set(family.map(place => place.found.folder));
    const what = `${names.map(name => `\`${name}\``).join(', ')} and the like from \`${module}\``;
    const instead = `the \`${outside}\` packages they are built on`;
    return {
        outside, home, module, names,
        found: {
            way: home, folder: folders.size > 1 ? '' : family[0].found.folder, shown, follows: shown.filter(s => s.ways.length),
            words: { text: `Import ${what}, the project's own, instead of ${instead}.`, does: `import ${what} instead of ${instead}`, which: 'that need one or the other' },
        },
    };
}

/** The longest folder all of these paths are in. */
function commonFolder(paths: string[]): string {
    let common = path.posix.dirname(paths[0]);
    while (common !== '.' && !paths.every(p => p.startsWith(`${common}/`))) common = path.posix.dirname(common);
    return common === '.' ? '' : common;
}
