# @rigour-labs/mcp

[![npm version](https://img.shields.io/npm/v/@rigour-labs/mcp?color=4f46e5)](https://www.npmjs.com/package/@rigour-labs/mcp)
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

## This package

Rigour's MCP server. It gives a coding agent tools to review its own change before it says it is done, to
check for an existing helper before writing a new one, and to recall what the repository and the team have
learned. It runs on your machine over stdio and works with Claude Code, Cursor, Codex and other MCP clients.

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

For Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.rigour]
command = "npx"
args = ["-y", "@rigour-labs/mcp@<version>"]
startup_timeout_sec = 30   # the first start downloads the package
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
