/**
 * The three GitHub Actions workflows `rigour setup --github` writes (docs/CI.md): the review on each pull request,
 * learning when one merges, and a nightly outcomes sweep (github-workflow-learning.ts). Everything runs on the team's
 * own runners (ADR 002).
 *
 * Each workflow: the CLI pinned to one exact version, installed before anything the pull request controls runs and
 * called by absolute path (github-workflow-steps.ts), the fewest permissions it needs, a concurrency group, and fork
 * safety: a plain `pull_request` trigger (never `pull_request_target`), so a fork's pull request gets no secrets and a
 * read-only token.
 *
 * An enforcing review installs nothing from the pull request: any install reads the pull request's own package
 * manager configuration (.npmrc, .yarnrc.yml, pnpm-workspace.yaml), and its knobs run programs (npm's `git`, yarn's
 * plugins, …) even with scripts off, in the job that judges it. Without node_modules the review reads the lockfile
 * and says what it could not judge (core's hallucinated-imports and typed checks). An advisory review still
 * installs, with lifecycle scripts off and the knobs we know of fixed (yarn's yarnPath ignored, corepack's custom
 * URLs refused, npm's `git` named), as defence in depth only; a project that needs scripts opts in
 * (`installScripts`), and the generated file says what that costs.
 */
import { isSafeBranchName } from './github-default-branch.js';
import { learnWorkflow, outcomesWorkflow } from './github-workflow-learning.js';
import { requestWorkflow } from './github-workflow-request.js';
import { CLAUDE_DIR, PULL_REQUEST_HEAD, RIGOUR_CLI, RIGOUR_NODE, USE_LESSONS, downloadReport, fetchLessons, installClaude, installRigour, restoreVerdict, rigourStep, saveVerdict, setupNode, setupSteps, uploadReport } from './github-workflow-steps.js';

export type WorkflowKind = 'review' | 'learn' | 'outcomes' | 'request';
/** The project's package manager, as its lockfile says (`yarn-berry`: a yarn.lock with `__metadata`). */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'yarn-berry';

/**
 * The judge the full reviewer runs on GitHub: Claude Code, signed in with a Claude plan's token or an API key, or the
 * model API `review.reviewer.api` names, whose key is in the environment variable (and secret) `keyEnv`.
 */
export type WorkflowReviewer = { judge: 'claude' } | { judge: 'api'; keyEnv: string };

export interface WorkflowOptions {
    /** The exact @rigour-labs/cli version every workflow installs. */
    version: string;
    /** Fail the review job on FAIL or ERROR, reviewing with --independent (a required check). */
    enforce?: boolean;
    /** Post findings as a check run with annotations instead of inline comments; the summary comment stays. */
    checkRun?: boolean;
    /** Add the job that closes Rigour's comment threads once their finding is gone. */
    closeThreads?: boolean;
    /** Add the workflow that reviews again when someone who may write comments `/rigour review`. */
    onRequest?: boolean;
    /** The project's dependency install, run before the review so typed checks can load (none: no step). */
    install?: PackageManager;
    /** Run the project's install scripts too (off by default): the pull request's own code then runs in the review job. */
    installScripts?: boolean;
    /** Run the full reviewer (docs/REVIEWER.md) in place of the single model pass, when its login is set as a secret. */
    reviewer?: WorkflowReviewer;
    /** The repository's default branch, for the learn workflow's push filter (its job checks it either way). */
    defaultBranch: string;
}

export interface GeneratedWorkflow { kind: WorkflowKind; path: string; content: string }

const WORKFLOW_PATHS: Record<WorkflowKind, string> = {
    review: '.github/workflows/rigour-review.yml',
    learn: '.github/workflows/rigour-learn.yml',
    outcomes: '.github/workflows/rigour-outcomes.yml',
    request: '.github/workflows/rigour-request.yml',
};

/** The first line of each generated file: how doctor and Studio recognise it even after a team edits the rest. */
export const WORKFLOW_MARKER = (kind: WorkflowKind) => `# rigour:workflow ${kind}`;

export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Corepack fetches the package manager package.json names: never from a URL the pull request wrote. */
const COREPACK = { COREPACK_ENABLE_UNSAFE_CUSTOM_URLS: '0' };

