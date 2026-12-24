# Get started

One path, each step safe to stop at. You need Node 22.13 or later and a git repository.

## 1. Watch the whole loop

Not sure where to start? `npx @rigour-labs/cli` alone says what Rigour does and the three commands to try first.

```bash
npx @rigour-labs/cli demo
```

In about 15 seconds, on a sample project in a temporary folder: an agent is briefed with the project's `AGENTS.md`
rules before it writes, a review catches a made-up package and a signed header a redirect would leak, `rigour learn`
turns the fix into a rule, and that rule flags the same bug in the next change. Nothing outside the temporary folder
changes.

## 2. Ask for a brief on your repository

In your repository, name a task and the files it will touch:

```bash
npx @rigour-labs/cli brief "Add retries to the webhook sender" --files src/webhooks/send.ts
```

This is what an agent is told before it edits those files, at most ten items, each with its source:

```
Rigour briefing for branch:webhook-retries: how this team builds the code this task will likely touch. Follow these. When you finish, Rigour checks each [must] it can, by its words or by asking you, and one your change breaks holds you until it is fixed or a person accepts it.
1. Build and test with pnpm: `pnpm run build`, `pnpm run test`, `pnpm run lint`. (package.json scripts, pnpm-lock.yaml)
2. Past fixes here, read them before changing this code: `6b2e6eb8` fix: retry only between the run's start and end (2026-02-09). (git log of `src/webhooks/send.ts`, last 412 commits)
3. Usually changes together with `src/webhooks/send.ts`: `src/webhooks/send.test.ts` (4 of 5 commits). Check whether your change needs them too. (git log of `src/webhooks/send.ts`, last 412 commits)
4. Never log a webhook's payload. (AGENTS.md:12)
```

It reads your rules files (`AGENTS.md`, `CLAUDE.md`, Copilot and Cursor rules, `CONTRIBUTING.md`), your build scripts
and git history. No model, key or setup is needed. Without `--files`, it uses the files your branch changed and the
files the task's words name. Lessons from your team's past reviews join it once you have some:
[Learn from your own reviews](./LESSONS.md). Everything a brief can hold: [The briefing](./BRIEF.md).

## 3. See what the review finds

On a branch with work on it, review it against the branch it will merge into:

```bash
git symbolic-ref --short refs/remotes/origin/HEAD    # your default branch, for example origin/main
npx @rigour-labs/cli review --base origin/main
```

Put what the first line prints in place of `origin/main`. If `origin/main` is not there (a repository whose default
branch is `master`, or one with no remote yet), the review says so in one line and names the branch to use instead, for
example `rigour review --base master`. Outside a git repository it says it needs one, or a diff with `--diff <file>`.
With no `--base`, the review covers your uncommitted changes.

This reviews what the branch changed against that branch. It answers in a few lines: what it reviewed, then one verdict.

```
Rigour reviewed this branch against origin/main: 10 commits, 86 files, 3 s.

✘ 2 things to fix before this is ready

  src/billing/refund.ts:42  export formatRefund is used nowhere
    → Remove the export, or use it.
    not a bug? rigour dismiss 3f9a1c2e7b4d8a60 --reason "…"

Also seen, never blocking: 4 notes (rigour review --notes)
Not shown: 12 issues the code already had before this change: ast-analysis 9, file-size 3 (review.show_preexisting: true lists them).
Not shown: 3 issues on lines this change did not touch: style-drift 2, logic-drift 1.
```

