/**
 * The steps Rigour's three GitHub workflows share (github-workflows.ts): checkout and Node, the Rigour install, the
 * team database sync and the learning cache.
 *
 * Rigour is installed before anything the pull request controls runs, into the runner's temp directory (outside the
 * checkout), from the public registry with every npm config file ignored, its registry signatures verified, with a
 * copy of the node binary it was installed with. Every later step runs that node on that install by absolute path: a
 * binary a pull request puts first on PATH replaces neither. The paths are `${{ runner.temp }}` expressions the runner
 * fills in, never environment variables a step could rewrite through $GITHUB_ENV.
 *
 * Every step that runs Rigour also drops what an earlier step may have written to $GITHUB_ENV to change how bash,
 * the loader, node, npm or git behave, and reads no git configuration but the repository's, with its fsmonitor and
 * hooks off (rigourStep). That narrows one channel; it is not a boundary. A directory an earlier step put first on
 * PATH through $GITHUB_PATH still decides which `git` Rigour runs, and code an earlier step ran could change the
 * install itself, so the guarantee rests on nothing the pull request controls running before Rigour: the project
 * installs with its scripts off and its package manager's own release ignored.
 *
 * Every third-party action is pinned to a full commit SHA, its release named beside it.
 */

const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0';
const CACHE_RESTORE = 'actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0';
const CACHE_SAVE = 'actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0';
const UPLOAD = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2';
const DOWNLOAD = 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0';
/** The learning state: files in the checkout's .rigour/, never the install directory (a restored install could be anyone's). */
const CACHE_PATHS = ['.rigour/review-lessons.json', '.rigour/outcomes.json'];

const RIGOUR_DIR = '${{ runner.temp }}/rigour';
/** The node Rigour was installed with, linked beside it (by its real path) before the project's dependencies install. */
export const RIGOUR_NODE = `"${RIGOUR_DIR}/node"`;
/** The pinned CLI, run by that node: what every step calls instead of `rigour`. */
export const RIGOUR_CLI = `${RIGOUR_NODE} "${RIGOUR_DIR}/node_modules/@rigour-labs/cli/dist/bin.js"`;
/**
 * npm flags that keep every .npmrc and npm_config_registry out of Rigour's own install. npm reads <prefix>/.npmrc
 * whatever --userconfig says, and a scoped registry there beats --registry: the prefix is emptied first and the
 * scope's registry is named too.
 */
export const NPM_PUBLIC = '--userconfig /dev/null --registry=https://registry.npmjs.org --@rigour-labs:registry=https://registry.npmjs.org';

/**
 * Variables that act before a step's first command (bash sources BASH_ENV; the loader reads LD_* and DYLD_*), set
 * empty in the step's own `env:`, which the runner applies over $GITHUB_ENV. NODE_OPTIONS is the runner's own example.
 */
const BEFORE_FIRST_COMMAND = ['BASH_ENV', 'ENV', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'NODE_OPTIONS'];
/**
 * Then, with bash builtins only, every variable of the families that change what node, npm, git or TLS run or trust:
 * NODE_* (NODE_OPTIONS, NODE_PATH; NODE_EXTRA_CA_CERTS and NODE_TLS_REJECT_UNAUTHORIZED would let a proxy read the API
 * key and token and answer for the model and GitHub; the generated workflows run on GitHub's runners, which need
 * neither), npm_config_*, GIT_* (GIT_CONFIG_* can name a program git runs), LD_*, DYLD_* and SSL_CERT_*.
 */
const DROP_RUNTIME_ENV = 'for v in $(compgen -e); do case "$v" in NODE_*|npm_config_*|NPM_CONFIG_*|GIT_*|LD_*|DYLD_*|SSL_CERT_*) unset -v "$v" ;; esac; done';
/**
 * Then git reads no global or system configuration (HOME's .gitconfig, XDG_CONFIG_HOME's git/config, /etc/gitconfig,
 * each a file an earlier step could write) and, over the repository's own, runs no fsmonitor and no hooks: both name
 * programs git would run. XDG_CONFIG_HOME points at a directory under the runner's temp that nothing creates.
 */
const GIT_NO_PROGRAMS = 'export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$RUNNER_TEMP/rigour-no-config" GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null';

/** Only the default branch: its cache scope is one no pull request's run can write. For events whose payload names it. */
export const DEFAULT_BRANCH_ONLY = 'github.ref_name == github.event.repository.default_branch';
/** The same, for a workflow a schedule also starts: a schedule always runs on the default branch and has no payload. */
export const SCHEDULED_OR_DEFAULT_BRANCH = `github.event_name == 'schedule' || ${DEFAULT_BRANCH_ONLY}`;

/** A step that runs Rigour: its own env, then the variables above emptied and dropped before the first command of `run`. */
export function rigourStep(name: string, env: string[], run: string[], extra: string[] = []): string[] {
    return [
        `      - name: ${name}`,
        ...extra,
        '        env:',
        ...env,
        ...BEFORE_FIRST_COMMAND.map(v => `          ${v}: ''`),
        '        run: |',
        `          ${DROP_RUNTIME_ENV}`,
        `          ${GIT_NO_PROGRAMS}`,
        ...run,
    ];
}

