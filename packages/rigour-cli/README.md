# @rigour-labs/cli

[![npm version](https://img.shields.io/npm/v/@rigour-labs/cli?color=4f46e5&label=cli)](https://www.npmjs.com/package/@rigour-labs/cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-facc15.svg)](https://opensource.org/licenses/MIT)

**Rigour briefs your coding agent before it edits, using your team's own review history.**

- **Before an edit:** up to three items for the file the agent is about to change: your repository's written rules and lessons from past reviews, each with its source. [Briefing](https://github.com/rigour-labs/rigour/blob/main/docs/BRIEF.md)
- **After the merge:** a later fix on the same lines, or a revert, is brought to a person as evidence. The person decides what becomes a lesson; nothing is promoted on its own. [Outcomes](https://github.com/rigour-labs/rigour/blob/main/docs/OUTCOMES.md)
- **In your own database:** team lessons are shared through a PostgreSQL database you run. It holds lessons and decisions, not your code. [Team database](https://github.com/rigour-labs/rigour/blob/main/docs/TEAM_DATABASE.md)

```bash
npx @rigour-labs/cli review --base origin/main
```

**New in 7.3:** review every pull request in GitHub Actions on your own runners. `rigour setup --github --open-pr` writes the workflows and opens a pull request with them. [Pull requests and CI](https://github.com/rigour-labs/rigour/blob/main/docs/CI.md)

Works with Claude Code, Cursor and Codex. MIT licensed.

## What it does while your agent works

Rigour also checks the work after every edit, before the agent says it is done and before every push, and blocks
only on what it can show is wrong in the change itself. Hooks are written for Claude Code, Cursor, Cline and Windsurf
([which moments each gets](https://github.com/rigour-labs/rigour/blob/main/docs/AGENTS.md)); git's own pre-push hook
covers Codex and every other tool. The checks run on your machine without a model key.

## Try it, changing nothing

On a branch with work on it (Node 22.13 or later):

```bash
npx @rigour-labs/cli review --base origin/main
```

## Set it up

```bash
npm install -g @rigour-labs/cli     # or: brew install rigour-labs/tap/rigour
rigour setup                        # personal: nothing in your working tree
rigour setup --team                 # or commit it, so everyone who clones gets the same
```

| Moment | What runs | On a problem |
| --- | --- | --- |
| After every edit | Fast checks on the file the agent changed | The agent sees it at once |
| Before the agent says "done" | The whole branch against main | The agent keeps working, at most three times |
| Before `git push` | The same, plus your own formatter, linter, type check and related tests | The push is refused, one line per problem |

## The commands you will use

| Command | What it does |
| --- | --- |
| `rigour setup` | Connects Rigour to your agents and git, and checks it works |
| `rigour review` | Reviews your change: uncommitted work, or a branch with `--base origin/main` |
| `rigour dismiss <key> --reason "…"` | Records that a finding is not a bug, so it never comes back |
| `rigour studio` | A local page: what Rigour stopped, what your agents learned, the reviewer's verdict |
| `rigour doctor` | What is working, what is not, and how to fix it |
| `rigour uninstall` | Takes out exactly what Rigour put in |

`rigour help --all` lists everything else.

## Approve exact sensitive files for an agent session

From the root of the agent's worktree, issue a short-lived grant from the operator's terminal.

```bash
RIGOUR_SCOPE_SESSION_KEY="$(rigour firewall scope-grant --agent release-session \
  --paths .github/workflows/sca.yml .github/dependabot.yml --ttl 600)"
export RIGOUR_SCOPE_SESSION_KEY
export RIGOUR_AGENT_ID=release-session
```

Pass these variables to that session's Rigour MCP server and edit hooks. Keep the key out of prompts and logs.
The agent registers the exact paths through `rigour_agent_register` with the same agent ID. If the worktree has
an `operator-scopes.json` allowlist, the claim must also satisfy it. Quality and secret checks still run for
approved edits. Run `rigour firewall scope-revoke` from the same worktree with the key set to end approval early.

For an approval host, run `rigour firewall scope-grant --json` with the approved agent ID and exact paths
after the human approves the task. Run it with the approved worktree root as the subprocess working directory.
Read `sessionKey` from stdout and set `RIGOUR_SCOPE_SESSION_KEY` and `RIGOUR_AGENT_ID` only in the approved
session's Rigour processes. To withdraw that approval, run `rigour firewall scope-revoke --json` in the same
worktree with the same key in the environment. The command returns `{"revoked":true}` on success.

Rigour stores grants in its user control directory outside the worktree. The host must keep that directory and the
operator's terminal outside the agent's write access and keep each session's environment private. Local edit hooks
report scope violations after the edit. Use host filesystem controls if the edit itself must be prevented.

## Documentation

| | |
| --- | --- |
| [Get started](https://github.com/rigour-labs/rigour/blob/main/docs/QUICK_START.md) | Try it on a branch, then set it up |
| [During development](https://github.com/rigour-labs/rigour/blob/main/docs/DEVELOPMENT.md) | What runs while you work, and what to do with a finding |
| [Team setup](https://github.com/rigour-labs/rigour/blob/main/docs/TEAM_SETUP.md) | One setup for everyone on a repository |
| [Pull requests and CI](https://github.com/rigour-labs/rigour/blob/main/docs/CI.md) | Review every pull request, or make it a required check |
| [Configuration](https://github.com/rigour-labs/rigour/blob/main/docs/CONFIGURATION.md) | What teams change, and every setting |
| [Security and network use](https://github.com/rigour-labs/rigour/blob/main/docs/SECURITY.md) | Every network call, and how to turn each off |
| [All documentation](https://github.com/rigour-labs/rigour/blob/main/docs/README.md) | |

MIT © [Rigour Labs](https://github.com/rigour-labs)
