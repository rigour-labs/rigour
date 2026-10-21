/**
 * The three GitHub Actions workflows `rigour setup --github` writes (docs/CI.md): the review on each pull request,
 * learning when one merges, and a nightly outcomes sweep. Everything runs on the team's own runners (ADR 002).
 *
 * Each workflow: the CLI pinned to one exact version and installed globally (the pull request's lockfile never picks
 * the binary that judges it), the fewest permissions it needs, a concurrency group, and fork safety: a plain
 * `pull_request` trigger (never `pull_request_target`), so a fork's pull request gets no secrets and a read-only token.
 */

export type WorkflowKind = 'review' | 'learn' | 'outcomes';

export interface WorkflowOptions {
    /** The exact @rigour-labs/cli version every workflow installs. */
    version: string;
    /** Fail the review job on FAIL or ERROR, reviewing with --independent (a required check). */
    enforce?: boolean;
    /** Post findings as a check run with annotations instead of inline comments; the summary comment stays. */
    checkRun?: boolean;
    /** The project's dependency install, run before the review so typed checks can load (none: no step). */
    install?: string;
}

export interface GeneratedWorkflow { kind: WorkflowKind; path: string; content: string }

export const WORKFLOW_PATHS: Record<WorkflowKind, string> = {
    review: '.github/workflows/rigour-review.yml',
    learn: '.github/workflows/rigour-learn.yml',
    outcomes: '.github/workflows/rigour-outcomes.yml',
};

/** The first line of each generated file: how doctor and Studio recognise it even after a team edits the rest. */
export const WORKFLOW_MARKER = (kind: WorkflowKind) => `# rigour:workflow ${kind}`;

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CHECKOUT = 'actions/checkout@v4';
const SETUP_NODE = 'actions/setup-node@v4';
const CACHE_PATHS = ['.rigour/review-lessons.json', '.rigour/outcomes.json'];

export function githubWorkflows(options: WorkflowOptions): GeneratedWorkflow[] {
    if (!EXACT_VERSION.test(options.version)) throw new Error(`"${options.version}" is not an exact version (X.Y.Z): pin the release you tested, never latest`);
    return [
        { kind: 'review', path: WORKFLOW_PATHS.review, content: reviewWorkflow(options) },
        { kind: 'learn', path: WORKFLOW_PATHS.learn, content: learnWorkflow(options.version) },
        { kind: 'outcomes', path: WORKFLOW_PATHS.outcomes, content: outcomesWorkflow(options.version) },
    ];
}

function header(kind: WorkflowKind, version: string, about: string[]): string[] {
    return [WORKFLOW_MARKER(kind), `# Written by \`rigour setup --github\` for @rigour-labs/cli ${version} (docs/CI.md).`, ...about.map(line => `# ${line}`)];
}

/** Checkout and Node. `ref` checks out that ref instead of the event's. */
function setupSteps(ref?: string): string[] {
    return [
        `      - uses: ${CHECKOUT}`,
        '        with:',
        ...(ref ? [`          ref: ${ref}`] : []),
        '          fetch-depth: 0 # the review and the learning read history',
        '          persist-credentials: false',
        `      - uses: ${SETUP_NODE}`,
        '        with:',
        '          node-version: 22',
    ];
}

const INSTALL_RIGOUR = [
    '      - name: Install Rigour',
    '        run: npm install -g "@rigour-labs/cli@${RIGOUR_VERSION}"',
];