/** Checkout and Node. `ref`: what to check out in place of the event's own commit (a pull request's: it merged into its base). */
export function setupSteps(ref?: string): string[] {
    return [
        `      - uses: ${CHECKOUT}`,
        '        with:',
        ...(ref ? [`          ref: ${ref}`] : []),
        '          fetch-depth: 0 # the review and the learning read history',
        '          persist-credentials: false',
        ...setupNode(),
    ];
}

export function setupNode(): string[] {
    return [`      - uses: ${SETUP_NODE}`, '        with:', '          node-version: 22'];
}

export function installRigour(): string[] {
    return rigourStep('Install Rigour # first, outside the checkout: nothing the pull request installs can replace it', [], [
        `          rm -rf "${RIGOUR_DIR}"`,
        `          mkdir -p "${RIGOUR_DIR}"`,
        `          npm install --prefix "${RIGOUR_DIR}" ${NPM_PUBLIC} --ignore-scripts --no-audit --no-fund "@rigour-labs/cli@\${RIGOUR_VERSION}"`,
        `          npm audit signatures --prefix "${RIGOUR_DIR}" ${NPM_PUBLIC} # fails on a package whose registry signature does not verify`,
        `          ln -s "$(node -p process.execPath)" "${RIGOUR_DIR}/node" # its real path: a copy of a node linked to libnode would not start`,
        `          ${RIGOUR_CLI} --version`,
    ], ['        working-directory: ${{ runner.temp }}']);
}

/** The team database, as the bot's own `member` login: skipped, saying so, when it is not configured. */
export function teamSyncStep(): string[] {
    return rigourStep('Sync with the team database', [
        '          RIGOUR_TEAM_DATABASE_URL: ${{ secrets.RIGOUR_TEAM_DATABASE_URL }}',
        '          RIGOUR_TEAM_DATABASE_URL_COMMAND: ${{ vars.RIGOUR_TEAM_DATABASE_URL_COMMAND }}',
        '          RIGOUR_ORGANIZATION_ID: ${{ vars.RIGOUR_ORGANIZATION_ID }}',
        '          RIGOUR_TEAM_ID: ${{ vars.RIGOUR_TEAM_ID }}',
        '          RIGOUR_ACTOR_ID: ${{ vars.RIGOUR_ACTOR_ID }}',
        '          RIGOUR_TEAM_REPOSITORIES: ${{ vars.RIGOUR_TEAM_REPOSITORIES }}',
    ], [
        '          if [ -z "$RIGOUR_TEAM_DATABASE_URL$RIGOUR_TEAM_DATABASE_URL_COMMAND" ]; then',
        '            echo "::notice::No team database configured (docs/CI.md, Set up with rigour setup --github): nothing synced."',
        '            exit 0',
        '          fi',
        `          ${RIGOUR_CLI} team sync`,
    ]);
}

/** The artifact the learning workflows leave for the review job, and where each side keeps its one file. */
const LESSONS = 'rigour-lessons';
const LESSONS_DIR = '${{ runner.temp }}/rigour-lessons';
const LESSONS_FILE = `${LESSONS_DIR}/review-lessons.json`;

/**
 * What the team knows, left for the review job as an artifact of this default-branch run. A cache would not do: a pull
 * request's own runs can write one under the same name in their own scope, which its review would restore first. The
 * team database's decisions go in only when the repository is private, since anyone signed in to GitHub can download a
 * public repository's artifacts; anything but a plain "true" counts as public.
 */
export function shareLessons(): string[] {
    return [
        ...rigourStep('Write the lessons for pull request reviews', [], [
            `          args=(learn-reviews --export "${LESSONS_FILE}")`,
            '          [ "$(gh api "repos/${GITHUB_REPOSITORY}" --jq .private)" = "true" ] || args+=(--own)',
            `          ${RIGOUR_CLI} "\${args[@]}"`,
        ]),
        '      - name: Share them with pull request reviews',
        `        uses: ${UPLOAD}`,
        '        with:',
        `          name: ${LESSONS}`,
        `          path: ${LESSONS_FILE}`,
        '          retention-days: 30 # the nightly sweep writes a new one',
    ];
}

/**
 * The lessons the learning workflows left, before anything the pull request controls runs. Taken only from a run on this
 * repository's default branch that no pull request started: any run can upload an artifact under this name. None found,
 * or GitHub not answering, leaves the review without them, and says so.
 */
export function fetchLessons(): string[] {
    return rigourStep("Get the team's lessons", [
        '          GH_TOKEN: ${{ github.token }}',
        '          DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}',
    ], [
        `          rm -rf "${LESSONS_DIR}"`,
        `          run=$(gh api "repos/\${GITHUB_REPOSITORY}/actions/artifacts?name=${LESSONS}&per_page=100" --jq '[.artifacts[] | select((.expired | not) and .workflow_run.head_branch == env.DEFAULT_BRANCH and .workflow_run.head_repository_id == .workflow_run.repository_id)] | sort_by(.created_at) | last | .workflow_run.id // empty' || true)`,
        '          event=""',
        '          [ -z "$run" ] || event=$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${run}" --jq .event || true)',
        '          case "$event" in',
        `            push|schedule|workflow_dispatch) gh run download "$run" --repo "$GITHUB_REPOSITORY" --name ${LESSONS} --dir "${LESSONS_DIR}" || true ;;`,
        '          esac',
        `          if [ -s "${LESSONS_FILE}" ]; then echo "Team lessons: from run \${run} on \${DEFAULT_BRANCH}."; else echo "::notice::No team lessons found (rigour-learn.yml leaves them on the default branch): reviewing without them."; fi`,
    ]);
}

