# @rigour-labs/cli

[![npm version](https://img.shields.io/npm/v/@rigour-labs/cli?color=4f46e5&label=cli)](https://www.npmjs.com/package/@rigour-labs/cli)
[![CI](https://img.shields.io/github/actions/workflow/status/rigour-labs/rigour/pipeline.yml?branch=main&label=CI)](https://github.com/rigour-labs/rigour/actions/workflows/pipeline.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-facc15.svg)](https://opensource.org/licenses/MIT)

**Rigour briefs your coding agent before it edits, using your team's own review history.**

```bash
npx @rigour-labs/cli demo
```

The whole loop in about 15 seconds, on a sample project in a temporary folder: an agent briefed with the project's
rules before it writes, a review that catches a made-up package and a signed header a redirect would leak,
`rigour learn` turning the fix into a rule, and that rule flagging the same bug in the next change.

- **Before an edit:** up to three items for the file the agent is about to change: your repository's written rules and lessons from past reviews, and on a repository with no review history yet its past fixes and the files that change with it, each with its source. [Briefing](https://github.com/rigour-labs/rigour/blob/main/docs/BRIEF.md)
- **Before a push:** the change is reviewed against the branch it merges into, with your type check and related tests. Rigour's own checks block only on what they can show is wrong in the change itself. [What Rigour checks](https://github.com/rigour-labs/rigour/blob/main/docs/CHECKS.md)
- **After the merge:** a later fix on the same lines, or a revert, is brought to a person as evidence. The person decides what becomes a lesson; nothing is promoted on its own. [Outcomes](https://github.com/rigour-labs/rigour/blob/main/docs/OUTCOMES.md)
- **In your own database:** team lessons are shared through a PostgreSQL database you run. It holds lessons and decisions, not your code. [Team database](https://github.com/rigour-labs/rigour/blob/main/docs/TEAM_DATABASE.md)

**New in 7.6:** a useful brief on a repository with no review history yet, learned rules that advise until you make them block, and report-only mode that still refuses a real credential at push. [Release notes](https://github.com/rigour-labs/rigour/blob/main/docs/releases/7.6.0.md)

Claude Code is briefed automatically before each file's first edit. Cursor and Codex get the same brief from the MCP
tool `rigour_brief` ([Codex needs a few lines of config](https://github.com/rigour-labs/rigour/blob/main/docs/AGENTS.md#codex)).
Git's pre-push hook covers every agent and your terminal. MIT licensed.

## Try it on your repository

With Node 22.13 or later, in a git repository. First, the brief an agent would get before changing a file:

```bash
npx @rigour-labs/cli brief "Add retries to the webhook sender" --files src/webhooks/send.ts
```

Then a branch you are working on, against the branch it will merge into:

```bash
git symbolic-ref --short refs/remotes/origin/HEAD    # your default branch, for example origin/main
npx @rigour-labs/cli review --base origin/main
```

Use what the first line prints in place of `origin/main`; with no remote, the local branch name (`--base main`).
Neither command needs a model key or changes your code; they keep their state in Rigour's own folder.

## Set it up

```bash
npm install -g @rigour-labs/cli     # or: brew install rigour-labs/tap/rigour
rigour setup --report-only          # personal: nothing in your working tree; reports, blocks only a real credential
rigour setup --block                # when you trust what it reports
rigour setup --team                 # or commit it, so everyone who clones gets the same
```

| Moment | What runs | On a problem |
| --- | --- | --- |
| Before an agent's first edit of a file | The brief for that file (Claude Code) | The agent is told before it writes |
| After every edit | Fast checks on the file the agent changed | The agent sees it at once |
| Before the agent says "done" | The whole branch against main | The agent keeps working, at most three times |
| Before `git push` | The same, plus your own formatter, linter, type check and related tests | The push is refused, one line per problem |

Hooks are written for Claude Code, Cursor, Cline and Windsurf
([which moments each gets](https://github.com/rigour-labs/rigour/blob/main/docs/AGENTS.md)); git's own pre-push hook
covers Codex and every other tool. The checks run on your machine without a model key.

## The commands you will use

| Command | What it does |
| --- | --- |
| `rigour demo` | The whole loop on a sample project, in a temporary folder |
| `rigour setup` | Connects Rigour to your agents and git, and checks it works |
| `rigour brief` | What an agent is told before a task: rules, lessons, build commands, past fixes, each cited |
| `rigour review` | Reviews your change: uncommitted work, or a branch with `--base <branch>` |
| `rigour learn <commit>` | Turns a fix into a rule that flags the same bug next time (it advises; `--block` to block) |
| `rigour learn-reviews` | Reads your merged pull requests' review comments as candidate lessons ([solo path](https://github.com/rigour-labs/rigour/blob/main/docs/LESSONS.md)) |
| `rigour dismiss <key> --reason "…"` | Records that a finding is not a bug, so it stops blocking here |
| `rigour studio` | A local page: what Rigour stopped, what your agents learned, the reviewer's verdict |
| `rigour doctor` | What is working, what is not, and how to fix it |
| `rigour uninstall` | Takes out exactly what Rigour put in |

`rigour help --all` lists everything else, experimental commands such as
[`rigour firewall`](https://github.com/rigour-labs/rigour/blob/main/docs/FIREWALL.md) included.

## Documentation

| | |
| --- | --- |
| [Get started](https://github.com/rigour-labs/rigour/blob/main/docs/QUICK_START.md) | The demo, a brief, a review, then setup |
| [Learn from your own reviews](https://github.com/rigour-labs/rigour/blob/main/docs/LESSONS.md) | Review comments and fixes become lessons, for one person |
| [During development](https://github.com/rigour-labs/rigour/blob/main/docs/DEVELOPMENT.md) | What runs while you work, and what to do with a finding |
| [Team setup](https://github.com/rigour-labs/rigour/blob/main/docs/TEAM_SETUP.md) | One setup for everyone on a repository |
| [Pull requests and CI](https://github.com/rigour-labs/rigour/blob/main/docs/CI.md) | Review every pull request, or make it a required check |
| [Configuration](https://github.com/rigour-labs/rigour/blob/main/docs/CONFIGURATION.md) | What teams change, and every setting |
| [Security and network use](https://github.com/rigour-labs/rigour/blob/main/docs/SECURITY.md) | Every network call, and how to turn each off |
| [All documentation](https://github.com/rigour-labs/rigour/blob/main/docs/README.md) | |

MIT © [Rigour Labs](https://github.com/rigour-labs)
