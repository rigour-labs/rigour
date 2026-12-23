/** How JavaScript and TypeScript files are named: the language leaves it free, and no two teams agree. */
import path from 'path';
import type { JsFacts } from './js-facts.js';
import { habitFrom, placesOf, type Found, type Repository } from './tally.js';
import type { Habit, Sighting, Trait, Wording } from './types.js';

type Casing = 'kebab-case' | 'snake_case' | 'camelCase' | 'PascalCase';

/** File names a framework or a tool decides. */
const GIVEN_NAME = /^(?:index|main|page|layout|route|loading|error|not-found|global-error|template|default|middleware|proxy|instrumentation|setup|types?|constants?|utils?|_\w+|[\w-]+\.config|[\w-]+\.setup|\[.*|\$.*|\+.*|__.*)$/;
/** Folders whose file names are the site's addresses. */
const ADDRESSES = /(^|\/)(pages|routes)\//;
const LINTED = ['filename-case', 'useFilenamingConvention', 'match-regex', 'match-exported', 'filename-naming-convention', 'filename-blocklist'];

/** The casing a name shows, and those it leaves open: `button` is no PascalCase, and may be any of the other three. */
function casingOf(name: string): Pick<Sighting, 'ways' | 'unclear'> | undefined {
    if (/^[a-z][a-z0-9]*$/.test(name)) return { ways: [], unclear: ['kebab-case', 'snake_case', 'camelCase'] };
    const casing: Casing | undefined = /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(name) ? 'kebab-case'
        : /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(name) ? 'snake_case'
            : /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/.test(name) ? 'PascalCase'
                : /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(name) ? 'camelCase' : undefined;
    return casing && { ways: [casing] };
}

const FUNCTION_FILES = 'files that hold functions';

interface Kind { about: string; what: string; files: string; is: (facts: JsFacts, name: string) => boolean }

const isHook = (name: string): boolean => /^use(?:[A-Z]|-[a-z])/.test(name);
/** The kinds of file named apart from each other: a team often has `UserCard.tsx` beside `use-user.ts` and `format-date.ts`. */
const KINDS: Kind[] = [
    { about: 'hook-file-name', what: 'hook files', files: '*.{ts,tsx,js,jsx}', is: (_, name) => isHook(name) },
    { about: 'component-file-name', what: 'component files', files: '*.{tsx,jsx}', is: (facts, name) => /x$/.test(facts.file) && !isHook(name) },
    { about: 'class-file-name', what: 'files that export a class', files: '*.{ts,js,mts,mjs}', is: (facts, name) => !/x$/.test(facts.file) && facts.exportsClass && !isHook(name) },
    { about: 'module-file-name', what: FUNCTION_FILES, files: '*.{ts,js,mts,mjs}', is: (facts, name) => !/x$/.test(facts.file) && !facts.exportsClass && !isHook(name) },
];

/** The file name habits; where class files and the rest are named alike in one place, one habit for both. */
export function fileNameHabits(facts: JsFacts[], repository: Repository): Habit[] {
    const [hooks, components, classes, functions] = fileNameTraits(facts).map(trait => ({ trait, places: placesOf(trait, repository) }));
    const alike = (a: Found, b: Found) => a.folder === b.folder && a.way === b.way;
    const both = functions.places.map(f => {
        const c = classes.places.find(place => alike(place, f));
        return c ? { ...f, follows: [...f.follows, ...c.follows], shown: [...f.shown, ...c.shown], words: words('files', f.way, f.follows[0].file) } : f;
    });
    const apart = classes.places.filter(c => !functions.places.some(f => alike(f, c)));
    return [[hooks.trait, hooks.places], [components.trait, components.places], [classes.trait, apart], [functions.trait, both]]
        .flatMap(([trait, places]) => (places as Found[]).map(found => habitFrom(trait as Trait, found)));
}

function words(what: string, way: string, example: string): Wording {
    return { text: `Name new ${what} in ${way}, like \`${path.posix.basename(example)}\`.`, does: `are named in ${way}`, counted: what };
}

function fileNameTraits(facts: JsFacts[]): Trait[] {
    const named = facts.map(f => ({ facts: f, name: path.posix.basename(f.file).split('.')[0], base: path.posix.basename(f.file).replace(/\.[^.]+$/, '') }))
        .filter(({ facts: f, base }) => !GIVEN_NAME.test(base) && !ADDRESSES.test(f.file));
    return KINDS.map(kind => ({
        about: kind.about,
        files: kind.files,
        sightings: named.filter(n => kind.is(n.facts, n.name)).flatMap(n => {
            const casing = casingOf(n.name);
            return casing ? [{ file: n.facts.file, ...casing }] : [];
        }),
        say: (way, examples) => words(kind.what, way, examples[0]),
        written: /\b(?:kebab|snake|camel|pascal)[- _]?case\b.*\bfiles?(?:names?)?\b|\bfiles?(?:names?)?\b.*\b(?:kebab|snake|camel|pascal)[- _]?case\b|\bname (?:your |new |the )?files\b|\bfile[ -]nam(?:es?|ing)\b|\bfilenames? (?:must|should|are|is|use|follow)\b/i,
        linted: LINTED,
    }));
}
