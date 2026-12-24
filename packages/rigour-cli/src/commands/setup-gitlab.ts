/**
 * `rigour setup --gitlab`: write the merge request review into .gitlab/rigour.yml, and include it from .gitlab-ci.yml
 * (docs/GITLAB.md). A .gitlab-ci.yml that is already there is the team's: setup says what to add and changes nothing.
 *
 * Two jobs, because the judge reads text and code a merge request's author wrote, which may try to steer it: the review
 * never holds the token that can write to the project, and the job that holds it reads only the report. GitLab gives
 * a job every project variable, so the token is one scoped to the `rigour` environment, which only that job names.
 */
import chalk from 'chalk';
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { getCliVersion } from '../utils/cli-version.js';
import { CLAUDE_CODE_VERSION, NPM_PUBLIC } from './github-workflow-steps.js';
import { EXACT_VERSION, reviewerLogins, type WorkflowReviewer } from './github-workflows.js';
import { reviewerFor } from './setup-github.js';

export interface SetupGitlabOptions { rigourVersion?: string; enforce?: boolean; reviewer?: string; force?: boolean }
interface GitlabOptions { version: string; enforce: boolean; reviewer: WorkflowReviewer | undefined }

const JOBS = '.gitlab/rigour.yml';
const PIPELINE = '.gitlab-ci.yml';
const REPORT = 'rigour-review.json';
const MERGE_REQUEST = '$CI_PIPELINE_SOURCE == "merge_request_event"';

/** One package outside the checkout, from the public registry, its signatures verified and no install script run. */
function install(name: string, spec: string): string[] {
    const flags = `--prefix "$${name}" ${NPM_PUBLIC}`;
    return [
        `${name}=$(mktemp -d)`,
        `(cd "$${name}" && npm install ${flags} --ignore-scripts --no-audit --no-fund "${spec}" && npm audit signatures ${flags})`,
    ];
}

const INSTALL_RIGOUR = install('rigour', '@rigour-labs/cli@$RIGOUR_VERSION');
const RIGOUR = 'node "$rigour/node_modules/@rigour-labs/cli/dist/bin.js"';

/** The model's part of the review: the full reviewer when its login is set, else one pass when a provider key is. */
function model(reviewer: WorkflowReviewer | undefined): string[] {
    if (!reviewer) return ['if [ -n "${RIGOUR_API_KEY:-}" ]; then args+=(--deep --provider "${RIGOUR_PROVIDER:-claude}"); fi'];
    const logins = reviewerLogins(reviewer);
    const claude = reviewer.judge !== 'claude' ? [] : [
        ...install('claude', `@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`),
        // Its install script only links the platform's binary, which this names directly.
        'mkdir "$claude/bin"',
        'ln -s "$claude/node_modules/@anthropic-ai/claude-code-linux-$(node -p process.arch)/claude" "$claude/bin/claude"',
        'export PATH="$claude/bin:$PATH"',
    ];
    return [
        // An empty variable is still a login to a CLI: unset, it falls to the one that is set.
        `for v in ${logins.join(' ')}; do [ -n "\${!v:-}" ] || unset -v "$v"; done`,
        `if [ -n "${logins.map(name => `\${${name}:-}`).join('')}" ]; then`,
        ...claude.map(line => `  ${line}`),
        '  args+=(--reviewer --blind) # the reviewer reads pull requests from GitHub only',
        `else echo "No ${logins.join(' or ')} in this pipeline (a fork gets none): the reviewer did not run."; fi`,
    ];
}

/** Prints what was found, for a pipeline that may not comment, and fails without a verdict or, enforcing, on any but PASS. */
const VERDICT = [
    'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));',
    'if (!r.status) { console.error(JSON.stringify(r)); process.exit(1); }',
    'console.log("Rigour review: " + r.status);',
    'for (const f of [...(r.failures || []), ...((r.reviewer || {}).items || [])]) console.log("- " + f.file + ":" + f.line + " " + (f.message || f.issue));',
    'if (process.argv[2] && r.status !== "PASS") process.exit(1);',
].join(' ');

function reviewScript(o: GitlabOptions): string[] {
    const branch = '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME';
    return [
        'set -euo pipefail',
        'unset -v RIGOUR_GITLAB_TOKEN # only rigour-post needs it: scope it to the rigour environment',
        ...INSTALL_RIGOUR,
        '# A merged results pipeline checks out a merge with the target branch, whose lines are not the merge request\'s.',
        'if [ -n "${CI_MERGE_REQUEST_SOURCE_BRANCH_SHA:-}" ]; then git checkout --quiet --detach "$CI_MERGE_REQUEST_SOURCE_BRANCH_SHA"; fi',
        "# A fork's own copy of the target branch may be old: read the one the merge request is into.",
        'from=origin; [ "$CI_MERGE_REQUEST_PROJECT_ID" = "$CI_PROJECT_ID" ] || from="$CI_MERGE_REQUEST_PROJECT_URL.git"',
        `git fetch --quiet "$from" "+refs/heads/${branch}:refs/remotes/origin/${branch}"`,
        `args=(review --base "origin/${branch}" --json${o.enforce ? ' --independent' : ''})`,
        ...model(o.reviewer),
        'code=0',
        `${RIGOUR} "\${args[@]}" > "$rigour/${REPORT}" || code=$?`,
        'echo "rigour review exited $code"',
        `cp "$rigour/${REPORT}" ${REPORT}`,
        `node -e '${VERDICT}' ${REPORT}${o.enforce ? ' enforce' : ''}`,
    ];
}

