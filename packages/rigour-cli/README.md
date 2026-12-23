<p align="center">
  <img src="https://raw.githubusercontent.com/rigour-labs/rigour/main/docs/assets/banner.svg" alt="Rigour. Your team fixed it once. Rigour remembers, and warns the next change before it repeats it." width="100%">
</p>

[![npm version](https://img.shields.io/npm/v/@rigour-labs/cli?label=npm&color=06b6d4)](https://www.npmjs.com/package/@rigour-labs/cli)
[![CI](https://img.shields.io/github/actions/workflow/status/rigour-labs/rigour/pipeline.yml?branch=main&label=CI)](https://github.com/rigour-labs/rigour/actions/workflows/pipeline.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f172a.svg)](https://opensource.org/licenses/MIT)

## Why Rigour

Every team has fixed the same bug twice. The first fix happened months ago, and the reason for it is buried in a
closed pull request. Nobody remembers it, and a coding agent never knew it in the first place.

**Rigour briefs your coding agent before it edits, using your team's own review history.** It reads your fixes,
your reviews and your team's written rules, and tells you or your agent what matters before the same mistake is
made again.

<p align="center">
  <img src="https://raw.githubusercontent.com/rigour-labs/rigour/main/docs/assets/before-after.svg" alt="A real case from Vite. Without Rigour, one call was fixed in June 2026 and two other calls with the same bug were fixed five months later. With Rigour, learning the June fix points at the two other calls, so all three can be fixed together." width="100%">
</p>

## Try it in 15 seconds

Nothing to set up. You need Node.js 22.13 or later.

```bash
npx @rigour-labs/cli demo
```

It runs on a small sample project in a temporary folder: an agent briefed before it writes, a review that catches a
mistake, the fix turned into a lesson, and that lesson catching the same mistake in the next change.

## Use it on your own code

Run these in any Git repository. None of them needs an AI model or an API key, and none edits your source files.

```bash
# 1. What an agent should know before it edits these files
npx @rigour-labs/cli brief "Add retries to the webhook sender" --files src/webhooks/send.ts

# 2. Check your branch before you push (use your own default branch)
npx @rigour-labs/cli review --base origin/main

# 3. Turn a past fix into a lesson, and see other code with the same mistake
npx @rigour-labs/cli learn <fix-commit>
```

Lessons are advice by default: they never block until you say so. [Full getting-started guide](https://github.com/rigour-labs/rigour/blob/main/docs/QUICK_START.md)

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
| `rigour allow <setting>` | Lets this checkout go by a looser `rigour.yml` setting: [only a person can](https://github.com/rigour-labs/rigour/blob/main/docs/PERSON_DECISIONS.md) |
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
