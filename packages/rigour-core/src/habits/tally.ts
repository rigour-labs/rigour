/**
 * From what each file shows to the habits: the way at least nine in ten files do something, of at least twenty that show
 * it. Read for the whole repository first; where that is mixed, for its packages and top folders, each held to the same
 * bar, so a habit is told where it holds and nowhere else. A repository that is mixed all through gives none.
 */
import { isTestFile } from '../review/test-files.js';
import { gather } from './gather.js';
import type { CodeEvidence, Habit, Sighting, Trait, Wording } from './types.js';

/** What is known of the repository before a habit is asked about. */
export interface Repository {
    /** The folders with a manifest of their own, below the root. */
    packages: string[];
    /** Whether a linter, a formatter or a written rule already decides it for these files. */
    decided: (trait: Trait, way: string, files: string[]) => boolean;
    /** Whether a person said yes to the habit with this key: it is one until far fewer files follow it. */
    confirmed?: (key: string) => boolean;
}

const MIN_FILES = 20;
const MIN_SHARE = 0.9;
/** A habit a person confirmed is no longer one when fewer than this do it, or are left to show it: some files that differ are no other way of working. */
const STILL_SHARE = 0.75;
const STILL_FILES = 10;
/**
 * In a repository that is mixed, a folder is a habit of its own only when it would be this unlikely by chance, were its
 * files like the rest (eighteen of twenty proves nothing where four in five do the same everywhere)...
 */
const BY_CHANCE = 0.001;
/** ...and the rest does it less often than this: a way most of the repository nearly follows is no folder's own. */
const REST_SHARE = 0.85;
/** One thing is asked about in this many places at most, the largest first. */
const MAX_PLACES = 3;
/** A folder this deep, at most, is a place of its own; a package can be deeper. */
const MAX_DEPTH = 2;
const EXAMPLES = 3;
const EXCEPTIONS = 2;

/** A way that passes in a place, with what shows it. */
export interface Found { way: string; folder: string; follows: Sighting[]; shown: Sighting[]; words: Wording }

/** A habit nearly all of whose followers are in one package is that package's: no other is told of it. */
const ONE_PACKAGE_SHARE = 0.95;

/** The same habit has the same key next month. */
const keyOf = (about: string, way: string, folder: string): string => `code:${about}=${way}@${folder || '.'}`;

export function habitsOf(trait: Trait, repository: Repository): Habit[] {
    return placesOf(trait, repository).map(found => habitFrom(trait, found));
}

/** Where a trait is a habit nobody wrote down yet, the whole repository first. */
export function placesOf(trait: Trait, repository: Repository): Found[] {
    const { packages, decided } = repository;
    const confirmed = (way: string, folder: string) => !!repository.confirmed?.(keyOf(trait.about, way, folder));
    const everywhere = passing(trait, trait.sightings, '', confirmed);
    const found = everywhere ? [everywhere] : [];
    for (const [folder, sightings] of trait.within === 'repository' ? [] : places(trait, packages)) {
        const here = passing(trait, sightings, folder, confirmed);
        if (!here || here.way === everywhere?.way || found.some(f => f.folder && here.folder.startsWith(`${f.folder}/`))) continue;
        if (!everywhere && !confirmed(here.way, folder) && !standsOut(here, trait.sightings)) continue;
        found.push(here);
    }
    const placed = trait.within === 'repository' ? found : found.map(f => inItsPackage(trait, f, packages));
    const whole = placed.filter(f => !f.folder);
    const parts = placed.filter(f => f.folder).sort((a, b) => b.follows.length - a.follows.length || compare(a.folder, b.folder))
        .filter((f, i) => i < MAX_PLACES || confirmed(f.way, f.folder));
    return [...whole, ...parts].filter(f => !decided(trait, f.way, f.follows.map(s => s.file)));
}

/** The habit as the smallest package's that holds nearly all who follow it, where that package passes on its own. */
function inItsPackage(trait: Trait, found: Found, packages: string[]): Found {
    const smallest = packages.filter(folder => folder && (!found.folder || inside(found.folder, folder)))
        .sort((a, b) => b.length - a.length || compare(a, b))
        .find(folder => found.follows.filter(s => inside(folder, s.file)).length >= found.follows.length * ONE_PACKAGE_SHARE);
    const here = smallest === undefined ? undefined : passing(trait, trait.sightings.filter(s => inside(smallest, s.file)), smallest);
    return here?.way === found.way ? here : found;
}

