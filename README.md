# Rigour

[![npm](https://img.shields.io/npm/v/@rigour-labs/cli?label=%40rigour-labs%2Fcli&color=4f46e5)](https://www.npmjs.com/package/@rigour-labs/cli)
[![CI](https://img.shields.io/github/actions/workflow/status/rigour-labs/rigour/pipeline.yml?branch=main&label=CI)](https://github.com/rigour-labs/rigour/actions/workflows/pipeline.yml)
[![License: MIT](https://img.shields.io/github/license/rigour-labs/rigour?color=facc15)](LICENSE)

**Rigour briefs your coding agent before it edits, using your team's own review history.**

<img src="docs/assets/demo.svg" alt="A terminal recording: rigour learn-reviews reads a reviewer's comment on pull request 12 as a candidate, a person promotes it to a lesson, rigour brief shows it for src/jobs/retry.js with its source, the agent edits the file, and rigour review --base origin/main reports nothing to fix." width="100%">

See the whole loop first, with nothing to set up (Node.js 22.13 or later):

```bash
npx @rigour-labs/cli demo
```

In about 15 seconds, on a sample project in a temporary folder, it shows an agent briefed with the project's rules
before it writes, a review that catches a made-up package and a signed header a redirect would leak, `rigour learn`
turning the fix into a rule, and that rule flagging the same bug in the next change.

- **Before an edit:** up to three items for the file the agent is about to change: your repository's written rules and lessons from past reviews, and on a repository with no review history yet its past fixes and the files that change with it, each with its source (`AGENTS.md`, `learned in PR #12`, `git log`). [Briefing](docs/BRIEF.md)
- **Before a push:** after `rigour setup`, git's pre-push hook reviews the change against the branch it merges into and runs your type check and related tests. Rigour's own checks block only on what they can show is wrong in the change itself, such as an import of a package that does not exist. [What Rigour checks](docs/CHECKS.md)
- **After the merge:** a later fix on the same lines, or a revert, is brought to a person as evidence. The person decides what becomes a lesson; nothing is promoted on its own. [Outcomes](docs/OUTCOMES.md)
- **In your own database:** team lessons are shared through a PostgreSQL database you run. It holds lessons and decisions, not your code. [Team database](docs/TEAM_DATABASE.md)

**New in 7.6:** a useful brief on a repository with no review history yet, learned rules that advise until you make them block, and report-only mode that still refuses a real credential at push. [Release notes](docs/releases/7.6.0.md)

Claude Code is briefed automatically before each file's first edit. Cursor and Codex get the same brief when they call
Rigour's MCP tool `rigour_brief`: `rigour setup` registers the server for Cursor, and Codex takes
[a few lines of config](docs/AGENTS.md#codex). Git's pre-push hook covers every agent and your terminal. MIT licensed.

<sub>The recording is the real CLI on a made-up repository. Its one review comment is served by a local stand-in for GitHub's API; every command and every line of output is Rigour's own.</sub>

## Try it on your own repository

In a Git repository, first ask for the brief an agent would get before changing a file:

```bash
npx @rigour-labs/cli brief "Add retries to the webhook sender" --files src/webhooks/send.ts
```

Name your own task and the files it will touch. The brief lists the repository's written rules (`AGENTS.md`,
`CLAUDE.md`, `CONTRIBUTING.md` and the like), how it builds and tests, past fixes on those files and the files that
usually change with them, each with its source. No model or key is needed.

Then review a branch you are working on against the branch it will merge into:

```bash
git symbolic-ref --short refs/remotes/origin/HEAD    # your default branch, for example origin/main
npx @rigour-labs/cli review --base origin/main
```

Put what the first line prints in place of `origin/main` (often `origin/master` or `origin/develop`). If it prints an
error, `git remote show origin` names the remote's `HEAD branch`; with no remote, use the local branch name
(`--base main`). With no `--base`, `rigour review` reviews your uncommitted changes. It shows what needs fixing, where
to look, and which checks ran. [Getting started](docs/QUICK_START.md)

## The story behind it

Say a reviewer catches a retry job that can pick up yesterday’s work again. The fix lands. A month later, someone asks a different coding agent to edit the same job. The reason for that fix is still buried in the old pull request.

With Rigour, the reviewer's comment becomes a candidate lesson, and a maintainer decides to keep it: “Only retry jobs between the start and end of this run.” The next agent to edit that file is told the lesson and the review it came from before it writes. Before anyone pushes, Rigour can also run the repository’s checks on the change. To start on your own repository, [learn from your own reviews](docs/LESSONS.md): `gh auth login`, then `rigour learn-reviews`. For a team sharing lessons, [follow the retry example from review to the next edit](docs/TEAM_WALKTHROUGH.md).

## What changes in your workflow

| When | What you get |
| --- | --- |
| **Starting a task** | Ask for a brief on the files you’ll change. It brings together your repository’s written rules and relevant lessons from earlier reviews, with a source for each. [Briefing](docs/BRIEF.md) |
| **Before a push** | Catch problems while you still have the change open. For example, Rigour can flag an import that doesn’t exist, then run your configured type check and related tests. The same Git hook works when a person, Claude Code, Cursor, or Codex pushes. [During development](docs/DEVELOPMENT.md) |
| **Reviewing a pull request** | See findings on the change in GitHub. If a test that used to check a behavior was skipped or its definition disappeared, the review shows the declaration so you can decide whether the change was intentional. [Pull requests and CI](docs/CI.md) |
| **After review** | Choose which review comments should guide future work. Teams can share approved lessons across clones, and use Studio to see what a particular review recorded. [Team setup](docs/TEAM_SETUP.md) · [Sharing lessons](docs/TEAM_DATABASE.md) |

## Use it with your team

Start on one repository in report-only mode to see what the hooks would flag. (When we replayed 30 recent merged commits from Vite, Astro and SvelteKit on 20 December 2026, the default review of 7.6.0-rc.1 blocked none of them.) Then try a change your team has already reviewed and compare Rigour’s findings with the comments people actually left.

```bash
npm install -g @rigour-labs/cli
rigour setup --report-only
rigour studio
```

Studio opens the local review history and settings. When you want numbers across past reviews, `rigour backtest --last 20` replays merged pull requests and reports both the review points Rigour caught and the changes it would have blocked after a person approved them. [How the backtest is scored](docs/BACKTEST.md).

Rigour is open source under the MIT license. The built-in checks run locally without a model key. You can add a model reviewer using your coding agent’s login or a provider you choose. [Model reviewer and costs](docs/REVIEWER.md) · [Security and network access](docs/SECURITY.md).

[Documentation](docs/README.md) · [Supported agents](docs/AGENTS.md) · [All checks](docs/CHECKS.md) · [Contributing and building from source](CONTRIBUTING.md) · [Discuss Rigour](https://github.com/rigour-labs/rigour/discussions)

Built by [Ashutosh](https://github.com/erashu212) at [Rigour Labs](https://github.com/rigour-labs).
