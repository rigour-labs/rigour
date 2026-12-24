<p align="center">
  <img src="docs/assets/banner.svg" alt="Rigour. Your team fixed it once. Rigour remembers, and warns the next change before it repeats it." width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rigour-labs/cli"><img src="https://img.shields.io/npm/v/@rigour-labs/cli?label=npm&color=06b6d4" alt="npm version"></a>
  <a href="https://github.com/rigour-labs/rigour/actions/workflows/pipeline.yml"><img src="https://img.shields.io/github/actions/workflow/status/rigour-labs/rigour/pipeline.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/rigour-labs/rigour?color=0f172a" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#try-it-in-15-seconds">Try it</a> ·
  <a href="#use-it-on-your-own-code">Your own code</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Docs</a>
</p>

## Why Rigour

Every team has fixed the same bug twice. The first fix happened months ago, and the reason for it is buried in a
closed pull request. Nobody remembers it, and a coding agent never knew it in the first place.

**Rigour briefs your coding agent before it edits, using your team's own review history.** It reads your fixes,
your reviews and your team's written rules, and tells you or your agent what matters before the same mistake is
made again.

<p align="center">
  <img src="docs/assets/before-after.svg" alt="A real case from Vite. Without Rigour, one call was fixed in June 2026 and two other calls with the same bug were fixed five months later. With Rigour, learning the June fix points at the two other calls, so all three can be fixed together." width="100%">
</p>

## Try it in 15 seconds

Nothing to set up. You need Node.js 22.13 or later.

```bash
npx @rigour-labs/cli demo
```

It runs on a small sample project in a temporary folder and shows the whole loop: an agent briefed before it
writes, a review that catches a mistake, the fix turned into a lesson, and that lesson catching the same mistake in
the next change.

<p align="center">
  <img src="docs/assets/demo.svg" alt="A terminal recording of the Rigour CLI: a reviewer's comment becomes a lesson, the next agent is told the lesson before editing the file, and the review finds nothing left to fix." width="100%">
</p>

<sub>The recording is the real CLI on a made-up repository. Every command and every line of output is Rigour's own.</sub>

## Use it on your own code

Run these in any Git repository. None of them needs an AI model or an API key.

**1. See what an agent should know before it edits a file**

```bash
npx @rigour-labs/cli brief "Add retries to the webhook sender" --files src/webhooks/send.ts
```

You get up to three short notes for those files, each with where it came from: your written rules
(`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`), lessons from past reviews, and past fixes on the same code.

**2. Check your branch before you push**

```bash
npx @rigour-labs/cli review --base origin/main
```

Use your own default branch in place of `origin/main`. Rigour shows what needs fixing and where. It only blocks
on things it can prove are wrong in your change, such as an import of a package that doesn't exist.

**3. Turn a fix into a lesson**

```bash
npx @rigour-labs/cli learn <fix-commit>
```

Point it at a commit that fixed a bug. Rigour turns the fix into a check and points at other code with the same
mistake. Lessons are advice by default: they never block until you say so.

[Full getting-started guide](docs/QUICK_START.md)

## How it works

| When | What Rigour does | Learn more |
| --- | --- | --- |
| 📝 **Before an edit** | Gives the agent the few things that matter for the files it is about to change, each with its source. | [Briefing](docs/BRIEF.md) |
| 🧭 **While it works** | Keeps the plan you approved and asks you before an edit outside it. A must rule it can check stops the work when it is broken, and you can accept that with a reason. | [Plan](docs/PLAN.md) · [Rules](docs/RULES.md) |
| 🚦 **Before a push** | Reviews the change against the branch it merges into, then runs your type check and related tests. | [Checks](docs/CHECKS.md) |
| 🔁 **After a fix** | Turns the fix, or a reviewer's comment, into a lesson. A person decides what is kept; nothing is promoted on its own. | [Lessons](docs/LESSONS.md) |
| 🤝 **When it notices a habit** | Asks you once, with the evidence, whether that is how your team wants it, then tells every agent. | [Habits](docs/HABITS.md) |
| 👥 **Across a team** | Shares approved lessons through a database you run. It holds lessons and decisions, never your code. | [Team setup](docs/TEAM_SETUP.md) |

## Works with your tools

- **Claude Code, Codex and Cursor:** briefed by themselves at the start of each task and before the first edit to each
  file, and checked after it. Codex asks you to [trust the hooks](docs/AGENTS.md#codex) once.
- **Everyone else:** git's pre-push hook covers every agent and your own terminal.

```bash
npm install -g @rigour-labs/cli
rigour setup --report-only    # start by only reporting, nothing is blocked
```

Report-only mode still refuses a push that adds a real credential, such as an API key.

## Private by default

The built-in checks run on your machine without a model key. If you want a model reviewer, Rigour can use your coding
agent's login or a provider you choose. [Security and network access](docs/SECURITY.md) ·
[Model reviewer and costs](docs/REVIEWER.md)

## What's new in 7.6

7.6.1 briefs Claude Code, Codex and Cursor for every task, holds them to the plan you approved and to your team's must
rules, and leaves every decision to a person. We have not shown that it makes an agent's work better, and what it still misses
is listed under [known gaps](docs/releases/7.6.1.md#known-gaps). [Release notes](docs/releases/7.6.1.md) ·
[7.6.0](docs/releases/7.6.0.md)

## Learn more

[Documentation](docs/README.md) · [Supported agents](docs/AGENTS.md) · [All checks](docs/CHECKS.md) ·
[Team walkthrough](docs/TEAM_WALKTHROUGH.md) · [Contributing](CONTRIBUTING.md) ·
[Discussions](https://github.com/rigour-labs/rigour/discussions)

Rigour is open source under the [MIT license](LICENSE). Built by [Ashutosh](https://github.com/erashu212) at
[Rigour Labs](https://github.com/rigour-labs).
