/** The names a repository's own modules share, by the module that declares them and the files that import them. */
import type { JsFacts } from './js-facts.js';
import type { Modules } from './modules.js';

/** A module fewer files import from than this cannot make a habit. */
const MIN_USERS = 18;
/** `export … from` chains are short; a loop ends here. */
const MAX_HOPS = 5;

/** How one file writes its import. */
export interface Use { from: string; local: string }

/** A module of the repository: for each name it shares, the files that import it. */
export interface House { file: string; names: Map<string, Map<string, Use>> }

/** The modules enough files import values from, each import followed through `index` files to where the name is declared. */
export function houses(facts: JsFacts[], modules: Modules): House[] {
    const byFile = new Map(facts.map(f => [f.file, f]));
    const found = new Map<string, House>();
    for (const f of facts) {
        for (const { from, values } of f.imports) {
            const target = values.length ? modules.resolve(f.file, from) : undefined;
            if (!target) continue;
            for (const value of values) {
                const home = declaredIn({ file: target, name: value.name }, byFile, modules, 0);
                const house = found.get(home.file) ?? { file: home.file, names: new Map() };
                const users = house.names.get(home.name) ?? new Map<string, Use>();
                found.set(home.file, house);
                house.names.set(home.name, users.set(f.file, { from, local: value.local }));
            }
        }
    }
    return [...found.values()].filter(h => new Set([...h.names.values()].flatMap(users => [...users.keys()])).size >= MIN_USERS);
}

interface Named { file: string; name: string }

/** Where a name is declared, through `export { x } from` and `export * from`. */
function declaredIn(at: Named, byFile: Map<string, JsFacts>, modules: Modules, hops: number): Named {
    const facts = hops < MAX_HOPS ? byFile.get(at.file) : undefined;
    for (const reExport of facts?.reExports ?? []) {
        const listed = reExport.names.find(([exported]) => exported === at.name);
        const target = listed || reExport.all ? modules.resolve(at.file, reExport.from) : undefined;
        if (!target) continue;
        const home = declaredIn({ file: target, name: listed ? listed[1] : at.name }, byFile, modules, hops + 1);
        if (listed || byFile.get(home.file)?.names.includes(home.name)) return home;
    }
    return at;
}
