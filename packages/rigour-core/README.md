# @rigour-labs/core

[![npm version](https://img.shields.io/npm/v/@rigour-labs/core?color=4f46e5)](https://www.npmjs.com/package/@rigour-labs/core)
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
