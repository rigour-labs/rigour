/**
 * The two learning workflows `rigour setup --github` writes (github-workflows.ts): learning when a pull request
 * merges, and the nightly outcomes sweep. Both run only on the default branch: learning on the push a merge makes
 * (never a `pull_request` event, whose cache scope the pull request's own runs can write), so the cache they share is
 * one only the default branch writes, and the team database sync never runs in a pull request's context. What the team
 * then knows is left for the review job as an artifact (shareLessons), so that job never needs the database. They share
 * one concurrency group that never cancels: two runs restoring and saving the same cache at once would lose one's work.
 */
import { DEFAULT_BRANCH_ONLY, RIGOUR_CLI, SCHEDULED_OR_DEFAULT_BRANCH, installRigour, restoreLearning, rigourStep, saveLearning, setupSteps, shareLessons, teamSyncStep } from './github-workflow-steps.js';

type Header = (about: string[]) => string[];

function learnEnv(version: string): string[] {
    return [
        '    env:',
        `      RIGOUR_VERSION: '${version}' # PIN: change it on purpose`,
        '      GH_TOKEN: ${{ github.token }} # read pull requests, their reviews and check runs',
    ];
}

/** One queue for both workflows: each restores the cache the last one saved. */
const CONCURRENCY = [
    'concurrency:',
    '  group: rigour-learning',
    '  cancel-in-progress: false',
];

const PERMISSIONS = [
    'permissions:',
    '  contents: read # the default branch and its history',
    "  pull-requests: read # merged pull requests' reviews and comments",
    '  checks: read # CI on each merge commit (outcomes)',
];

/**
 * A push to the default branch only, so a push to any other branch starts no run; and by hand, to learn again. The
 * job's condition still holds for both: a default branch renamed after setup never learns on another branch.
 * `defaultBranch` is a plain branch name (github-default-branch.ts), quoted so YAML reads it as a string.
 */
function learnTriggers(defaultBranch: string): string[] {
    return ['  push:', `    branches: ['${defaultBranch}']`, '  workflow_dispatch:'];
}

export function learnWorkflow(version: string, header: Header, defaultBranch: string): string {
    return [
        ...header([
            'On each push to the default branch (or by hand): learn from the reviews of the pull requests it merged',
            '(rigour learn-reviews --pr N) and record what happened after them (rigour outcomes --pr N), then sync',
            'with the team database when one is configured. It runs the default branch\'s code, never a pull request\'s.',
        ]),
        'name: Rigour learn',
        'on:',
        ...learnTriggers(defaultBranch),
        '',
        ...PERMISSIONS,
        '',
        ...CONCURRENCY,
        '',
        'jobs:',
        '  learn:',
        `    if: ${DEFAULT_BRANCH_ONLY}`,
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 20',
        ...learnEnv(version),
        '    steps:',
        ...setupSteps(),
        ...installRigour(),
        ...restoreLearning(),
        ...rigourStep('Learn from the pull requests this push merged', [], [
            '          prs=$(gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls" --jq \'.[] | select(.merged_at != null) | .number\')',
            '          if [ -z "$prs" ]; then',
            '            echo "::notice::No merged pull request brought ${GITHUB_SHA} to this branch: nothing to learn."',
            '            exit 0',
            '          fi',
            '          for pr in $prs; do',
            `            ${RIGOUR_CLI} learn-reviews --pr "$pr"`,
            `            ${RIGOUR_CLI} outcomes --pr "$pr" --outcomes`,
            '          done',
        ]),
        ...teamSyncStep(),
        ...saveLearning(),
        ...shareLessons(),
        '',
    ].join('\n');
}

export function outcomesWorkflow(version: string, header: Header): string {
    return [
        ...header([
            'Nightly: what happened after recent pull requests merged (rigour outcomes), and their reviews learned again.',
            'Like the learn workflow it runs on the default branch only, and keeps what it learned in the cache they share.',
        ]),
        'name: Rigour outcomes',
        'on:',
        '  schedule:',
        "    - cron: '17 3 * * *'",
        '  workflow_dispatch:',
        '',
        ...PERMISSIONS,
        '',
        ...CONCURRENCY,
        '',
        'jobs:',
        '  sweep:',
        `    if: ${SCHEDULED_OR_DEFAULT_BRANCH}`,
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 30',
        ...learnEnv(version),
        '    steps:',
        ...setupSteps(),
        ...installRigour(),
        ...restoreLearning(),
        ...rigourStep('Sweep outcomes and reviews', [], [
            `          ${RIGOUR_CLI} learn-reviews --limit 50`,
            `          ${RIGOUR_CLI} outcomes --last 50 --outcomes`,
        ]),
        ...teamSyncStep(),
        ...saveLearning(),
        ...shareLessons(),
        '',
    ].join('\n');
}
