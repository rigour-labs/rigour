/**
 * The habits a repository's own code shows, for a person to be asked about once each: the project's own way to things
 * first, then how files are laid out, how the code is written and how it is tested. What a formatter, a linter or a
 * written rule already decides is left out (decided.ts), and so is what any agent does anyway.
 */
import { fileNameHabits } from './casing.js';
import { decidedIn } from './decided.js';
import { houseHabits } from './house.js';
import { jsFacts, type JsFacts } from './js-facts.js';
import { jsTraits } from './js-traits.js';
import { languageFacts, languageTraits, type LanguageFacts } from './language-traits.js';
import { folderOf, Modules } from './modules.js';
import { placeTraits } from './places.js';
import { isJs, partOfTheProduct, readSource, repoFiles } from './repo-files.js';
import { habitsOf, type Repository } from './tally.js';
import { testFacts, testTraits } from './test-traits.js';
import type { Habit } from './types.js';

const MANIFEST = /\/(?:package\.json|go\.mod|pyproject\.toml|setup\.py|composer\.json|[\w-]+\.gemspec|pom\.xml|build\.gradle(?:\.kts)?)$/;

/** The folders with a manifest of their own, without the ones a test or an example is made of. */
const packageFolders = (all: string[]): string[] => all.filter(file => MANIFEST.test(file)).map(folderOf).filter(folder => partOfTheProduct(`${folder}/`));

/**
 * Every habit found in the code, always in the same order; none for a folder that is not a git repository. One a person
 * `confirmed`, by its key, is found while most files still follow it.
 */
export function codeHabits(cwd: string, confirmed?: (key: string) => boolean): Habit[] {
    const { all, code, tests } = repoFiles(cwd);
    if (!code.length) return [];
    const repository: Repository = { packages: packageFolders(all), decided: decidedIn(cwd, all), ...(confirmed ? { confirmed } : {}) };
    // Each file's text is let go as soon as its facts are taken: only those are kept for the whole repository.
    const js: JsFacts[] = [];
    const others: LanguageFacts[] = [];
    const read: string[] = [];
    for (const file of code) {
        const source = readSource(cwd, file);
        if (!source) continue;
        read.push(file);
        others.push(languageFacts(source));
        if (isJs(file)) js.push(jsFacts(source));
    }
    const tested = tests.flatMap(file => {
        const source = readSource(cwd, file);
        return source ? [testFacts(source)] : [];
    });
    const traits = [...placeTraits(read), ...jsTraits(js), ...languageTraits(others), ...testTraits(tested)];
    return [
        ...houseHabits(cwd, js, new Modules(cwd, all), repository),
        ...fileNameHabits(js, repository),
        ...traits.flatMap(trait => habitsOf(trait, repository)),
    ];
}