/** Each package manager's frozen install, with its scripts off (`safe`) and on; `env` turns off what flags cannot. */
const INSTALLS: Record<PackageManager, { safe: string; scripts: string; env?: Record<string, string> }> = {
    // npm runs the `git` and the `node-options` a project .npmrc names while it fetches a git dependency, scripts off or
    // not; the environment wins over both. node-options gets a harmless value: an empty one falls back to the project's.
    npm: { safe: 'npm ci --ignore-scripts', scripts: 'npm ci', env: { npm_config_git: 'git', npm_config_node_options: '--no-deprecation' } },
    pnpm: { safe: 'corepack enable && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile', scripts: 'corepack enable && pnpm install --frozen-lockfile', env: COREPACK },
    // Classic: never the repository's own yarn release (.yarnrc yarn-path), which would run even with --ignore-scripts.
    yarn: { safe: 'corepack enable && yarn install --frozen-lockfile --ignore-scripts', scripts: 'corepack enable && yarn install --frozen-lockfile', env: { ...COREPACK, YARN_IGNORE_PATH: '1' } },
    // Berry: no build scripts, and never the repository's own yarn release (yarnPath). Plugins in .yarnrc.yml still load.
    'yarn-berry': { safe: 'corepack enable && yarn install --immutable --mode=skip-build', scripts: 'corepack enable && yarn install --immutable', env: { ...COREPACK, YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_PATH: '1' } },
};

export function githubWorkflows(options: WorkflowOptions): GeneratedWorkflow[] {
    if (!EXACT_VERSION.test(options.version)) throw new Error(`"${options.version}" is not an exact version (X.Y.Z): pin the release you tested, never latest`);
    if (options.enforce && options.installScripts) throw new Error('--install-scripts cannot go with --enforce: an enforcing review installs nothing from the pull request, so it can be a required check');
    if (options.closeThreads && options.checkRun) throw new Error('--close-threads has nothing to close with --check-run: findings are annotations then, not comment threads');
    if (options.reviewer?.judge === 'api' && !/^[A-Z][A-Z0-9_]*$/.test(options.reviewer.keyEnv)) throw new Error(`review.reviewer.api.key_env is ${JSON.stringify(options.reviewer.keyEnv)}, and a GitHub secret's name is upper case letters, digits and _`);
    if (!isSafeBranchName(options.defaultBranch)) throw new Error(`${JSON.stringify(options.defaultBranch)} is not a plain branch name: the learn workflow's push filter names the default branch`);
    return [
        { kind: 'review', path: WORKFLOW_PATHS.review, content: reviewWorkflow(options) },
        { kind: 'learn', path: WORKFLOW_PATHS.learn, content: learnWorkflow(options.version, about => header('learn', options.version, about), options.defaultBranch) },
        { kind: 'outcomes', path: WORKFLOW_PATHS.outcomes, content: outcomesWorkflow(options.version, about => header('outcomes', options.version, about)) },
        ...(options.onRequest ? [{ kind: 'request' as const, path: WORKFLOW_PATHS.request, content: requestWorkflow(about => header('request', options.version, about), WORKFLOW_PATHS.review) }] : []),
    ];
}

function header(kind: WorkflowKind, version: string, about: string[]): string[] {
    return [
        WORKFLOW_MARKER(kind),
        `# Written by \`rigour setup --github\` for @rigour-labs/cli ${version} (docs/CI.md).`,
        ...about.map(line => `# ${line}`),
        ...(kind === 'request' ? [] : ['# Rigour is installed first, outside the checkout, and run by absolute path with the node it was installed with.']),
    ];
}

function reviewAbout(o: WorkflowOptions): string[] {
    return [
        'Reviews each pull request and posts what it finds. A fork\'s pull request gets no secrets and a read-only token:',
        'the deterministic checks still run and the job summary still says why. Never switch to pull_request_target.',
        ...(o.reviewer
            ? [`The reviewer (${o.reviewer.judge === 'claude' ? 'Claude Code' : 'the model API rigour.yml names'}) runs in a job that can read and never write; a second job posts what it found.`,
                `${reviewerLogins(o.reviewer).join(' or ')} reaches the review step only. Without it, the deterministic checks run alone.`]
            : ['RIGOUR_API_KEY reaches the review step only.']),
        ...(o.enforce
            ? ['Enforcing: nothing from the pull request is installed or run before Rigour. Without node_modules the review',
                'reads the lockfile for imports, and the typed checks do not run: readiness shows them as not verified, and they',
                'do not block.',
                'Protect .github/workflows/ with CODEOWNERS (docs/CI.md, "Require it on the branch").']
            : []),
        ...(!o.enforce && o.install
            ? ["Advisory: the project's dependencies install first, scripts off. An install still reads the pull request's own",
                'package manager config (.npmrc, .yarnrc.yml, .yarn/, pnpm-workspace.yaml, .pnpmfile.cjs), which can name programs',
                'it runs: do not make this review a required check. CODEOWNERS on those files gates merges, not this run.']
            : []),
    ];
}

