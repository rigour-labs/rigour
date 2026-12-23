/**
 * How a repository lays its files out: what the files of one folder are called (`BookingRepository.ts` in every
 * `repositories/`) and which files come in pairs (`create.handler.ts` with `create.schema.ts`). Told from the paths alone,
 * in any language.
 */
import path from 'path';
import { gather } from './gather.js';
import type { Sighting, Trait } from './types.js';

/** Folder names that say nothing of what is in them. */
const ANY_FOLDER = /^(?:src|lib|libs|app|apps|core|common|shared|internal|pkg|cmd|main|index|v\d+|\d.*|java|php|python|packages?|modules?|utils?|helpers?|components?|features?|server|client|web|api|types?|node|plugins?|views?)$/i;
/** Endings a framework asks for or that say nothing. */
const PLAIN_ENDING = /^(?:config|d|min|module|index|page|layout|route|\d+)$/i;
const JS = /\.[cm]?[jt]sx?$/;

interface Parts { file: string; folder: string; home: string; stem: string; ending: string }

/** `slots/create.handler.ts`: the stem before its role (`slots/create`) and the role (`.handler.ts`). */
function partsOf(file: string): Parts {
    const base = path.posix.basename(file);
    const folder = path.posix.dirname(file);
    const m = /^(.+?)(\.[a-z][\w-]*)?(\.[a-z]+)$/i.exec(base);
    return { file, folder, home: path.posix.basename(folder), stem: m?.[1] ?? base, ending: `${m?.[2] ?? ''}${m?.[3] ?? ''}` };
}

/** The last word of a file's name: `BookingRepository.ts` and `booking-repository.ts` both end in it, `booking.repository.ts` is told by its ending. */
function lastWord({ stem, ending }: Parts): string | undefined {
    const role = /^\.([a-z][\w-]*)\./i.exec(ending)?.[1];
    if (role) return `*.${role}`;
    const word = /(?:[a-z0-9]([A-Z][a-z]+)|([-_][a-z]+))$/.exec(stem);
    return word ? `*${word[1] ?? word[2]}` : undefined;
}

/** What the files of every folder of one name are called. */
function folderTraits(files: Parts[]): Trait[] {
    const byHome = new Map<string, Parts[]>();
    for (const f of files) if (!ANY_FOLDER.test(f.home) && f.home !== '.') gather(byHome, f.home, f);
    return [...byHome].sort(([a], [b]) => (a < b ? -1 : 1)).map(([home, inside]) => ({
        about: `files-in-${home}`,
        files: `${home}/*`,
        within: 'repository',
        sightings: inside.filter(f => !/^(?:index|types?|constants?|utils?|__init__)$/.test(f.stem)).map((f): Sighting => {
            const word = lastWord(f);
            return { file: f.file, ways: word && !PLAIN_ENDING.test(word.replace(/^\*[.\-_]?/, '')) ? [`${word}${path.posix.extname(f.file)}`] : [] };
        }),
        say: (way, examples) => ({
            text: `Name the files in \`${home}/\` folders \`${way}\`, like \`${path.posix.basename(examples[0])}\`.`,
            does: `are named \`${way}\``,
            counted: `files in \`${home}/\` folders`,
        }),
        written: new RegExp(`\\b${home.replace(/[^\w-]/g, '.')}\\b.*\\b(?:named?|naming|suffix\\w*)\\b|\\b(?:named?|naming|suffix\\w*)\\b.*\\b${home.replace(/[^\w-]/g, '.')}\\b`, 'i'),
        linted: ['filename-case', 'folder-match-with-fex', 'filename-naming-convention', 'useFilenamingConvention'],
    }));
}

/** Files that come in pairs: nearly each file of two roles has one of the other role beside it. */
function pairTraits(files: Parts[]): Trait[] {
    const byEnding = new Map<string, Parts[]>();
    for (const f of files) if (/\..+\./.test(f.ending) && !PLAIN_ENDING.test(f.ending.split('.')[1])) gather(byEnding, f.ending, f);
    const endings = [...byEnding.keys()].sort();
    const has = new Set(files.map(f => f.file));
    return endings.flatMap((one, i) => endings.slice(i + 1).map((other): Trait => {
        const role = (ending: string) => ending.split('.')[1];
        const beside = (from: string, to: string) => byEnding.get(from)!.map(f => ({ file: f.file, ways: has.has(`${f.folder}/${f.stem}${to}`) ? ['paired'] : [] }));
        return {
            about: `pair-${one}-${other}`,
            files: `*{${one},${other}}`,
            sightings: [...beside(one, other), ...beside(other, one)],
            say: () => ({
                text: `Write \`*${one}\` and \`*${other}\` files in pairs, of the same name and side by side.`,
                does: `have the matching \`${role(other)}\` or \`${role(one)}\` file of the same name beside them`,
                counted: `\`*${one}\` and \`*${other}\` files`,
            }),
            written: new RegExp(`${one.replace(/\./g, '\\.')}\\b|${other.replace(/\./g, '\\.')}\\b`),
        };
    }));
}

/** The paths of the product's code alone; only JavaScript names a file's role with a second extension. */
export function placeTraits(code: string[]): Trait[] {
    const files = code.map(partsOf);
    return [...folderTraits(files), ...pairTraits(files.filter(f => JS.test(f.file)))];
}
