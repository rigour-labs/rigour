# Rigour

**Rigour helps engineering teams catch mistakes before code review and put past review decisions to work on the next change.**

Say a reviewer catches a retry job that can pick up yesterday’s work again. The fix lands. A month later, someone asks a different coding agent to edit the same job. The reason for that fix is still buried in the old pull request.

With Rigour, a maintainer can save the decision: “Only retry jobs between the start and end of this run.” The next agent working on that file can see the rule, why it exists, and the review it came from. Before anyone pushes, Rigour can also run the repository’s checks on the change. [Follow the retry example from review to the next edit](docs/TEAM_WALKTHROUGH.md).

## Try it on a branch you’re reviewing

With Node.js 22.13 or later, run this in your Git repository.

```bash
npx @rigour-labs/cli review --base origin/main
```

Use the branch you plan to merge into in place of `origin/main`. Rigour compares your work with that branch and shows what needs fixing, where to look, and which checks ran. You can try the local checks before setting up any hooks or connecting a model account. [Getting started](docs/QUICK_START.md).

## What changes in your workflow

| When | What you get |
| --- | --- |
| **Starting a task** | Ask for a brief on the files you’ll change. It brings together your repository’s written rules and relevant lessons from earlier reviews, with a source for each. [Briefing](docs/BRIEF.md) |
| **Before a push** | Catch problems while you still have the change open. For example, Rigour can flag an import that doesn’t exist, then run your configured type check and related tests. The same Git hook works when a person, Claude Code, Cursor, or Codex pushes. [During development](docs/DEVELOPMENT.md) |
| **Reviewing a pull request** | See findings on the change in GitHub. If a test that used to check a behavior was skipped or its definition disappeared, the review shows the declaration so you can decide whether the change was intentional. [Pull requests and CI](docs/CI.md) |
| **After review** | Choose which review comments should guide future work. Teams can share approved lessons across clones, and use Studio to see what a particular review recorded. [Team setup](docs/TEAM_SETUP.md) · [Sharing lessons](docs/TEAM_DATABASE.md) |

## Use it with your team

Start on one repository in report-only mode to see what the hooks would flag. Then try a change your team has already reviewed and compare Rigour’s findings with the comments people actually left.

```bash
npm install -g @rigour-labs/cli
rigour setup --report-only
rigour studio
```

Studio opens the local review history and settings. When you want numbers across past reviews, `rigour backtest --last 20` replays merged pull requests and reports both the review points Rigour caught and the changes it would have blocked after a person approved them. [How the backtest is scored](docs/BACKTEST.md).

Rigour is open source under the MIT license. The built-in checks run locally without a model key. You can add a model reviewer using your coding agent’s login or a provider you choose. [Model reviewer and costs](docs/REVIEWER.md) · [Security and network access](docs/SECURITY.md).

[Documentation](docs/README.md) · [Supported agents](docs/AGENTS.md) · [All checks](docs/CHECKS.md) · [Contributing and building from source](CONTRIBUTING.md) · [Discuss Rigour](https://github.com/rigour-labs/rigour/discussions)

Built by [Ashutosh](https://github.com/erashu212) at [Rigour Labs](https://github.com/rigour-labs).
