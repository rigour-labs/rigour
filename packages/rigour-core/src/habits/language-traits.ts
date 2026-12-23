/** The few choices Python, Go, Ruby, PHP and Java leave open that change what an agent should write, and the licence header of any language. */
import crypto from 'crypto';
import { extensionOf, withoutComments, type SourceFile } from './repo-files.js';
import type { Sighting, Trait, Wording } from './types.js';

/** What one file shows, by trait: a way, or none of them when it mixes. */
export interface LanguageFacts { file: string; shows: Array<[about: string, ways: string[]]> }

type Shows = LanguageFacts['shows'];
const either = (about: string, ways: Record<string, boolean>): Shows => {
    const shown = Object.keys(ways).filter(way => ways[way]);
    return shown.length ? [[about, shown.length === 1 ? shown : []]] : [];
};
const yes = (about: string, applies: boolean, does: boolean): Shows => (applies ? [[about, does ? ['yes'] : []]] : []);

const READ: Record<string, (code: string, text: string) => Shows> = {
    py: (code, text) => [
        ...yes('py-future-annotations', /^\s*(?:async )?def /m.test(code), /^from __future__ import (?:.*,\s*)?annotations/m.test(text)),
        ...either('py-optional', { 'X | None': /[\w\])]\s*\|\s*None\b/.test(code), 'Optional[X]': /\bOptional\[/.test(code) }),
        ...pythonRaises(code),
    ],
    go: code => either('go-error-wrap', {
        '%w': /fmt\.Errorf\([^\n]*%w/.test(code),
        'errors.Wrap': /\berrors\.(?:Wrapf?|WithMessagef?|WithStack)\(/.test(code),
        '%v': /fmt\.Errorf\([^\n]*%v[^\n]*,\s*err\)/.test(code),
    }),
    rb: (_, text) => yes('rb-frozen-strings', true, /^(?:#.*\n)*# frozen_string_literal: true/.test(text)),
    php: code => [
        ...yes('php-strict-types', true, /\bdeclare\(\s*strict_types\s*=\s*1\s*\)/.test(code)),
        ...yes('php-final-classes', /^(?:abstract |final |readonly )*class \w/m.test(code) && !/^(?:readonly )?abstract /m.test(code), /^(?:readonly )?final (?:readonly )?class /m.test(code)),
        ...either('php-constructor', { promoted: /function __construct\([^)]*\b(?:public|protected|private)\b/.test(code), assigned: /function __construct\([^)]*\$\w+[^)]*\)\s*\{[^}]*\$this->\w+\s*=\s*\$\w+\s*;/.test(code) }),
    ],
    java: code => either('java-injection', {
        constructor: /@(?:Service|Component|Controller|RestController|Repository|Configuration)\b/.test(code) && !/@Autowired\b/.test(code) && (/@RequiredArgsConstructor\b/.test(code) || /private final \w[\w<>, ]* \w+;/.test(code)),
        field: /@Autowired\s+(?:private |protected )?[A-Z]\w*(?:<[^>]*>)? \w+\s*;/.test(code),
    }),
};

const BUILT_IN = /^(?:Exception|BaseException|\w*(?:ValueError|TypeError|KeyError|IndexError|RuntimeError|NotImplementedError|AttributeError|OSError|IOError|AssertionError|LookupError|ImportError|StopIteration|SystemExit|KeyboardInterrupt|FileNotFoundError|PermissionError|TimeoutError|UnicodeDecodeError))$/;

function pythonRaises(code: string): Shows {
    const raised = [...new Set([...code.matchAll(/^\s*raise (?:\w+\.)*([A-Z]\w*)\s*\(/gm)].map(m => m[1]))];
    if (!raised.length) return [];
    const own = raised.filter(name => !BUILT_IN.test(name));
    return [['py-raises', own.length === raised.length ? own : []]];
}

/** The licence a file starts with, its years aside, as a short name for it. */
function licenceOf(text: string): string | undefined {
    const head = /^(?:<\?php\s*)?(?:#!.*\n)?\s*(\/\*[\s\S]*?\*\/|(?:(?:\/\/|#).*(?:\n|$))+)/.exec(text)?.[1];
    if (!head || !/copyright|licen[sc]e|spdx/i.test(head)) return undefined;
    return crypto.createHash('sha256').update(head.replace(/\d+/g, '0').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 8);
}

export function languageFacts({ file, text }: SourceFile): LanguageFacts {
    const extension = extensionOf(file);
    const licence = licenceOf(text);
    return { file, shows: [['licence-header', licence ? [licence] : []], ...(READ[extension]?.(withoutComments(text, extension), text) ?? [])] };
}

interface Kind { about: string; files: string; written: RegExp; linted?: string[]; say: (way: string, examples: string[]) => Wording | undefined }

const wordings = (table: Record<string, Wording>) => (way: string): Wording | undefined => table[way];

const KINDS: Kind[] = [
    {
        about: 'licence-header', files: '*', written: /\blicen[sc]e header|\bcopyright\b/i, linted: ['header', 'file_header', 'header_comment', 'goheader', 'Style/Copyright', 'CPY'],
        say: (_, examples) => ({ text: `Start each new file with the licence header the others have, as in \`${examples[0]}\`.`, does: 'start with the same licence header' }),
    },
    {
        about: 'py-future-annotations', files: '*.py', written: /__future__/, linted: ['FA', 'FA102', 'required-imports'],
        say: wordings({ yes: { text: 'Start each Python module with `from __future__ import annotations`.', does: 'start with `from __future__ import annotations`', counted: 'modules', which: 'that define a function' } }),
    },
    {
        about: 'py-optional', files: '*.py', written: /\bOptional\b|\| None/, linted: ['UP', 'UP007', 'UP045'],
        say: wordings({
            'X | None': { text: 'Write optional types as `str | None`, not `Optional[str]`.', does: 'write `X | None`, not `Optional[X]`', which: 'with optional types' },
            'Optional[X]': { text: 'Write optional types as `Optional[str]`, not `str | None`.', does: 'write `Optional[X]`, not `X | None`', which: 'with optional types' },
        }),
    },
    {
        about: 'py-raises', files: '*.py', written: /\b[A-Z]\w*(?:Error|Exception)\b|\braise\b/,
        say: way => ({ text: `Raise \`${way}\`, not a built-in exception.`, does: `raise \`${way}\`, not a built-in exception`, which: 'with a `raise`' }),
    },
    {
        about: 'go-error-wrap', files: '*.go', written: /%w|\berrors?\.Wrap|\bwrap\w* errors?\b|\berrors? .*\bwrap/i, linted: ['wrapcheck', 'errorlint'],
        say: wordings({ 'errors.Wrap': { text: 'Wrap errors with `errors.Wrap(err, "…")`, not `fmt.Errorf`.', does: 'use `errors.Wrap`, not `fmt.Errorf`', which: 'that wrap errors' } }),
    },
    {
        about: 'rb-frozen-strings', files: '*.rb', written: /frozen_string_literal/, linted: ['Style/FrozenStringLiteralComment'],
        say: wordings({ yes: { text: 'Start each Ruby file with `# frozen_string_literal: true`.', does: 'start with `# frozen_string_literal: true`' } }),
    },
    {
        about: 'php-strict-types', files: '*.php', written: /strict_types/, linted: ['declare_strict_types', 'SlevomatCodingStandard.TypeHints.DeclareStrictTypes'],
        say: wordings({ yes: { text: 'Start each PHP file with `declare(strict_types=1);`.', does: 'declare `strict_types=1`' } }),
    },
    {
        about: 'php-final-classes', files: '*.php', written: /\bfinal\b/, linted: ['final_class', 'final_internal_class'],
        say: wordings({ yes: { text: 'Declare new classes `final`.', does: 'declare their class `final`', which: 'with a class that is not abstract' } }),
    },
    {
        about: 'php-constructor', files: '*.php', written: /\bpromot\w+\b|\bconstructor\b/i, linted: ['ClassPropertyAssignToConstructorPromotionRector', 'RequireConstructorPropertyPromotion'],
        say: wordings({
            promoted: { text: 'Declare constructor dependencies as promoted properties (`public function __construct(private Mailer $mailer)`).', does: 'use promoted constructor properties', which: 'whose constructor sets properties' },
            assigned: { text: 'Declare properties above the constructor and assign them in it; do not use promoted constructor properties.', does: 'assign their properties in the constructor, without property promotion', which: 'whose constructor sets properties' },
        }),
    },
    {
        about: 'java-injection', files: '*.java', written: /\binject\w*\b|@Autowired/i,
        say: wordings({
            constructor: { text: 'Inject dependencies through the constructor into `private final` fields, never with `@Autowired` on a field.', does: 'take them through the constructor, not with `@Autowired` on fields', which: 'with injected dependencies' },
            field: { text: 'Inject dependencies with `@Autowired` on the field.', does: 'take them with `@Autowired` on fields', which: 'with injected dependencies' },
        }),
    },
];

export function languageTraits(facts: LanguageFacts[]): Trait[] {
    const licensed = [...new Set(facts.filter(f => f.shows.some(([about, ways]) => about === 'licence-header' && ways.length)).map(f => extensionOf(f.file)))].sort();
    return KINDS.map(kind => ({
        ...kind,
        files: kind.about === 'licence-header' && licensed.length ? `*.${licensed.length > 1 ? `{${licensed.join(',')}}` : licensed[0]}` : kind.files,
        sightings: facts.flatMap(({ file, shows }): Sighting[] => shows.filter(([about]) => about === kind.about).map(([, ways]) => ({ file, ways }))),
    }));
}
