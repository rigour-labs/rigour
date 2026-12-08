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
import { RIGOUR_CLI, RIGOUR_NODE, installRigour, rigourStep, setupSteps } from './github-workflow-steps.js';

export type WorkflowKind = 'review' | 'learn' | 'outcomes';
/** The project's package manager, as its lockfile says (`yarn-berry`: a yarn.lock with `__metadata`). */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'yarn-berry';

export interface WorkflowOptions {
    /** The exact @rigour-labs/cli version every workflow installs. */
    version: string;
    /** Fail the review job on FAIL or ERROR, reviewing with --independent (a required check). */
    enforce?: boolean;
    /** Post findings as a check run with annotations instead of inline comments; the summary comment stays. */
    checkRun?: boolean;
    /** The project's dependency install, run before the review so typed checks can load (none: no step). */
    install?: PackageManager;
    /** Run the project's install scripts too (off by default): the pull request's own code then runs in the review job. */
    installScripts?: boolean;
    /** The repository's default branch, for the learn workflow's push filter (its job checks it either way). */
    defaultBranch: string;
}

export interface GeneratedWorkflow { kind: WorkflowKind; path: string; content: string }

const WORKFLOW_PATHS: Record<WorkflowKind, string> = {
    review: '.github/workflows/rigour-review.yml',
    learn: '.github/workflows/rigour-learn.yml',
    outcomes: '.github/workflows/rigour-outcomes.yml',
};

/** The first line of each generated file: how doctor and Studio recognise it even after a team edits the rest. */
export const WORKFLOW_MARKER = (kind: WorkflowKind) => `# rigour:workflow ${kind}`;

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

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
    if (!isSafeBranchName(options.defaultBranch)) throw new Error(`${JSON.stringify(options.defaultBranch)} is not a plain branch name: the learn workflow's push filter names the default branch`);
    return [
        { kind: 'review', path: WORKFLOW_PATHS.review, content: reviewWorkflow(options) },
        { kind: 'learn', path: WORKFLOW_PATHS.learn, content: learnWorkflow(options.version, about => header('learn', options.version, about), options.defaultBranch) },
        { kind: 'outcomes', path: WORKFLOW_PATHS.outcomes, content: outcomesWorkflow(options.version, about => header('outcomes', options.version, about)) },
    ];
}

function header(kind: WorkflowKind, version: string, about: string[]): string[] {
    return [
        WORKFLOW_MARKER(kind),
        `# Written by \`rigour setup --github\` for @rigour-labs/cli ${version} (docs/CI.md).`,
        ...about.map(line => `# ${line}`),
        '# Rigour is installed first, outside the checkout, and run by absolute path with the node it was installed with.',
    ];
}

function reviewAbout(o: WorkflowOptions): string[] {
    return [
        'Reviews each pull request and posts what it finds. A fork\'s pull request gets no secrets and a read-only token:',
        'the deterministic checks still run and the job summary still says why. Never switch to pull_request_target.',
        'RIGOUR_API_KEY reaches the review step only.',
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
        ...installRigour(),
        // Enforcing, nothing the pull request controls is installed (see the header): no project install at all.
        ...(o.install && !o.enforce ? projectInstall(o.install, !!o.installScripts) : []),
        ...reviewStep(!!o.enforce),
        ...postStep(o),
        ...(o.enforce ? enforceStep() : []),
        '',
    ].join('\n');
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

function reviewStep(enforce: boolean): string[] {
    return rigourStep('Review the change', [
        '          RIGOUR_API_KEY: ${{ secrets.RIGOUR_API_KEY }}',
        '          BASE_REF: ${{ github.base_ref }}',
    ], [
        `          args=(review --base "origin/\${BASE_REF}" --json${enforce ? ' --independent' : ''})`,
        '          if [ -n "$RIGOUR_API_KEY" ]; then',
        '            args+=(--deep --provider "$RIGOUR_PROVIDER")',
        '            [ -n "$RIGOUR_MODEL" ] && args+=(--model-name "$RIGOUR_MODEL")',
        '          fi',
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
