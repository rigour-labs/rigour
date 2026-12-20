# @rigour-labs/mcp

[![npm version](https://img.shields.io/npm/v/@rigour-labs/mcp?color=4f46e5)](https://www.npmjs.com/package/@rigour-labs/mcp)

**Rigour briefs your coding agent before it edits, using your team's own review history.**

- **Before an edit:** up to three items for the file the agent is about to change: your repository's written rules and lessons from past reviews, and on a repository with no review history yet its past fixes and the files that change with it, each with its source. [Briefing](https://github.com/rigour-labs/rigour/blob/main/docs/BRIEF.md)
- **After the merge:** a later fix on the same lines, or a revert, is brought to a person as evidence. The person decides what becomes a lesson; nothing is promoted on its own. [Outcomes](https://github.com/rigour-labs/rigour/blob/main/docs/OUTCOMES.md)
- **In your own database:** team lessons are shared through a PostgreSQL database you run. It holds lessons and decisions, not your code. [Team database](https://github.com/rigour-labs/rigour/blob/main/docs/TEAM_DATABASE.md)

```bash
npx @rigour-labs/cli review --base origin/main
```

**New in 7.3:** review every pull request in GitHub Actions on your own runners. `rigour setup --github --open-pr` writes the workflows and opens a pull request with them. [Pull requests and CI](https://github.com/rigour-labs/rigour/blob/main/docs/CI.md)

Works with Claude Code, Cursor and Codex. MIT licensed.

## This package

Rigour's MCP server. It gives a coding agent tools to review its own change before it says it is done, to
check for an existing helper before writing a new one, and to recall what the repository and the team have
learned. It runs on your machine over stdio and works with Claude Code, Cursor and other MCP clients.

## Set it up

`rigour setup` (from [@rigour-labs/cli](https://www.npmjs.com/package/@rigour-labs/cli)) registers it for
Claude Code and Cursor, together with the hooks that run Rigour's checks whether or not the agent asks. To
register it by hand:

```bash
claude mcp add --scope user rigour -- npx -y @rigour-labs/mcp@<version>
```

Or, in any client's MCP configuration:

```json
{ "mcpServers": { "rigour": { "command": "npx", "args": ["-y", "@rigour-labs/mcp@<version>"] } } }
```

`<version>` is the version of your Rigour CLI (`rigour --version`), so the tools and the hooks come from one release.

Node 22.13 or later. Each call works in the repository given by its `cwd` argument, else `RIGOUR_CWD`, else
the directory the server started in. A repository with no `rigour.yml` uses Rigour's defaults, and the server says
so once on stderr, naming `npx @rigour-labs/cli setup` (never the unscoped `rigour` package on npm, which belongs to
someone else).

## The tools

| Tool | What it is for |
| --- | --- |
| `rigour_review` | Review the change before calling it done: only findings on changed lines, each with a fix |
| `rigour_review_ack` | Record the agent's verdict on a risky changed function |
| `rigour_reviewer_verdict` | What the reviewer last decided for the branch (read-only) |
| `rigour_check`, `rigour_get_fix_packet` | Run the checks on the whole repository, and get the violations a page at a time. It fails only on what `rigour_review` would block; advice is listed as notes |
| `rigour_index`, `rigour_context_scope`, `rigour_check_pattern` | Find the few files a task needs, and whether a helper already exists |
| `rigour_brief` | The team's briefing for a task before writing: rules, verified lessons, settled points, the repository's build and test commands, and git history for the task's files; at most 10, each cited |
| `rigour_recall`, `rigour_remember` | Recall and store conventions and lessons |

More groups (agent teams, context, telemetry) are listed with `RIGOUR_MCP_TOOLS`. Every tool:
[Coding agents and MCP](https://github.com/rigour-labs/rigour/blob/main/docs/AGENTS.md).

MIT © [Rigour Labs](https://github.com/rigour-labs)