The verdict is one of three: things to fix (at most five shown, `--all` for the rest), nothing to fix in what the branch changed ("nothing blocks" when it removed or turned off tests, which are listed below it and never block), or not finished, with the one command that finishes it (usually installing your dependencies so the type checks can run). Problems the code already had before the branch, and problems on lines it did not touch, are counted by check, never listed. Last comes one readiness line ("Technically ready: … · Product ready: …"): what the review could verify, which never changes the verdict; `--all` adds the table of what was verified, check by check ([CI.md](./CI.md#ready-and-what-was-verified)). It writes nothing to your working tree: what it keeps (its event log, caches, the findings it reported) goes in `.git/rigour/`, which git never shows or commits, so `git status` reads the same before and after. If what it shows is not worth your time, stop here.

## 4. Set it up

```bash
npm install -g @rigour-labs/cli     # or: brew install rigour-labs/tap/rigour
rigour setup
```

After an in-place global upgrade, `rigour` may be missing from your `PATH` although npm reported success, or npm may warn `ENOTEMPTY` while it cleans up. Run the same install again; or run `npm uninstall -g @rigour-labs/cli`, then `npm install -g @rigour-labs/cli`. While Rigour is uninstalled, or after you switch Node versions with nvm or fnm, the hooks fall back to Rigour on your `PATH`, then to npx, and say so in one line; `rigour setup` points them at the install again.

`rigour setup` is **personal** by default: nothing in your working tree, nothing to commit. It:

- switches Rigour on for this repository with a marker inside `.git/`, and adds `.rigour/` to `.git/info/exclude` (not your `.gitignore`);
- installs the agent hooks **once per machine**, for the agents installed on it (Claude Code, Codex, Cursor, Windsurf, Cline), in each one's user-level config. They are merged into what you have (your settings and own hooks stay), and each starts with a guard that stays silent in any repository you have not switched on. **Codex runs them only once you trust them:** start `codex`, type `/hooks` and trust Rigour's; `rigour doctor` says whether they have run;
- installs git's `pre-push` hook in `.git/hooks`, so every tool and your terminal go through the same gate;
- registers Rigour's MCP server at user level for Claude Code, Codex and Cursor;
- installs semantic search, once per machine (about 250 MB on Linux, 280 MB on macOS, shared by every Rigour version). It lets "have we learned this before?" and "is there already a helper for this?" work by meaning. At a terminal, setup asks first, with the size (yes by default). A script, an agent or CI downloads nothing unless you pass `--semantic`, and setup says so. `--no-semantic` (or no at the question) skips it and is remembered: a later `rigour setup --block` or `--report-only` never downloads it unasked; `rigour setup --semantic` installs it.

Settings are Rigour's defaults until you want them shared. It ends by checking that each piece works.

**Your first week: `rigour setup --report-only`.** The edit check, the stop review and the push gate (git's `pre-push` hook too) say what they would have blocked and let the work through, so you see what Rigour would stop before it stops anything. A real credential is still refused: before the agent writes it, and by the push gate when any commit a push sends adds one (a later commit that removes it does not take it out of the history the push carries). When you trust what it reports, run `rigour setup --block`. Once Rigour blocks here, only a person at a terminal can set it back to report only. The switch is a marker in `.git/`, per repository; with `--team` it is `hooks.report_only` in `rigour.yml`, for everyone.

**For a team:** `rigour setup --team` commits Rigour to the repository instead: `rigour.yml`, the hooks of the agents the repository uses and the MCP server in `.mcp.json`, so everyone who clones gets the same gate. Configs you already have are merged into, never replaced. Only `--team` writes into the repository: where the team has already committed Rigour's hooks, a plain `rigour setup` leaves every file as committed and says which ones. See [Team setup](./TEAM_SETUP.md).

## 5. Work as usual

Your agent edits, says it is done, pushes. Rigour speaks at three moments:

| Moment | What runs | What happens on a problem |
| --- | --- | --- |
| Every edit | Fast checks on the file | The agent sees it at once |
| Before the agent says "done" | The whole branch against main: findings to fix, code nothing uses, a merge conflict with main | The agent keeps working (at most three times) |
| Before `git push` | The same, plus your formatter, linter, type check and related tests, and what a change made redundant | The push is refused, one line per problem |

Nothing advisory blocks: a check blocks only after it has been measured on real pull requests. What to do with a finding, and which agent gets which moment: [During development](./DEVELOPMENT.md).

`rigour doctor` says what is working and what is not; a `✘` is something to fix (any `✘` makes it exit 1), while a block opt-in your team committed to `rigour.yml` shows as information (`○`). `rigour hooks selftest` proves the push gate with a real push to a scratch remote.

## 6. Take it back out

```bash
rigour uninstall --dry-run    # what would be removed
rigour uninstall              # remove it
```

In a personal install this switches Rigour off for the repository and removes its git hook; the machine-level hooks stay, silent everywhere you have not switched Rigour on. `rigour uninstall --machine` removes those too: the switch and git hook of every other repository you set up on this machine (setup keeps a list of them in `~/.rigour/repositories.json`), the agents' user-level hooks and MCP server, the shared semantic search, and what `~/.rigour` holds for the install (its install record, the launcher, that list). Rigour's own entries leave your agents' configs as they were before; fields the `claude` CLI itself wrote while registering the server stay, as it wrote them. What Rigour learned on this machine and your settings (`~/.rigour/rigour.db`, `settings.json` and the like) are named as kept; `rigour uninstall --machine --all` removes them too.

In a team install it removes Rigour's hook entries and MCP server from the committed configs (everything else in them stays), the files it created that you have not edited since, and its git hook. A file it created that you have edited is kept and named.

Either way, `.rigour/` (your dismissals, backtest ledger and learned rules), any `rigour.yml` (the team's settings), Rigour's `.gitignore` lines and its state in the git directory (`.git/rigour/`, `.git/rigour-reviewer/`: review verdicts, threads, the push log) stay unless you add `--all`, and the run, `--dry-run` included, names each one it keeps.

---

## When you want more

- **Pull requests.** The same review on every pull request, posted as comments, optionally a required check: [Pull requests and CI](./CI.md).
- **The reviewer.** A read-only review by your coding agents' own CLIs that checks every point of every human review against the code, from one judge up to three from different vendors. Off by default; your team sets it in `rigour.yml`, you set your own in Studio's Setup page. See [The reviewer](./REVIEWER.md).
- **Keep a fix round to what the review asked.** `rigour review --scope` lists the files the branch changed since the latest human review on its pull request that no point of that review cited, by an inline comment or by naming the file. Merges from main are not counted, and a test beside a cited file is in scope. It exits 1 when there are such files. `--scope-review <id>` measures from an earlier review.
- **Measure it on your history.** `rigour backtest` replays the review on commits your team reviewed and scores it against what they found. See [Backtest](./BACKTEST.md).
- **Watch it work.** `rigour studio`.
- [Configuration](./CONFIGURATION.md), [Coding agents and MCP](./AGENTS.md), [Security and network use](./SECURITY.md), [Profiles](./PROFILES.md).
