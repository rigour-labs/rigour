/** How a team writes its JavaScript and TypeScript where the language and most linters leave the choice open. */
import path from 'path';
import type { JsFacts } from './js-facts.js';
import type { Sighting, Trait, Wording } from './types.js';

const JS_FILES = '*.{ts,tsx,js,jsx}';
/** Files whose default export a framework or a tool asks for. */
const DEFAULT_ASKED_FOR = /(^|\/)(?:pages|app|routes|api)\/|\.config\.[cm]?[jt]s$|(^|\/)(?:page|layout|loading|error|not-found|template|default)\.[jt]sx?$/;
const PLAIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AggregateError']);

/** One way when a file does only that, none when it mixes them, nothing when it shows neither. */
function only(file: string, ways: Record<string, boolean>): Sighting[] {
    const shown = Object.keys(ways).filter(way => ways[way]);
    return shown.length ? [{ file, ways: shown.length === 1 ? shown : [] }] : [];
}

const isComponentFile = (f: JsFacts): boolean => /\.[jt]sx$/.test(f.file) && f.components.functions + f.components.arrows > 0;
const saying = (words: Record<string, Wording>) => (way: string): Wording | undefined => words[way];

function componentTraits(facts: JsFacts[]): Trait[] {
    const components = facts.filter(isComponentFile);
    const counted = 'component files';
    return [{
        about: 'component-declaration',
        files: '*.{tsx,jsx}',
        sightings: components.flatMap(f => only(f.file, { function: f.components.functions > 0, arrow: f.components.arrows > 0 })),
        say: saying({
            function: { text: 'Declare React components as functions (`function UserCard() {}`), not as arrow functions in a const.', does: 'declare their components as functions, not as arrow functions in a const', counted },
            arrow: { text: 'Declare React components as arrow functions in a const (`const UserCard = () => {}`), not with `function`.', does: 'declare their components as arrow functions in a const, not with `function`', counted },
        }),
        written: /\b(?:arrow|function (?:declarations?|components?|keyword)|functional components?)\b/i,
        linted: ['function-component-definition', 'func-style', 'prefer-function-component'],
    }, {
        about: 'component-export',
        files: '*.{tsx,jsx}',
        sightings: components.filter(f => !DEFAULT_ASKED_FOR.test(f.file)).flatMap(f => only(f.file, { named: f.exportsNamed, default: f.exportsDefault })),
        say: saying({
            named: { text: 'Export React components by name (`export function UserCard`), never as the default export.', does: 'export their components by name, with no default export', counted },
            default: { text: 'Export a React component as its file\'s default export.', does: 'export their component as the default export', counted },
        }),
        written: /\b(?:default|named) exports?\b|\bexport default\b/i,
        linted: ['no-default-export', 'prefer-default-export', 'noDefaultExport', 'useComponentExportOnlyModules', 'no-named-export'],
    }, {
        about: 'props-type',
        files: '*.{tsx,jsx}',
        sightings: facts.filter(f => /\.tsx$/.test(f.file)).flatMap(f => only(f.file, { type: f.props.types > 0, interface: f.props.interfaces > 0 })),
        say: saying({
            type: { text: 'Declare a component\'s props with `type`, not `interface`.', does: 'declare props with `type`, not `interface`', counted, which: 'that name their props' },
            interface: { text: 'Declare a component\'s props with `interface`, not `type`.', does: 'declare props with `interface`, not `type`', counted, which: 'that name their props' },
        }),
        written: /\binterfaces?\b.*\btypes?\b|\btypes?\b.*\binterfaces?\b/i,
        linted: ['consistent-type-definitions', 'useConsistentTypeDefinitions'],
    }];
}

function importTraits(facts: JsFacts[]): Trait[] {
    return [{
        about: 'type-imports',
        files: '*.{ts,tsx}',
        sightings: facts.flatMap(f => only(f.file, { separate: f.imports.some(i => i.typeStatement), inline: f.imports.some(i => i.typeInline) })),
        say: saying({
            separate: { text: 'Import types in a statement of their own: `import type { User } from …`, not `import { type User }`.', does: 'import types with `import type { … }`, not `import { type … }`', which: 'that mark their type imports' },
            inline: { text: 'Mark types inside the import (`import { type User, load } from …`) instead of a separate `import type`.', does: 'mark types inside the import (`import { type … }`), not in a separate `import type`', which: 'that mark their type imports' },
        }),
        written: /\bimport type\b|\btype[- ]only imports?\b|\btype imports?\b/i,
        linted: ['consistent-type-imports', 'consistent-type-specifier-style', 'useImportType', 'importsNotUsedAsValues'],
    }, {
        about: 'import-extension',
        files: JS_FILES,
        sightings: facts.flatMap(f => {
            const relative = f.imports.filter(i => /^\.\.?\//.test(i.from)).map(i => path.posix.extname(i.from));
            return only(f.file, { '.ts': relative.some(e => /^\.tsx?$/.test(e)), '.js': relative.some(e => /^\.[cm]?jsx?$/.test(e)), none: relative.some(e => !/^\.(?:[cm]?[jt]sx?|json|s?css|svg|png|vue|svelte)$/.test(e)) });
        }),
        say: saying({ '.ts': { text: 'Write the `.ts` or `.tsx` extension in relative imports (`./user.ts`).', does: 'write the `.ts` extension in their relative imports', which: 'with relative imports' } }),
        written: /\bimport\b.*\bextensions?\b|\bextensions?\b.*\bimports?\b/i,
        linted: ['extensions', 'useImportExtensions', 'file-extension-in-import'],
    }];
}

/** Errors with a class of their own over a plain `Error`: one class, or any of several. */
function errorTrait(facts: JsFacts[]): Trait {
    const thrown = new Map<string, number>();
    const sightings = facts.filter(f => f.throws.length).map(f => {
        const own = f.throws.filter(name => !PLAIN_ERRORS.has(name));
        for (const name of own) thrown.set(name, (thrown.get(name) ?? 0) + 1);
        return { file: f.file, ways: own.length === f.throws.length ? ['own classes', ...own] : [] };
    });
    const common = [...thrown].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([name]) => `\`${name}\``);
    const which = 'with a `throw`';
    return {
        about: 'thrown-errors',
        files: JS_FILES,
        sightings,
        broad: 'own classes',
        say: way => way === 'own classes'
            ? { text: `Throw one of the error classes this code uses (such as ${common.join(', ')}), never a plain \`Error\`.`, does: `throw an error class such as ${common.join(', ')}, never a plain \`Error\``, which }
            : { text: `Throw \`${way}\`, not a plain \`Error\`.`, does: `throw \`${way}\`, not a plain \`Error\``, which },
        written: /\bnew Error\b|\berror class(?:es)?\b|\b[A-Z]\w*(?:Error|Exception)\b|\bErrorWithCode\b/,
        linted: ['only-throw-error-class', 'no-plain-error', 'noRestrictedGlobals:Error'],
    };
}

export function jsTraits(facts: JsFacts[]): Trait[] {
    return [errorTrait(facts), ...componentTraits(facts), ...importTraits(facts)];
}
