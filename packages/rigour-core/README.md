# @rigour-labs/core

[![npm version](https://img.shields.io/npm/v/@rigour-labs/core?color=4f46e5)](https://www.npmjs.com/package/@rigour-labs/core)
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

The engine behind [Rigour](https://github.com/rigour-labs/rigour): the checks, the review of a change, the briefing, the
reviewer that runs coding agents' own CLIs as judges, model review, local learning and the team database.

Most people want the command, [@rigour-labs/cli](https://www.npmjs.com/package/@rigour-labs/cli), or the MCP
server, [@rigour-labs/mcp](https://www.npmjs.com/package/@rigour-labs/mcp). This package is for building on
the engine.

```bash
npm install @rigour-labs/core
```

```ts
import { ConfigSchema, reviewChange } from '@rigour-labs/core';

const config = ConfigSchema.parse({});   // or the parsed rigour.yml
const result = await reviewChange({ cwd: process.cwd(), config, source: { mode: 'working' } });
console.log(result.status, result.findings);
```

What each check finds and whether it blocks: [What Rigour checks](https://github.com/rigour-labs/rigour/blob/main/docs/CHECKS.md). Every setting:
[Configuration reference](https://github.com/rigour-labs/rigour/blob/main/docs/CONFIG_REFERENCE.md). Node 22.13 or later.

MIT © [Rigour Labs](https://github.com/rigour-labs)