function reviewWorkflow(o: WorkflowOptions): string {
    return [
        ...header('review', o.version, [
            'Reviews each pull request and posts what it finds. A fork\'s pull request gets no secrets and a read-only token:',
            'the deterministic checks still run and the job summary still says why. Never switch to pull_request_target.',
            ...(o.enforce ? ['Enforcing: protect .github/workflows/ with CODEOWNERS (docs/CI.md, "Require it on the branch").'] : []),
        ]),
        'name: Rigour review',
        'on:',
        '  pull_request:',
        '',
        'permissions:',
        '  contents: read # check out the code',
        '  pull-requests: write # the summary comment (and inline comments)',
        ...(o.checkRun ? ['  checks: write # the check run with annotations'] : []),
        '',
        'concurrency:',
        '  group: rigour-review-${{ github.event.pull_request.number }}',
        '  cancel-in-progress: true # a new push stops the review of the old one',
        '',
        'jobs:',
        '  review:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 30',
        '    env:',
        `      RIGOUR_VERSION: '${o.version}' # PIN: change it on purpose`,
        '      RIGOUR_PROVIDER: claude # used only when the RIGOUR_API_KEY secret is set',
        "      RIGOUR_MODEL: '' # empty: the provider's default model; name one to control cost",
        '    steps:',
        ...setupSteps(),
        ...(o.install ? ['      - name: Install project dependencies # typed checks load tsconfig.json', `        run: ${o.install}`] : []),
        ...INSTALL_RIGOUR,
        ...reviewStep(!!o.enforce),
        ...postStep(o),
        ...(o.enforce ? enforceStep() : []),
        '',
    ].join('\n');
}

function reviewStep(enforce: boolean): string[] {
    return [
        '      - name: Review the change',
        '        env:',
        '          RIGOUR_API_KEY: ${{ secrets.RIGOUR_API_KEY }}',
        '          BASE_REF: ${{ github.base_ref }}',
        '        run: |',
        `          args=(review --base "origin/\${BASE_REF}" --json${enforce ? ' --independent' : ''})`,
        '          if [ -n "$RIGOUR_API_KEY" ]; then',
        '            args+=(--deep --provider "$RIGOUR_PROVIDER")',
        '            [ -n "$RIGOUR_MODEL" ] && args+=(--model-name "$RIGOUR_MODEL")',
        '          fi',
        '          code=0',
        '          rigour "${args[@]}" > "$RUNNER_TEMP/rigour-review.json" || code=$?',
        '          echo "rigour review exited $code"',
        '          node -e \'const r = require(process.argv[1]); if (!r.status) { console.error(JSON.stringify(r)); process.exit(1); } console.log("Verdict: " + r.status);\' "$RUNNER_TEMP/rigour-review.json"',
    ];
}

function postStep(o: WorkflowOptions): string[] {
    const as = o.checkRun ? ` --as check-run${o.enforce ? ' --blocking' : ''}` : '';
    return [
        '      - name: Post the review',
        '        env:',
        '          GITHUB_TOKEN: ${{ github.token }}',
        `        run: rigour review-post --report "$RUNNER_TEMP/rigour-review.json" --max-comments 2${as}`,
    ];
}

function enforceStep(): string[] {
    return [
        '      - name: Enforce the verdict # after posting, so the pull request shows why',
        '        run: |',
        '          status=$(node -e "process.stdout.write(String(require(process.argv[1]).status || \'ERROR\'))" "$RUNNER_TEMP/rigour-review.json")',
        '          echo "Rigour review: $status"',
        '          [ "$status" = "PASS" ]',
    ];
}

/** The team database, as the bot's own `member` login: skipped, saying so, when it is not configured. */
function teamSyncStep(condition?: string): string[] {
    return [
        '      - name: Sync with the team database',
        ...(condition ? [`        if: ${condition}`] : []),
        '        env:',
        '          RIGOUR_TEAM_DATABASE_URL: ${{ secrets.RIGOUR_TEAM_DATABASE_URL }}',
        '          RIGOUR_TEAM_DATABASE_URL_COMMAND: ${{ vars.RIGOUR_TEAM_DATABASE_URL_COMMAND }}',
        '          RIGOUR_ORGANIZATION_ID: ${{ vars.RIGOUR_ORGANIZATION_ID }}',
        '          RIGOUR_TEAM_ID: ${{ vars.RIGOUR_TEAM_ID }}',
        '          RIGOUR_ACTOR_ID: ${{ vars.RIGOUR_ACTOR_ID }}',
        '          RIGOUR_TEAM_REPOSITORIES: ${{ vars.RIGOUR_TEAM_REPOSITORIES }}',
        '        run: |',
        '          if [ -z "$RIGOUR_TEAM_DATABASE_URL$RIGOUR_TEAM_DATABASE_URL_COMMAND" ]; then',
        '            echo "::notice::No team database configured (docs/CI.md, Set up with rigour setup --github): nothing synced."',
        '            exit 0',
        '          fi',
        '          rigour team sync',
    ];
}

