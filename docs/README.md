# Rigour documentation

Rigour briefs your coding agent before it edits, using your team's own review history: the repository's written
rules, lessons people confirmed from past reviews, and on a new repository its build commands, past fixes and the files
that change together. It then reviews the change after every edit, before the agent says it is done, before a push and
on every pull request, blocking only on what it can show is wrong in the change itself.

To see it all in about 15 seconds, run `npx @rigour-labs/cli demo`.

## Start here

| If you want to | Read |
| --- | --- |
| See the demo, brief and review your own branch, then set it up for yourself | [Get started](./QUICK_START.md) |
| Turn your own review comments and fixes into lessons, on your own | [Learn from your own reviews](./LESSONS.md) |
| Know what happens while you and your agent work, and what to do with a finding | [During development](./DEVELOPMENT.md) |
| Give everyone on a repository the same setup | [Team setup](./TEAM_SETUP.md) |
| Review every pull request, or make it a required check | [Pull requests and CI](./CI.md) |
| Review merge requests on GitLab | [GitLab](./GITLAB.md) |
| Change what Rigour checks | [Configuration](./CONFIGURATION.md), and every setting in the [Configuration reference](./CONFIG_REFERENCE.md) |
| Approve it for your organization | [Security, privacy and network use](./SECURITY.md) and [Telemetry](../TELEMETRY.md) |
| Run it where models are reached only through your own gateway | [Behind a model gateway](./GATEWAY.md) |

## How it works

| Topic | Page |
| --- | --- |
| Every check, what it finds, whether it blocks, and how accuracy is kept honest | [What Rigour checks](./CHECKS.md) |
| Which agents it works with, the hooks it writes for each, and its MCP tools | [Coding agents and MCP](./AGENTS.md) |
| A second opinion from your agents' own CLIs, from one judge up to three | [The reviewer](./REVIEWER.md) |
| A model review with an API key, or a local model | [Model review](./MODEL_REVIEW.md) |
| Measuring Rigour against your team's own past reviews | [Backtest](./BACKTEST.md) |
| Scoring Rigour on a public benchmark beside other review tools (for people working on Rigour) | [Public benchmark](./PUBLIC_BENCHMARK.md) |
| What an agent is told about the team before it writes | [The briefing](./BRIEF.md) |
| What Rigour says when a change reaches another repository | [Other repositories](./OTHER_REPOSITORIES.md) |
| How a change is held to the rules your team wrote | [Rules your team wrote](./RULES.md) |
| How an agent is held to the plan a person approved, and what it has to prove at the finish | [The approved plan](./PLAN.md) |
| What an agent cannot decide for you, and how you decide it | [What only a person decides](./PERSON_DECISIONS.md) |
| The habits your team never wrote down, and how Rigour asks about them | [Your team's habits](./HABITS.md) |
| Whether a change stays inside the goal its pull request declares | [The goal check](./GOAL.md) |
| What happened after a pull request merged: CI, later fixes, reverts | [Outcomes](./OUTCOMES.md) |
| What happened to one task, across agents, checks, pushes and reviews | [The task thread](./THREAD.md) |
| The report and fix packet, for scripts and agents | [Fix packet and report](./FIX_PACKET.md) |

## For larger teams

| Topic | Page |
| --- | --- |
| One review comment's path from a pull request to the next agent's edit, step by step | [Team walkthrough](./TEAM_WALKTHROUGH.md) |
| Sharing what agents learn through a PostgreSQL database | [Team database](./TEAM_DATABASE.md) |
| Keeping several organizations apart on one machine | [Profiles](./PROFILES.md) |

## Release notes

Newest first. Releases without a page here (7.0.3 to 7.3.1, 7.4.0, 7.4.3, 7.4.4, 7.5.0 and 7.5.1) have their notes on
[GitHub Releases](https://github.com/rigour-labs/rigour/releases).

| Version | What changed |
| --- | --- |
| [7.7.0](./releases/7.7.0.md) | A change that reaches another repository is noticed |
| [7.6.1](./releases/7.6.1.md) | The reviewer's panel, orchestrator and second look are gone (upgrade notes), team lessons reach reviews on GitHub |
| [7.6.0](./releases/7.6.0.md) | Useful brief on a new repository, learned rules advise by default, report-only still refuses credentials (upgrade notes) |
| [7.4.2](./releases/7.4.2.md) | The reviewer no longer loads a reviewed repository's Claude Code settings; cost caps that hold |
| [7.4.1](./releases/7.4.1.md) | Offline CI and a company's GitHub server |
| [7.0.2](./releases/7.0.2.md) | What `rigour setup` writes next to Husky and other hook managers |
| [7.0.1](./releases/7.0.1.md) | Fixes from the first week with 7.0.0 |
| [7.0.0](./releases/7.0.0.md) | Studio shows every briefing, every problem held and every lesson |
| [6.13.0](./releases/6.13.0.md) | Credential scanning on every Claude Code tool call |
| [6.12.4](./releases/6.12.4.md) | Write-only-property blocks only when it can show the value never leaves the program |
| [6.12.3](./releases/6.12.3.md) | Write-only-property follows a value to `Response.json` |
| [6.12.2](./releases/6.12.2.md) | Review bots no longer make lessons on their own |
| [6.12.1](./releases/6.12.1.md) | The reviewer without the GitHub CLI |
| [6.12.0](./releases/6.12.0.md) | A lesson can become a standard for the whole repository |
| [6.11.2](./releases/6.11.2.md) | The import check no longer blocks Rust crates and Go modules their manifests declare |
| [6.11.1](./releases/6.11.1.md) | Style-drift stops flagging code that is fine |
| [6.11.0](./releases/6.11.0.md) | Verified lessons as checks that need no model |
| [6.10.1](./releases/6.10.1.md) | Studio says what Rigour actually did |
| [6.10.0](./releases/6.10.0.md) | The per-edit check stops flagging TypeScript ESM imports |
| [6.9.0](./releases/6.9.0.md) | The goal check and outcomes |
| [6.8.1](./releases/6.8.1.md) | The first release through the release-candidate flow |
| [6.8.0](./releases/6.8.0.md) | Everything since 6.7.0, upgrading, known limits and rollback |

## Experimental

| Topic | Page |
| --- | --- |
| Approving an agent session to edit a few sensitive files (`rigour firewall`) | [Approving exact files](./FIREWALL.md) |

## Contributing

How to build and test Rigour itself: [Contributing](../CONTRIBUTING.md). Design decisions are recorded in
[adr/](./adr).
