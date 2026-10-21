/**
 * The steps Rigour's three GitHub workflows share (github-workflows.ts): checkout and Node, the Rigour install, the
 * team database sync and the learning cache.
 *
 * Rigour is installed before anything the pull request controls runs, into the runner's temp directory (outside the
 * checkout, so the project's own .npmrc never applies), with a copy of the node binary it was installed with. Every
 * later step runs that node on that install by absolute path: a binary a pull request puts first on PATH replaces
 * neither. The paths are `${{ runner.temp }}` expressions the runner fills in, never environment variables a step
 * could rewrite through $GITHUB_ENV.
 *
 * Every third-party action is pinned to a full commit SHA, its release named beside it.
 */

const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0';
const CACHE_RESTORE = 'actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0';
const CACHE_SAVE = 'actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0';
const CACHE_PATHS = ['.rigour/review-lessons.json', '.rigour/outcomes.json'];

const RIGOUR_DIR = '${{ runner.temp }}/rigour';
/** The node Rigour was installed with, copied beside it before the project's dependencies install. */
export const RIGOUR_NODE = `"${RIGOUR_DIR}/node"`;
/** The pinned CLI, run by that node: what every step calls instead of `rigour`. */
export const RIGOUR_CLI = `${RIGOUR_NODE} "${RIGOUR_DIR}/lib/node_modules/@rigour-labs/cli/dist/bin.js"`;

/** Only the default branch: its cache scope is one no pull request's run can write. */
export const DEFAULT_BRANCH_ONLY = 'github.ref_name == github.event.repository.default_branch';

/** Checkout and Node. */
export function setupSteps(): string[] {
    return [
        `      - uses: ${CHECKOUT}`,
        '        with:',
        '          fetch-depth: 0 # the review and the learning read history',
        '          persist-credentials: false',
        `      - uses: ${SETUP_NODE}`,
        '        with:',
        '          node-version: 22',
    ];
}

export function installRigour(): string[] {
    return [
        '      - name: Install Rigour # first, outside the checkout: nothing the pull request installs can replace it',
        '        working-directory: ${{ runner.temp }}',
        '        run: |',
        `          npm install --global --prefix "${RIGOUR_DIR}" "@rigour-labs/cli@\${RIGOUR_VERSION}"`,
        `          cp "$(command -v node)" "${RIGOUR_DIR}/node"`,
        `          ${RIGOUR_CLI} --version`,
    ];
}

/** The team database, as the bot's own `member` login: skipped, saying so, when it is not configured. */
export function teamSyncStep(): string[] {
    return [
        '      - name: Sync with the team database',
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
        `          ${RIGOUR_CLI} team sync`,
    ];
}

function cachePaths(): string[] {
    return ['          path: |', ...CACHE_PATHS.map(p => `            ${p}`)];
}

/** What the learn and nightly workflows learned before: both run only on the default branch, so only they wrote it. */
export function restoreLearning(): string[] {
    return [
        '      - name: Restore what Rigour learned before',
        `        uses: ${CACHE_RESTORE}`,
        '        with:',
        ...cachePaths(),
        '          key: rigour-learning-${{ github.run_id }}',
        '          restore-keys: rigour-learning-',
    ];
}

export function saveLearning(): string[] {
    return [
        '      - name: Keep what was learned for the next run',
        `        uses: ${CACHE_SAVE}`,
        '        with:',
        ...cachePaths(),
        '          key: rigour-learning-${{ github.run_id }}',
    ];
}