function cachePaths(): string[] {
    return ['          path: |', ...CACHE_PATHS.map(p => `            ${p}`)];
}

function restoreLearning(): string[] {
    return [
        '      - name: Restore what Rigour learned before',
        '        uses: actions/cache/restore@v4',
        '        with:',
        ...cachePaths(),
        '          key: rigour-learning-${{ github.run_id }}',
        '          restore-keys: rigour-learning-',
    ];
}

function learnEnv(version: string): string[] {
    return [
        '    env:',
        `      RIGOUR_VERSION: '${version}' # PIN: change it on purpose`,
        '      GH_TOKEN: ${{ github.token }} # read pull requests, their reviews and check runs',
    ];
}

function learnWorkflow(version: string): string {
    return [
        ...header('learn', version, [
            'When a pull request merges: learn from its reviews (rigour learn-reviews --pr N) and record what happened',
            'after it (rigour outcomes --pr N), then sync with the team database when one is configured.',
            'It checks out the base branch, never the pull request\'s code, and a fork\'s merge gets no secrets.',
        ]),
        'name: Rigour learn',
        'on:',
        '  pull_request:',
        '    types: [closed]',
        '',
        'permissions:',
        '  contents: read # the base branch and its history',
        "  pull-requests: read # the pull request's reviews and comments",
        '  checks: read # CI on the merge commit (outcomes)',
        '',
        'concurrency:',
        '  group: rigour-learn-${{ github.event.pull_request.number }}',
        '  cancel-in-progress: false',
        '',
        'jobs:',
        '  learn:',
        '    if: github.event.pull_request.merged == true',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 20',
        ...learnEnv(version),
        '      PR_NUMBER: ${{ github.event.pull_request.number }}',
        '    steps:',
        ...setupSteps('${{ github.event.pull_request.base.ref }}'),
        ...restoreLearning(),
        ...INSTALL_RIGOUR,
        '      - name: Learn from the review and what happened after',
        '        run: |',
        '          rigour learn-reviews --pr "$PR_NUMBER"',
        '          rigour outcomes --pr "$PR_NUMBER" --outcomes',
        ...teamSyncStep('github.event.pull_request.head.repo.full_name == github.repository'),
        '      - name: Keep what this run learned',
        '        uses: actions/upload-artifact@v4',
        '        with:',
        '          name: rigour-learning-pr-${{ github.event.pull_request.number }}',
        ...cachePaths(),
        '          if-no-files-found: ignore',
        '          retention-days: 30',
        '',
    ].join('\n');
}

function outcomesWorkflow(version: string): string {
    return [
        ...header('outcomes', version, [
            'Nightly: what happened after recent pull requests merged (rigour outcomes), and their reviews learned again.',
            'It runs on the default branch, so what it keeps (actions/cache) is what the learn workflow restores.',
        ]),
        'name: Rigour outcomes',
        'on:',
        '  schedule:',
        "    - cron: '17 3 * * *'",
        '  workflow_dispatch:',
        '',
        'permissions:',
        '  contents: read # the default branch and its history',
        '  pull-requests: read # merged pull requests and their reviews',
        '  checks: read # CI on each merge commit',
        '',
        'concurrency:',
        '  group: rigour-outcomes',
        '  cancel-in-progress: false',
        '',
        'jobs:',
        '  sweep:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 30',
        ...learnEnv(version),
        '    steps:',
        ...setupSteps(),
        ...restoreLearning(),
        ...INSTALL_RIGOUR,
        '      - name: Sweep outcomes and reviews',
        '        run: |',
        '          rigour learn-reviews --limit 50',
        '          rigour outcomes --last 50 --outcomes',
        ...teamSyncStep(),
        '      - name: Keep what was learned for the next run',
        '        uses: actions/cache/save@v4',
        '        with:',
        ...cachePaths(),
        '          key: rigour-learning-${{ github.run_id }}',
        '',
    ].join('\n');
}