function reviewWorkflow(o: WorkflowOptions): string {
    const warning = o.install && o.installScripts
        ? ["# WARNING: the project's install scripts run (--install-scripts). A pull request's own script then runs in this job,",
            '# before the review, and can change what it reports: do not rely on this review as a required check.']
        : [];
    return [
        ...header('review', o.version, reviewAbout(o)),
        ...warning,
        'name: Rigour review',
        'on:',
        '  pull_request:',
        '',
        ...(o.reviewer ? ['permissions: {} # each job names its own'] : ['permissions:', ...READ_PERMISSIONS, ...writePermissions(o)]),
        '',
        'concurrency:',
        '  group: rigour-review-${{ github.event.pull_request.number }}',
        '  cancel-in-progress: true # a new push stops the review of the old one',
        '',
        'jobs:',
        ...(o.reviewer ? reviewerJobs(o, o.reviewer) : singleJob(o)),
        ...(o.closeThreads ? closeThreadsJob(o) : []),
        '',
    ].join('\n');
}

const READ_PERMISSIONS = ['  contents: read # check out the code', "  actions: read # the team's lessons, left by rigour-learn.yml"];

function writePermissions(o: WorkflowOptions): string[] {
    return ['  pull-requests: write # the summary comment (and inline comments)', ...(o.checkRun ? ['  checks: write # the check run with annotations'] : [])];
}

const indented = (lines: string[]) => lines.map(line => `    ${line}`);

/** One job: the deterministic checks, and one model pass when RIGOUR_API_KEY is set. */
function singleJob(o: WorkflowOptions): string[] {
    return [
        '  review:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 30',
        '    env:',
        `      RIGOUR_VERSION: '${o.version}' # PIN: change it on purpose`,
        '      RIGOUR_PROVIDER: claude # used only when the RIGOUR_API_KEY secret is set',
        "      RIGOUR_MODEL: '' # empty: the provider's default model; name one to control cost",
        '    steps:',
        ...beforeReview(o),
        ...reviewStep(!!o.enforce),
        ...postStep(o),
        ...(o.enforce ? enforceStep() : []),
    ];
}

/** Up to the review: Rigour, then the lessons, then (advisory only) the project's dependencies, which may run its programs. */
function beforeReview(o: WorkflowOptions, judge: string[] = [], ref?: string): string[] {
    return [
        ...setupSteps(ref),
        ...installRigour(),
        ...judge,
        ...fetchLessons(),
        // Enforcing, nothing the pull request controls is installed (see the header): no project install at all.
        ...(o.install && !o.enforce ? projectInstall(o.install, !!o.installScripts) : []),
    ];
}

/**
 * The full reviewer: the judge reads the pull request's text and code, which may be written to steer it, so its job's
 * token can only read. The `review` job writes, and runs even when the first one failed: GitHub counts a skipped
 * required check as passed, and a review that never finished must not be one.
 */
function reviewerJobs(o: WorkflowOptions, reviewer: WorkflowReviewer): string[] {
    const version = ['    env:', `      RIGOUR_VERSION: '${o.version}' # PIN: change it on purpose`];
    // An enforcing review builds on nothing a pull request's own runs could have written: each push is read whole.
    const builds = !o.enforce;
    return [
        '  judge:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 60',
        '    permissions:',
        ...indented([...READ_PERMISSIONS, '  pull-requests: read # its description and human reviews']),
        ...version,
        '    steps:',
        ...beforeReview(o, reviewer.judge === 'claude' ? installClaude() : [], builds ? PULL_REQUEST_HEAD : undefined),
        ...(builds ? restoreVerdict() : []),
        ...reviewStep(!!o.enforce, reviewer),
        ...uploadReport(REPORT_FILE),
        ...(builds ? saveVerdict() : []),
        '  review: # the one to require: it posts, and fails when there is no report',
        '    needs: judge',
        '    if: ${{ !cancelled() }}',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    permissions:',
        ...indented(['  contents: read # check out the code', ...writePermissions(o)]),
        ...version,
        '    steps:',
        ...setupSteps(),
        ...installRigour(),
        ...downloadReport('${{ runner.temp }}'),
        ...postStep(o),
        ...(o.enforce ? enforceStep() : []),
    ];
}

/**
 * GitHub closes a conversation only for a token with `contents: write`. That token can also push, so it is never given
 * to the job that reads the pull request: this one checks nothing out and takes nothing from it, only GitHub's answers.
 */
