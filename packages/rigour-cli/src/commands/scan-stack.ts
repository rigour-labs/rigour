/**
 * The stack `rigour scan` detects in a repository: its languages, and whether it has Docker, Terraform or SQL files.
 */
import { globby } from 'globby';

export interface StackSignals {
    languages: string[];
    hasDocker: boolean;
    hasTerraform: boolean;
    hasSql: boolean;
}

const LANGUAGE_PATTERNS: Record<string, string[]> = {
    'TypeScript': ['**/*.ts', '**/*.tsx'],
    'JavaScript': ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
    'Python': ['**/*.py'],
    'Go': ['**/*.go'],
    'Java': ['**/*.java'],
    'Kotlin': ['**/*.kt'],
    'C#': ['**/*.cs'],
    'Ruby': ['**/*.rb', '**/*.rake'],
    'Rust': ['**/*.rs'],
};

const COMMON_IGNORE = [
    '**/node_modules/**',
    '**/.git/**',
    '**/dist/**',
    '**/build/**',
    '**/.next/**',
    '**/coverage/**',
    '**/vendor/**',
    '**/.venv/**',
    '**/venv/**',
    '**/target/**',
    '**/.terraform/**',
    '**/*.min.js',
];

export async function detectStackSignals(cwd: string): Promise<StackSignals> {
    // A linked folder (a workspace link, a loop back up the tree) is never walked: its files would be listed again.
    const walk = { cwd, gitignore: true, followSymbolicLinks: false, ignore: COMMON_IGNORE };
    const languageChecks = await Promise.all(
        Object.entries(LANGUAGE_PATTERNS).map(async ([language, patterns]) => {
            const matches = await globby(patterns, walk);
            return { language, found: matches.length > 0 };
        })
    );

    const languages = languageChecks.filter(item => item.found).map(item => item.language);

    const [dockerMatches, terraformMatches, sqlMatches] = await Promise.all([
        globby(['**/Dockerfile', '**/docker-compose*.yml', '**/*.dockerfile'], walk),
        globby(['**/*.tf', '**/*.tfvars', '**/*.hcl'], walk),
        globby(['**/*.sql'], walk),
    ]);

    return {
        languages,
        hasDocker: dockerMatches.length > 0,
        hasTerraform: terraformMatches.length > 0,
        hasSql: sqlMatches.length > 0,
    };
}
