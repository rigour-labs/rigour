/**
 * The workflow behind a `/rigour review` comment (github-workflows.ts), for a fresh review of the same commit.
 *
 * A comment starts a workflow of the default branch with its secrets, on a pull request from a fork too. So this one
 * reviews nothing: it asks GitHub whether the person may write to the repository, and runs the last push's review
 * again, in the context that run already had (a fork's still gets no secrets and a read-only token). It checks nothing
 * out, installs nothing, holds no login of a model, and no word of the comment reaches a command.
 */
import path from 'path';

export function requestWorkflow(header: (about: string[]) => string[], reviewFile: string): string {
    return [
        ...header([
            'A comment that starts with "/rigour review", by someone who may write here, runs the pull request\'s review',
            'again, whole. It only starts that run: nothing of the pull request, or of the comment, is read here.',
        ]),
        'name: Rigour review on request',
        'on:',
        '  issue_comment:',
        '    types: [created]',
        '',
        'permissions:',
        '  actions: write # run the review again',
        '  pull-requests: write # find its last commit, and react to the comment',
        '',
        'concurrency:',
        '  group: rigour-request-${{ github.event.issue.number }}',
        '  cancel-in-progress: false',
        '',
        'jobs:',
        '  request:',
        "    if: ${{ github.event.issue.pull_request && github.event.comment.user.type != 'Bot' && startsWith(github.event.comment.body, '/rigour review') }}",
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 5',
        '    steps:',
        '      - name: Run the review again',
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        '          PR: ${{ github.event.issue.number }}',
        '          COMMENT: ${{ github.event.comment.id }}',
        '          ASKED_BY: ${{ github.event.comment.user.login }}',
        '        run: |',
        '          api="repos/$GITHUB_REPOSITORY"',
        '          react() { gh api --silent -X POST "$api/issues/comments/$COMMENT/reactions" -f content="$1" || true; }',
        "          permission=$(gh api \"$api/collaborators/$ASKED_BY/permission\" --jq .permission)",
        '          case "$permission" in',
        '            admin|write) ;;',
        '            *) echo "::notice::Only someone who may write to this repository can ask for a review."; exit 0 ;;',
        '          esac',
        "          head=$(gh api \"$api/pulls/$PR\" --jq 'select(.state == \"open\") | .head.sha')",
        '          if [ -z "$head" ]; then echo "::notice::The pull request is closed."; exit 0; fi',
        `          last=$(gh api "$api/actions/workflows/${path.posix.basename(reviewFile)}/runs?event=pull_request&head_sha=$head&per_page=20" \\`,
        "            --jq \"[.workflow_runs[] | select((.pull_requests | length) == 0 or any(.pull_requests[]; .number == $PR))][0] // empty | \\\"\\(.id) \\(.status)\\\"\")",
        '          if [ -z "$last" ]; then react confused; echo "::warning::No review has run on $head: push again, or check that the review workflow is on."; exit 1; fi',
        '          if [ "${last#* }" != completed ]; then react eyes; echo "A review of $head is already running."; exit 0; fi',
        '          gh api --silent -X POST "$api/actions/runs/${last% *}/rerun"',
        '          react eyes',
        '          echo "Reviewing $head again (run ${last% *})."',
        '',
    ].join('\n');
}