/** The review step's first line: read the lessons fetched above, and only then not the checkout's own. */
export const USE_LESSONS = `          if [ -s "${LESSONS_FILE}" ]; then export RIGOUR_REVIEW_LESSONS="${LESSONS_FILE}"; fi`;

/** The report, from the job that judges to the job that may write to the pull request. Same run, so nothing else wrote it. */
const REPORT = 'rigour-review-report';

export function uploadReport(file: string): string[] {
    return [
        '      - name: Hand the report to the job that posts it',
        `        uses: ${UPLOAD}`,
        '        with:',
        `          name: ${REPORT}`,
        `          path: ${file}`,
        '          retention-days: 7',
    ];
}

export function downloadReport(dir: string): string[] {
    return [
        '      - name: Get the report',
        `        uses: ${DOWNLOAD}`,
        '        with:',
        `          name: ${REPORT}`,
        `          path: ${dir}`,
    ];
}

/** The reviewer's last verdict on a pull request, in a directory of its own: never the install's, which a later run would execute. */
const STATE_DIR = '${{ runner.temp }}/rigour-state';
const STATE_FILE = `${STATE_DIR}/review-state.json`;
const STATE_KEY = 'rigour-review-state-${{ github.event.pull_request.number }}-';
/** The branch the verdict is kept under. One name for every pull request: the cache key tells them apart. */
const STATE_BRANCH = 'rigour-review';
/** A saved cache never changes, so a run started again saves its own. */
const RUN_ATTEMPT = '${{ github.run_attempt }}';
export const PULL_REQUEST_HEAD = '${{ github.event.pull_request.head.sha }}';

/**
 * What the last push's review found, so this one reads only what changed since. The next push builds on the verdict
 * when its commit is an ancestor of this one (a merge into the base never is, so the job checks out the head itself).
 * GitHub keeps a cache a pull request's run saved to that pull request, whose own workflow can write it: for a review
 * that decides nothing, never an enforcing one.
 */
export function restoreVerdict(): string[] {
    return [
        '      - name: Get what the last push\'s review found',
        `        uses: ${CACHE_RESTORE}`,
        '        with:',
        `          path: ${STATE_DIR}`,
        `          key: ${STATE_KEY}${PULL_REQUEST_HEAD}-${RUN_ATTEMPT}`,
        `          restore-keys: ${STATE_KEY}`,
        ...rigourStep('Build on it', [], [
            `          git switch --quiet -C ${STATE_BRANCH}`,
            // A run asked for again is asked for a fresh look, never the answer it gave.
            '          if [ "$GITHUB_RUN_ATTEMPT" != 1 ]; then echo "Run again: this review reads the whole change."',
            `          else ${RIGOUR_CLI} review-import --if-present "${STATE_FILE}" || echo "::notice::The last review could not be read: this one reads the whole change."; fi`,
        ]),
    ];
}

export function saveVerdict(): string[] {
    return [
        ...rigourStep('Keep what this review found for the next push', [], [`          ${RIGOUR_CLI} review-export --bundle "${STATE_FILE}"`]),
        '      - name: Save it',
        `        uses: ${CACHE_SAVE}`,
        '        with:',
        `          path: ${STATE_DIR}`,
        `          key: ${STATE_KEY}${PULL_REQUEST_HEAD}-${RUN_ATTEMPT}`,
    ];
}

/** The Claude Code release the generated review installs, the newest its adapter's switches were started with here. */
export const CLAUDE_CODE_VERSION = '2.1.357';
export const CLAUDE_DIR = '${{ runner.temp }}/rigour-claude';

/**
 * Claude Code for the reviewer, as Rigour itself is installed: outside the checkout, from the public registry, signatures
 * verified, no install script run. Its script only links the platform's binary, which this names directly.
 */
export function installClaude(): string[] {
    return rigourStep('Install Claude Code # the reviewer runs it read-only', [], [
        `          rm -rf "${CLAUDE_DIR}"`,
        `          mkdir -p "${CLAUDE_DIR}/bin"`,
        `          npm install --prefix "${CLAUDE_DIR}" ${NPM_PUBLIC} --ignore-scripts --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"`,
        `          npm audit signatures --prefix "${CLAUDE_DIR}" ${NPM_PUBLIC}`,
        `          ln -s "${CLAUDE_DIR}/node_modules/@anthropic-ai/claude-code-linux-x64/claude" "${CLAUDE_DIR}/bin/claude"`,
        `          "${CLAUDE_DIR}/bin/claude" --version`,
    ], ['        working-directory: ${{ runner.temp }}']);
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