function closeThreadsJob(o: WorkflowOptions): string[] {
    return [
        '  close-threads: # closes the comments the review answered as fixed',
        '    needs: review',
        '    if: ${{ !cancelled() && github.event.pull_request.head.repo.full_name == github.repository }} # a fork\'s token is read-only',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    permissions:',
        '      contents: write # GitHub asks for it to close a conversation; nothing here pushes',
        '      pull-requests: write # mark the answer as closed',
        '    env:',
        `      RIGOUR_VERSION: '${o.version}' # PIN: change it on purpose`,
        '    steps:',
        ...setupNode(),
        ...installRigour(),
        ...rigourStep('Close what is fixed', ['          GITHUB_TOKEN: ${{ github.token }}'], [`          ${RIGOUR_CLI} review-post --close-threads`]),
    ];
}

const REPORT_FILE = '${{ runner.temp }}/rigour-review.json';

/** The secrets a judge signs in with, any one of them enough. */
export function reviewerLogins(reviewer: WorkflowReviewer): string[] {
    return reviewer.judge === 'claude' ? ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] : [reviewer.keyEnv];
}

function projectInstall(manager: PackageManager, scripts: boolean): string[] {
    const install = INSTALLS[manager];
    const env = !scripts && install.env ? ['        env:', ...Object.entries(install.env).map(([k, v]) => `          ${k}: '${v}'`)] : [];
    return [
        `      - name: Install project dependencies # typed checks load tsconfig.json${scripts ? '' : '; scripts off'}`,
        ...env,
        `        run: ${scripts ? install.scripts : install.safe}`,
    ];
}

/** With the full reviewer: its login, and a token that can only read, for the pull request's description and human reviews. */
function reviewerArgs(reviewer: WorkflowReviewer): { env: string[]; run: string[] } {
    const logins = reviewerLogins(reviewer);
    return {
        env: [...logins.map(name => `          ${name}: \${{ secrets.${name} }}`), '          GH_TOKEN: ${{ github.token }}'],
        run: [
            ...(reviewer.judge === 'claude' ? [`          export PATH="${CLAUDE_DIR}/bin:$PATH"`] : []),
            // An empty variable is still a login to a CLI: unset, it falls to the one that is set.
            `          for v in ${logins.join(' ')}; do [ -n "\${!v}" ] || unset -v "$v"; done`,
            `          if [ -n "${logins.map(name => `\${${name}:-}`).join('')}" ]; then`,
            '            args+=(--reviewer)',
            '          else',
            `            echo "::notice::No ${logins.join(' or ')} secret in this run (a fork's pull request gets none): the reviewer did not run."`,
            '          fi',
        ],
    };
}

/** The single model pass, when a provider key is set. */
const ONE_PASS = {
    env: ['          RIGOUR_API_KEY: ${{ secrets.RIGOUR_API_KEY }}'],
    run: [
        '          if [ -n "$RIGOUR_API_KEY" ]; then',
        '            args+=(--deep --provider "$RIGOUR_PROVIDER")',
        '            [ -n "$RIGOUR_MODEL" ] && args+=(--model-name "$RIGOUR_MODEL")',
        '          fi',
    ],
};

function reviewStep(enforce: boolean, reviewer?: WorkflowReviewer): string[] {
    const model = reviewer ? reviewerArgs(reviewer) : ONE_PASS;
    return rigourStep('Review the change', [
        ...model.env,
        '          BASE_REF: ${{ github.base_ref }}',
    ], [
        USE_LESSONS,
        `          args=(review --base "origin/\${BASE_REF}" --json${enforce ? ' --independent' : ''})`,
        ...model.run,
        '          code=0',
        `          ${RIGOUR_CLI} "\${args[@]}" > "$RUNNER_TEMP/rigour-review.json" || code=$?`,
        '          echo "rigour review exited $code"',
        `          ${RIGOUR_NODE} -e 'const r = require(process.argv[1]); if (!r.status) { console.error(JSON.stringify(r)); process.exit(1); } console.log("Verdict: " + r.status);' "$RUNNER_TEMP/rigour-review.json"`,
    ]);
}

function postStep(o: WorkflowOptions): string[] {
    const as = o.checkRun ? ` --as check-run${o.enforce ? ' --blocking' : ''}` : '';
    return rigourStep('Post the review', ['          GITHUB_TOKEN: ${{ github.token }}'], [
        `          ${RIGOUR_CLI} review-post --report "$RUNNER_TEMP/rigour-review.json" --max-comments 2${as}`,
    ]);
}

function enforceStep(): string[] {
    return rigourStep('Enforce the verdict # after posting, so the pull request shows why', [], [
        `          status=$(${RIGOUR_NODE} -e "process.stdout.write(String(require(process.argv[1]).status || 'ERROR'))" "$RUNNER_TEMP/rigour-review.json")`,
        '          echo "Rigour review: $status"',
        '          [ "$status" = "PASS" ]',
    ]);
}
