# Learn from your own reviews

This page is the short path for one person on one repository: no team database, no roles, no CI. It turns what
reviewers already asked for on your pull requests, and the fixes you already made, into lessons your coding agent is
told before it edits. For a team that shares lessons, follow [the team walkthrough](./TEAM_WALKTHROUGH.md) instead.

You need Node 22.13 or later and a clone whose `origin` is the repository on GitHub. Install the CLI
(`npm install -g @rigour-labs/cli`) or put `npx @rigour-labs/cli` in place of `rigour` below.

## From review comments

### 1. Give Rigour read access to GitHub

```bash
gh auth login
```

Rigour reads merged pull requests and their review comments with your `gh` login, or with `GITHUB_TOKEN` (or
`GH_TOKEN`) when one is set. Read access to the repository is enough; nothing is posted. Without either,
`rigour learn-reviews` stops with `Set GITHUB_TOKEN or sign in with gh auth login`.

### 2. Read past reviews

```bash
rigour learn-reviews --limit 20
```

This reads the review comments on the 20 most recently merged pull requests (100 without `--limit`) and keeps each
thing a reviewer asked for as a **candidate**. A candidate is not served to agents yet. Praise and status reports are
skipped, and points only review bots raised are hidden unless you add `--include-bots`. `--pr <n>` reads one pull
request, open or merged.

### 3. Decide what becomes a lesson

```bash
rigour learn-reviews --list
rigour learn-reviews --promote <id> --why "a retry once re-ran a week of jobs"
```

`--list` shows the candidates and lessons so far, each with the id the other commands take. `--promote` makes a
candidate a lesson, recorded as your decision: it asks at your terminal, and refuses an agent
([What only a person decides](./PERSON_DECISIONS.md)). The other decisions:

| Command | Use it when |
| --- | --- |
| `--reject <id>` | You decided against it; the reviewer is told so |
| `--not-a-rule <id>` | It was about that one pull request, not a practice |
| `--scope <id> --to folder` (or `repo`) | The lesson holds beyond the file it was written on |
| `--scope <id> --to src/orders` (or `"src/orders/**/*.ts"`) | The lesson is for those files, wherever it was learned |
| `--use-wording <id> --as "…"` | The comment does not say the practice well: say it in your own words |
| `--take-back <id>` | You change your mind; it becomes a candidate again |

`rigour studio` shows the same list, with a button for each decision.

### 4. See what your agent will be told

```bash
rigour brief --files src/jobs/retry.ts
```

Use a file the lesson was written on. The lesson appears with its source, for example `(learned in PR #12)`. After
`rigour setup`, Claude Code is told it before its first edit of that file; Cursor and Codex get it when they call the
`rigour_brief` tool ([Coding agents and MCP](./AGENTS.md)).

Candidates and lessons are kept on this machine for every worktree of the repository, so a fresh clone starts with none:
run `rigour learn-reviews` there too. Where they are kept and how they are shared: [The reviewer](./REVIEWER.md#how-it-learns).

## From a reply to Rigour's own comment

When Rigour comments on a line of your pull request and is wrong, say so in that thread:

```
/rigour not a bug because the caller holds the order lock
```

The next `rigour learn-reviews` keeps the finding with your reason as a candidate. It is settled once someone with
write access, other than the pull request's author, replies `/rigour approve` there, or you decide yourself with
`rigour learn-reviews --reject <id>`; later reviews are then told not to raise it again. Who may do what, and what is
ignored: [The reviewer](./REVIEWER.md#how-it-learns).

## From a fix commit, no GitHub needed

When you fix a bug, `rigour learn` can turn the fix into a rule that flags the same mistake in later changes:

```bash
rigour learn <fix commit>          # for example: rigour learn HEAD
```

A rule is kept only if it fires on the code before the fix, is silent on the fixed code, and fires on at most three
other places in the code today (listed for you to check). It applies to the package the fix was in (`--within .` for
the whole repository). Learned rules advise: the review lists them under "From a past fix here, never blocks".
`rigour learn <commit> --block` saves them as blocking. They are saved under `.rigour/rules/`; commit them to share
them. `rigour demo` shows this step on a sample project.

What learned rules can and cannot match: [Semantic rules](./CHECKS.md#semantic-rules).