const inside = (folder: string, file: string): boolean => file.startsWith(`${folder}/`);
export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const shows = (way: string, sightings: Sighting[]): Sighting[] => sightings.filter(s => !s.unclear?.includes(way));

/** Whether a folder's share is more than the rest of the repository's would give it by chance (the binomial tail). */
function standsOut(here: Found, everywhere: Sighting[]): boolean {
    const rest = shows(here.way, everywhere.filter(s => !inside(here.folder, s.file)));
    const share = rest.length ? rest.filter(s => s.ways.includes(here.way)).length / rest.length : 0;
    if (share === 0 || share >= REST_SHARE) return share === 0;
    const n = here.shown.length;
    let chance = 0;
    let choose = 1;
    for (let missed = 0; missed <= n - here.follows.length; missed++) {
        chance += choose * share ** (n - missed) * (1 - share) ** missed;
        choose = (choose * (n - missed)) / (missed + 1);
    }
    return chance < BY_CHANCE;
}

/** The way that passes the bar here, the most followed first; undefined when none does or none is worth asking about. */
function passing(trait: Trait, sightings: Sighting[], folder: string, confirmed: (way: string, folder: string) => boolean = () => false): Found | undefined {
    if (sightings.length < STILL_FILES) return undefined;
    const passes = (way: string, shown: number, share: number) => (shown >= MIN_FILES && share >= MIN_SHARE) || (shown >= STILL_FILES && share >= STILL_SHARE && confirmed(way, folder));
    const ways = [...new Set(sightings.flatMap(s => s.ways))].map(way => {
        const shown = shows(way, sightings);
        return { way, shown, follows: shown.filter(s => s.ways.includes(way)) };
    }).filter(w => passes(w.way, w.shown.length, w.follows.length / w.shown.length));
    ways.sort((a, b) => Number(a.way === trait.broad) - Number(b.way === trait.broad) || b.follows.length - a.follows.length || compare(a.way, b.way));
    for (const { way, shown, follows } of ways) {
        const words = trait.say(way, spread(follows, EXAMPLES));
        if (words) return { way, folder, shown: shown.filter(s => !s.otherOwn || s.ways.includes(way)), follows, words };
    }
    return undefined;
}

/** The folders a habit may be told of on its own, shallowest first: each package, and every folder near the top. A folder of tests is none: that it holds the tests is what it is. */
function places({ sightings, within }: Trait, packages: string[]): Array<[string, Sighting[]]> {
    const known = new Set(packages);
    const byFolder = new Map<string, Sighting[]>();
    for (const sighting of sightings) {
        const parts = sighting.file.split('/').slice(0, -1);
        for (let depth = 1; depth <= parts.length; depth++) {
            const folder = parts.slice(0, depth).join('/');
            if (isTestFile(`${folder}/`) || ((depth > MAX_DEPTH || within === 'packages') && !known.has(folder))) continue;
            gather(byFolder, folder, sighting);
        }
    }
    const depthOf = (folder: string) => folder.split('/').length;
    return [...byFolder].filter(([, list]) => list.length >= STILL_FILES)
        .sort(([a], [b]) => depthOf(a) - depthOf(b) || compare(a, b));
}

/** A few files from across the list, always the same ones for the same list. */
function spread(sightings: Sighting[], count: number): string[] {
    const files = sightings.map(s => s.file).sort(compare);
    if (files.length <= count) return files;
    return Array.from({ length: count }, (_, i) => files[Math.floor((i * (files.length - 1)) / (count - 1))]);
}

export function habitFrom(trait: Pick<Trait, 'about' | 'files'>, { way, folder, follows, shown, words }: Found): Habit {
    const evidence: CodeEvidence = {
        follows: follows.length,
        of: shown.length,
        examples: spread(follows, EXAMPLES),
        exceptions: spread(shown.filter(s => !s.ways.includes(way)), EXCEPTIONS),
    };
    return {
        key: keyOf(trait.about, way, folder),
        about: trait.about,
        text: words.text,
        scope: `${folder ? `${folder}/` : ''}**/${trait.files}`,
        source: 'code',
        question: `${follows.length} of ${shown.length} ${words.counted ?? 'files'}${folder ? ` in \`${folder}\`` : ''}${words.which ? ` ${words.which}` : ''} ${words.does}. Is that how your team wants it?`,
        evidence,
    };
}