const POST_SCRIPT = [
    'set -euo pipefail',
    'if [ -z "${RIGOUR_GITLAB_TOKEN:-}" ]; then echo "No RIGOUR_GITLAB_TOKEN in this pipeline (a fork gets none): the findings are in the log of rigour-review."; exit 0; fi',
    ...INSTALL_RIGOUR,
    `${RIGOUR} review-post --report ${REPORT} --max-comments 2`,
];

const block = (lines: string[]) => [`${lines.join('\n')}\n`];

/** The two jobs, as the file `rigour setup --gitlab` writes. */
function gitlabJobs(o: GitlabOptions): string {
    if (!EXACT_VERSION.test(o.version)) throw new Error(`"${o.version}" is not an exact version (X.Y.Z): pin the release you tested, never latest`);
    const shared = { image: 'node:22', stage: 'test', interruptible: true };
    const jobs = {
        'rigour-review': {
            ...shared, rules: [{ if: MERGE_REQUEST }], needs: [], timeout: o.reviewer ? '60 minutes' : '30 minutes',
            variables: { GIT_DEPTH: '0', RIGOUR_VERSION: o.version },
            script: block(reviewScript(o)),
            artifacts: { when: 'always', paths: [REPORT], expire_in: '1 week' },
        },
        'rigour-post': {
            // It posts after a review that failed the pipeline too, so the merge request shows why.
            ...shared, rules: [{ if: MERGE_REQUEST, when: 'always' }], needs: ['rigour-review'], timeout: '10 minutes',
            environment: { name: 'rigour', action: 'access' },
            variables: { GIT_STRATEGY: 'none', RIGOUR_VERSION: o.version },
            script: block(POST_SCRIPT),
        },
    };
    return [
        '# rigour:gitlab',
        `# Written by \`rigour setup --gitlab\` for @rigour-labs/cli ${o.version} (docs/GITLAB.md).`,
        '# Reviews each merge request, then posts what it found. RIGOUR_VERSION is pinned: change it on purpose.',
        '# RIGOUR_GITLAB_TOKEN: a project access token with the api scope, a masked variable scoped to the rigour environment.',
        '# Whoever can edit this pipeline in a branch can read that token and the model key: docs/GITLAB.md says how to keep it out of reach.',
        `# A model runs only with ${(o.reviewer ? reviewerLogins(o.reviewer) : ['RIGOUR_API_KEY']).join(' or ')} set.`,
        yaml.stringify(jobs, { lineWidth: 0 }),
    ].join('\n');
}

const NEW_PIPELINE = [
    'include:',
    `  - local: ${JOBS}`,
    '',
    '# GitLab counts this rule only here, not in an included file.',
    'workflow:',
    '  rules:',
    `    - if: ${MERGE_REQUEST}`,
    '',
].join('\n');

export function setupGitlabCommand(cwd: string, options: SetupGitlabOptions = {}): number {
    let jobs: string;
    try {
        jobs = gitlabJobs({ version: options.rigourVersion ?? getCliVersion(), enforce: !!options.enforce, reviewer: reviewerFor(cwd, options.reviewer) });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(chalk.red(`${message}.${/exact version/.test(message) ? ' Name one with --rigour-version.' : ''}`));
        return 2;
    }
    const file = path.join(cwd, JOBS);
    if (fs.existsSync(file) && !options.force) {
        console.log(chalk.yellow(`• Kept ${JOBS}: it is already there (--force replaces it)`));
    } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, jobs);
        console.log(chalk.green(`✔ Wrote ${JOBS}`));
    }
    include(path.join(cwd, PIPELINE));
    console.log(chalk.dim('  Then add RIGOUR_GITLAB_TOKEN in Settings > CI/CD > Variables, scoped to the rigour environment. Anyone who can push a branch can change this pipeline and read it: to stop that, keep these two files in a project only maintainers can write to (docs/GITLAB.md).'));
    return 0;
}

/** Includes the jobs from a new .gitlab-ci.yml, or says what the team's own one still needs. */
function include(file: string): void {
    if (!fs.existsSync(file)) {
        fs.writeFileSync(file, NEW_PIPELINE);
        console.log(chalk.green(`✔ Wrote ${PIPELINE}`));
        return;
    }
    const text = fs.readFileSync(file, 'utf8');
    const missing = [
        ...(text.includes(JOBS) ? [] : ['include:', `  - local: ${JOBS}`]),
        // The last three keep one pipeline a push: the merge request's once there is one, the branch's until then.
        ...(text.includes('merge_request_event') ? [] : [
            'workflow:', '  rules:', `    - if: ${MERGE_REQUEST}`,
            '    - if: $CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS', '      when: never', '    - if: $CI_COMMIT_BRANCH || $CI_COMMIT_TAG',
        ]),
    ];
    if (!missing.length) return;
    console.log(chalk.yellow(`• ${PIPELINE} is yours and was not changed. Add to it (merged with the include or workflow it already has):`));
    for (const line of missing) console.log(`    ${line}`);
}
