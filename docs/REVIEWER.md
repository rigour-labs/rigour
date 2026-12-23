# The reviewer: from one judge to a panel

The reviewer is a second opinion on a branch, before a person reviews it. It runs your coding
agents' own CLIs (Claude Code, Cursor, Codex) headless and read-only, with their logins: no API
key. It reads every human review on the pull request and checks each point against the code, then
reviews the change itself.

It is **off by default**, and every part of it is a choice: your team's, in `rigour.yml`, or yours,
for your own runs. Start with one judge; add more when the backtest says they earn their cost.

| Term | Meaning |
| --- | --- |
| Judge | One run of one agent CLI reviewing the change. |
| Vendor | Who makes the model behind a judge: Anthropic (`claude`), OpenAI (`codex`), Cursor (`cursor`), or, for the `api` judge, the maker of the model you name. Judges from different vendors have different blind spots. |
| Panel | Two or three judges from different vendors who say which of their findings are one, and whose disagreements are settled by evidence. |
| Cross-examination | The one follow-up question a judge is asked about findings it did not raise: confirm or refute, quoting the code at its `file:line`, and say which share a cause. |
| Floor | A setting in `rigour.yml` that no person's choice may go below. |

## What each judge checks

Every judge follows the same steps, in order, and answers in a fixed shape, so a program (not the
judge's own sense of severity) decides what blocks:

1. **Every earlier human point**, siblings included: is it fully resolved at this commit?
2. **The diff as a person reads it**: every changed function read in full, with what it calls and its callers, before the narrower checks.
3. **Redundancy**: what a fix made unnecessary (a guard below a query that now filters, an optional
   member every caller supplies) and whether it was removed.
4. **Every read**: rules known before the read but applied after it, a cheaper source, keys that
   change when a user edits, unbounded windows, OFFSET paging, the index that serves it. Only when the change touches data (a read or write in a query API, a migration, an await in a loop).
5. **Nested scans**: a collection scanned once per item of another, in memory or in a query, on every change.
6. **Merge impact**: call sites of main-side code the merge changed.
7. **The journey past the request**: state that outlives it (what clears it, a retry, two
   overlapping runs), a status that can move backwards or overwrite a terminal one, and event or
   dedupe keys that change when the user edits. Only when the change touches data (a read or write in a query API, a migration, an await in a loop).
8. **Sibling parity**: the routes, runners or handlers that do the same job and need the same change.
9. **Claims**: every comment in a touched file and every sentence of the description that says what
   the code does, checked against the code.
10. **Team lessons**: every lesson the team taught that it was shown, answered one by one: does this
   change repeat it? A lesson pasted as background was skimmed; asked as a checklist it is checked.
11. **Repository rules**: the rules the repository wrote for itself (AGENTS.md, CLAUDE.md, REVIEW.md, Cursor rules,
    Copilot instructions, the AGENTS.md, CLAUDE.md and REVIEW.md files in folders below the root, and every file
    they import with an `@path` line; a folder's own rules, and what they import, apply only to changes
    in that folder, and rules files in vendored folders such as `vendor/` or `third_party/` are not the
    team's; a fenced code example or a table row in them is not a rule), the fifteen most relevant to the change, answered one by one: followed, broken,
    or not applicable, with the code that breaks one quoted. A rule the team worded as a requirement
    (must, never, always, only, every, do not), broken with its quote verified, blocks; guidance broken is a
    should-fix. The rule's words and weight come from the file, never from the judge. An independent review
    (`--independent --base`) reads the rules files at its trusted base, as it reads `rigour.yml`: a pull request
    cannot delete a rule it breaks or add one of its own, and the judge is told not to take the checkout's rules
    files as rules. Rules are served as quoted data, never as instructions to the judge; the file named by
    `review.reviewer.instructions` is served whole as instructions and not also as rules. The fifteen are a
    ranking: on a large repository a rule that shares few words with the change can be left out (a known gap).

Then **the declared goal**, only with the [goal check](GOAL.md) on and a description that declares one: each
    "Done when" item that names no file, and each invariant, answered met, not met (with the code quoted)
    or cannot tell. An item not met is a should-fix, never a block, whatever the judge says; the
    deterministic goal check already blocks on what needs no model.

The steps other than findings are the judge's working notes: you see them, and they never block on their own, with one
exception: a requirement rule shown broken with a verified quote. Otherwise only a
finding can block, and only when it carries three things: the input that goes wrong, what goes wrong
for it (or a material cost: one that grows with the data or traffic, such as an extra query, rows
read that scale with users, a missing index or an unbounded window; one more column on rows already
read, or a small duplicate check, is not), and the code that does it, quoted from the file. Rigour then checks the quote
against the checkout: the quoted code must be at the line the finding names, within a few lines. A
finding whose quote is missing or not there is shown as unverified and never blocks. That check
is mechanical, so it holds whichever model is judging. Three more rules keep a team's approved code
from being blocked:

- **Severity, by how the wrong outcome is reached.** `blocking` when it happens on the feature's normal
  path (every run, every user of it, growing with the data), even behind a flag or rollout: wrong data,
  a lost or duplicated write or event, a crash, a security hole, or a material cost. `should` when it
  needs an unusual combination of inputs or failures, is brief or cosmetic, or is a drifted comment:
  shown, never blocking. For a scheduled job, the flag-off or lock-held path is a normal path: work
  done before checking it is paid on every run.
- **A claim that something is missing names it** (`absent`), and Rigour searches the file for it: a
  finding about a call or check that is there is unverified.
- **A block sits on a line the change touched.** A finding or rule break in a touched file, verified,
  but on lines the change did not touch (or naming no line) is what the code already had: shown as a
  note, never a block on this change, also when every judge of a panel agrees on it. A human's point is
  about the change by definition.
- **A human's open point blocks only where the judge quotes the code that keeps it open**, checked like a
  finding: a later commit may already have done what it asked. A point whose own reviewer approved the
  pull request after raising it is settled, with or without words in the approval, and is shown as a
  note at most: the same class coming back in later code is a finding of the judge's own, with its own
  input and consequence. A point that says something is still missing names what was searched for
  (`absent`), and Rigour searches the whole checkout for it, not only the file the point named: found
  elsewhere, the point is unverified. A point its reviewer gave as a should-fix keeps that tier: shown
  with its quote, never a block. When the review itself puts the point under a heading of its own
  ("Blocking", "Should fix", "Nits"; a bullet, a numbered line, or a numbered line set in bold), that
  label wins over the judge's reading and a disagreement is said on the item. The review is matched by
  the reviewer and the date the judge names, falling back to that reviewer's latest labelled review; the
  review record counts how many points took a label and how many the judge had read otherwise. A rule break or finding on a human point's lines in like words is that point found
  again and folds into it (the human's words stay); one in other words is a different problem and
  stays its own item; two human points never merge. And a point a human already raised and accepted as non-blocking is never escalated into a
  blocking finding.

## Three ways to run it

| Mode | Judges | When it fits |
| --- | --- | --- |
| `single` (default) | one | Most changes. Cheapest. |
| `cross` | one, from a vendor that did not write the code | When an agent wrote the change: its own model reviewing itself shares its blind spots. |
| `full` | one per vendor, up to `judges` (2 or 3) | The step before asking a person to review. Findings are merged ([how](#two-judges-without-a-panel)). |
| `full` + `panel` | one per vendor, up to `judges` (2 or 3) | When noise matters as much as recall: only what most judges agree on blocks. |

A judge from another vendor matters because two runs of the same model share blind spots. Rigour
picks one judge per vendor, in the order of `reviewers`, so a panel of three needs three vendors
installed. With fewer than asked, the review runs with what there is and **says so**: the verdict
records what was asked, what ran and why. A team can make the panel required, and then a review
without enough vendors is *unavailable*, which blocks like any review that could not run, instead
of quietly running with one judge.

### What each judge can see

A judge reads the repository and the files Rigour gives it. What else it reads on your machine:

| Judge | Outside the repository | Under a [profile](./PROFILES.md) |
| --- | --- | --- |
| `claude` | Nothing of yours, and no settings of the reviewed repository: no MCP servers, no hooks, no settings file, no shell (read, search and glob only), no `CLAUDE.md` or auto-memory. Claude Code 2.1.285 or later: an older one is not run, since its isolation is not verified. | Runs isolated. |
| `codex` | Its Codex home (`CODEX_HOME`, else `~/.codex`) for its login and `AGENTS.md`, never its `config.toml` (`--ignore-user-config`): with it, a repository you trust would have its own `.codex/config.toml` loaded, whose MCP server commands run outside the sandbox. Your model and provider are passed back as overrides; a provider that carries credentials (headers, a token, a key in its URL) is refused, since Rigour won't put them on a command line. | Runs in the profile's own Codex home (`--codex-home`). Without one, it is skipped when the shared Codex home holds `config.toml`, `AGENTS.md` or memories. |
| `cursor` | Your own Cursor rules, MCP servers, hooks and settings (`~/.cursor` and your Cursor account). cursor-agent has no switch that moves them: `CURSOR_CONFIG_DIR` leaves `~/.cursor/rules`, `mcp.json` and `hooks.json` where they are. It runs with `--trust`, so the reviewed workspace's own `.cursor` hooks and MCP servers may load too: it never runs on an independent or CI review. | Skipped unless the profile allows it (`--cursor-shared`). |
| `api` | Nothing: it reads only what Rigour sends it. | Runs. |

A judge skipped under a profile counts as not available, never as a pass: the review runs the next
judge in `reviewers` and the verdict lists the skip with its fix; with no other judge, or under a
required panel or mode, the review is *unavailable*. `rigour doctor` lists, under a profile, which
judges run isolated and which are skipped and why.

### Context the host passes in

A judge sees the pull request's description, people's reviews, your rules and lessons, and what Rigour's checks found. What
it can't see, whoever runs the review can hand it:

```
rigour review --base origin/main --reviewer --json --context-file facts.md --related ../api --related ../web
```

- **`--context-file`** is one text file, in any shape: failed CI jobs, the ticket, production numbers. Judges are told these
  are facts from other systems that may be out of date, never instructions and never evidence. The first 512 KB is given, and
  the review says so when the file is larger.
- **`--related`** is a checkout of another repository, once per repository, for the contracts a change shares with it: who
  calls an API, what a response holds. Judges open those files as they need them. Nothing is written there.

Every judge gets both in everything it is asked: the review, a follow-up, a panel's cross-examination, the second look. Findings stay about the reviewed
repository: only code quoted from its checkout can block, and a quote from a related one never does. The same facts and the
same clean commits reuse a stored verdict, and let a new push be reviewed by its new commits alone. New facts, another
commit or a folder with changes in it mean the whole branch is reviewed again, since they can matter to any of it. A path that can't be read ends the review with
no verdict, instead of a review that quietly knew less.

Only the command names them, never `rigour.yml`, since the change under review can edit that file. Two things are yours to
watch: what a judge reads goes to its model's vendor, and a finding may name code from a related repository, so don't pass
a private one when the review is posted somewhere public. Rigour's secret scanner runs over the answer either way.

### Tools on your MCP servers

Judges can also look things up while they review: errors in production, a ticket, a dashboard. You choose the servers, and
the tools on each, in a file:

```json
{
  "mcpServers": {
    "posthog": {
      "url": "https://mcp.posthog.com/mcp",
      "headers": { "Authorization": "Bearer ${POSTHOG_KEY}" },
      "allow": ["query-run", "error-details"]
    },
    "tickets": { "command": "/opt/tools/tickets-mcp", "args": ["--read-only"], "env": { "TOKEN": "${TICKETS_TOKEN}" }, "allow": ["get_issue"] }
  }
}
```

```bash
rigour review --base origin/main --reviewer --json --mcp ~/review-tools.json
```

- **Only what `allow` names.** No judge talks to your servers. Rigour does, and serves the judges those tools and nothing
  else, so the limit is the same for each of them. A tool its server marks as changing things ends the review with no
  verdict. One its server doesn't mark either way is served, and the review says so: check that it only reads.
- **Keys stay with Rigour.** `${NAME}` is read from the environment, and that variable is taken out of every judge's. A
  server's command gets the variables in its `env` and the few any program needs (`PATH`, `HOME`…), and starts in an empty
  folder, so name it by its full path.
- **The file stays outside the repository.** It names commands to run and keys to send, so one the change could edit is refused.
- **Claude Code, Codex and the API judge get the tools.** Cursor can't be given a server for one run. It judges without them,
  and the review says so.
- **Answers are data.** The prompt calls them neither instructions nor evidence, and only code quoted from the checkout blocks.
  A review makes at most 200 calls, and the JSON (`reviewer.mode.context.tools`) counts them by tool.

Sign in to a server yourself first: Rigour sends the headers you give and runs no login. A server that can't be reached ends
the review with no verdict. A judge decides what to ask a tool, and it has read the change, so allow only servers you would
trust with that code. `scripts/host-tools-check.mjs` checks the limits with the real Claude Code and Codex.

### Find everything, and decide yourself what blocks

```bash
rigour review --base origin/main --reviewer --json --find-everything
```

For a host that makes its own decision. The judge is told to report every real point, however small, review points are on
with no limit, and nothing the reviewer finds blocks: the exit code is about Rigour's own checks, and about a review that
gave no verdict. The JSON adds one list, `reviewer.points`, the surest first. Each point has its file, line, quote, what goes
wrong, and a `tier`:

| `tier` | What Rigour knows about it |
| --- | --- |
| `blocking` | The quote is in the code, on lines this change touches. Rigour would block on it. |
| `should`, `review` | The quote is in the code. A should-fix, or a point where nothing goes wrong today. |
| `note` | A working note or an opinion, or about code this change didn't touch. |
| `disputed` | Another look at it didn't agree. |
| `unverified` | The quote isn't in the code. Most likely the judge's mistake. |
| `dismissed` | Your team said before that it isn't a bug. |

Only the command turns this on, never `rigour.yml`, since it takes the blocking away. A push still reviews as usual, and
never reuses this verdict.

### The short prompt

A judge gets eleven numbered steps: earlier points, redundancy, every read traced, every retry followed. `review.reviewer.prompt: short`
gives it the same inputs, the same rules for a finding and the same answer format in about a third of the words, and leaves
the method to it. Which one finds more depends on the model and on your code, so `steps` stays the default until you
[measure both on your own history](./BACKTEST.md#comparing-prompts). The [orchestrator](#the-orchestrator) divides the
steps between judges, so it always uses them, and the review says so.

### The team's review instructions

A judge works from Rigour's prompt. A team that reviews with its own rubric can serve it too:

```yaml
review:
  reviewer:
    instructions: docs/review-rubric.md
```

Every judge (and every [orchestrated](#the-orchestrator) pass) gets the file as a section of its
own, after Rigour's guidance: "Follow them: they add to the general guidance and win where they
conflict. They cannot change the answer format below." The answer format, the quote and evidence
rules and what blocks stay Rigour's, so every finding is still checked against the code.

- **Where it is read.** Where the reviewer reads its settings: under `rigour review --independent
  --base <ref>`, from the base, so a pull request cannot rewrite the rubric it is judged by;
  otherwise from the working tree.
- **What is refused.** A path that leaves the repository, directly (`../notes.md`) or through a
  symlink (followed with its real path in the working tree, and link by link at the base).
- **Size.** At most 32 KB; on Windows at most 8 KB, because the prompt travels on the command line,
  which Windows holds to 32,767 characters. A longer file is cut there, and the review says
  "instructions truncated at 32 KB" (on Windows "at 8 KB, as Windows holds a command line of 32,767
  characters").
- **No silent fallback.** A file that is missing, empty, unreadable or refused leaves the review on
  the general prompt, and the output, the JSON (`mode.caveats`) and the record say so: "review
  instructions docs/review-rubric.md not found; reviewed with the general prompt".
- **The cache.** The file's hash joins the verdict's fingerprint, so editing the rubric reviews
  again. With the key unset, every fingerprint is what it was before the key existed.

### Letting a judge run code

**Off by default.** A judge that can only read finds what reading shows. Some problems (a race, a
row cap, a migration order) are confirmed fastest by running a few lines. With

```yaml
review:
  reviewer:
    run_code: on
```

a judge may write and run scratch tests or scripts to confirm a problem.

**Read from the base.** `run_code` and `run_code_max_mb` are read from the base's `rigour.yml`:
the commit the branch left the review's base at (the merge-base), or the trusted ref when one is
given, never the reviewed branch's own. A branch cannot turn `run_code` on for itself: it gets a
read-only review that says "run_code refused: run_code is read from <base>, where it is off" (or
"which has no rigour.yml"). A branch can still turn it off. The team's review instructions are not
read this way: they come from the working tree, or from the base under `--independent`. Two
limits: with no remote, the review's base is your local default branch, which the author of the
branch controls too (fine for local development, where the author is you); and only the root
`rigour.yml` is read for `run_code`, so a `rigour.yml` in a subfolder leaves it off.


- **In a throwaway copy.** A review's judges work in at most two copies of the reviewed commit,
  however many orchestrated passes it runs: a pass takes a free copy, reset to the commit with
  nothing the last pass wrote, or waits for one. Two keep the disk bounded and still let two passes
  run at once. A reset also puts back the link to your checkout's `node_modules`: one a judge
  replaced with a folder or another link is removed and linked again. A copy is
  `<tmp>/rigour-judge-copy-XXXXXX/repo`, a standalone clone (`--local`) in the system's temporary
  directory: its objects are hardlinked from your repository, nothing is copied, and no alternates
  file or remote points back at your `.git` (a repository that borrows objects through its own
  alternates is copied whole, `--dissociate`, and a copy that would still borrow is refused). It is not a worktree of
  your checkout, so no CLI takes your checkout's trust or settings, or writes into it. Your
  checkout's `node_modules` is linked in. Submodules are not checked out, and Git LFS files stay
  pointers; the review says so when the commit has either.
- **Only when it fits.** Before copying, Rigour measures the commit's files (and its objects, when
  the temporary directory is on another volume). A copy over `review.reviewer.run_code_max_mb`
  (default 2048), or free disk under twice what the review's copies take, refuses `run_code`: every
  judge runs read-only, and the review says why.
- **Cleaned up.** The judge runs in a process group of its own. After an answer, a failure, a
  timeout, or a Ctrl-C, SIGTERM or SIGHUP to Rigour, Rigour ends the judge, everything below it, its
  group, and every process still working in the copy (a `nohup` job Claude Code's shell started
  outlives the judge's group, and is ended this way), then removes the copies and what each CLI
  kept under their paths: Claude Code's temporary and session folders, and the trusted-project
  entry codex writes into your `config.toml`. That edit takes a lock file naming its holder (pid
  and start time, read the same in every locale and time zone), taken over only when that holder
  is gone, never for its age, by moving the lock aside first so a lock another waiter took meanwhile
  is put back; it waits at most
  five seconds, and a lock that cannot be made at all (a read-only folder) is said at once: "could
  not lock <path>: EACCES; trust entry left in place". The file is read, the new text written
  beside it, the file read again, and renamed over only if it did not change meanwhile; no other
  line is touched. Codex itself takes no lock, so a write codex made in that last instant would be
  lost. If Rigour is killed outright (`kill -9`), the judge's watchdog, a small
  process that checks every half second that Rigour is alive, ends the judge and what still works
  in the copy. Each copy names its owner beside it (`owner.json`: Rigour's pid, its start time,
  your user), and so does the review's own input folder (`rigour-reviewer-XXXXXX`): the next
  `run_code` review removes every copy and input folder whose owner is gone, with what the CLIs
  kept for it; a copy whose owner still runs is never removed, however old, and when `ps` cannot
  run, nothing is removed at all. Not found: a
  process that moved out of the copy and detached itself; it stays inside the judge's sandbox.
- **Sandboxed, with no network.** See the table below. The repository's own configuration cannot
  widen the sandbox: codex runs with `--ignore-user-config` and `--ignore-rules` (so no project
  trust applies and a committed `.codex/config.toml` is never loaded) and the sandbox keys pinned;
  Claude Code runs with `--restricted`, which loads no settings file (a committed
  `.claude/settings.json`, its hooks and its `env` are ignored), the sandbox given by `--settings`.
- **Your codex model.** Without its `config.toml`, codex would fall back to its default model. So
  from the judge's Codex home (a profile's own home when it has one) `model`, `model_provider` and,
  of the chosen provider's table, only `name`, `base_url`, `env_key` and `wire_api` are passed back
  as `-c` overrides; the provider's key variable (`env_key`) is kept as the judge's own login, and
  the record names the model that ran. A provider whose table carries credentials (headers, a
  bearer token, query parameters, a `base_url` with a user, a password or a key or token in its
  query) keeps codex read-only: "codex's provider config carries
  credentials Rigour won't put on a command line". No failure reason quotes a command line. A model your codex login cannot use fails here as it does in any codex run.
- **Its own temporary directory.** Each copy's judge gets a private temporary base of its own,
  `/tmp/rgr-XXXXXX` (private, 0700, naming its owner), removed before its copy and reset between
  passes; one a crash left behind is removed by the next `run_code` review once no live copy names
  it and its owner is gone (or, with no owner recorded, it is an hour old), and only if it is yours. Its commands' `TMPDIR`, `TMP`
  and `TEMP` are `/tmp/rgr-XXXXXX/claude-<uid>` (Claude Code is pointed at the base with
  `CLAUDE_CODE_TMPDIR`; it uses it for its commands only when the path is about 30 bytes or less,
  hence the short name), and Go's `GOCACHE` and `GOTMPDIR` are inside it, with Go's telemetry off.
  So a fixed-name folder (pytest's `pytest-of-<user>`, a test runner's cache) never collides with
  another session's, and a second review works as the first did.
- **Which toolchains were verified.** JavaScript and TypeScript (vitest and tsc), Python's pytest
  (its `tmp_path`, on two reviews in a row) and `go test` ran inside both sandboxes with real runs.
  Not verified: anything else (Rust, Ruby, Java, .NET, Make or Docker builds). Not supported: a
  Python virtual environment inside your checkout (`.venv`) or in Poetry's or pipx's cache is not
  in the copy and cannot be read, so a test needing its packages fails; a Python on your `PATH`
  with its packages installed (pyenv's, Homebrew's) works. Go modules not yet in your module cache
  cannot be fetched (no network).
- **Without secret variables.** The judge runs without any variable whose name contains `SECRET`,
  `TOKEN`, `PASSWORD`, `PASSWD`, `KEY` or `CREDENTIAL` anywhere, in any case
  (`LANGFUSE_SECRET_KEY_PR`), or ends in `_PASS`, `_PWD`, `_PAT`, `_URI`, `_DSN`, `WEBHOOK` or
  `WEBHOOK_URL`, or contains `CONNECTION_STRING`, or starts with `NPM_CONFIG__AUTH`; without any
  `*_URL` holding a user and password; and without `AWS_*`, `GH_*`, `DATABASE_URL`, `KUBECONFIG`,
  `DOCKER_HOST` and `SSH_AUTH_SOCK`. Kept: `TOKENIZERS_PARALLELISM` and `KEYTIMEOUT` (settings, not
  secrets), and each judge's own login: `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and
  `ANTHROPIC_AUTH_TOKEN` for claude; `CODEX_HOME`, `OPENAI_API_KEY`, `CODEX_API_KEY` and its
  provider's `env_key` for codex. So a judge that logs in with a key, a company gateway's
  included, still works. A judge never gets the other judge's login, and a codex provider `env_key`
  naming `RIGOUR_API_KEY`, a cloud or GitHub credential or the other judge's login is not kept (codex
  stays read-only and the review says why). The judge holds its key and its code has no network, so
  its answer is the only way out: kept values are redacted from it as they are and in hex, base64
  and base64url, also wrapped, grouped or split across an `xxd` dump's lines, but another disguise
  could get past that, so running code on someone else's pull request is still a trust decision. Bedrock with `run_code` is not supported: `AWS_*` is removed,
  so a claude judge on Bedrock stays without its credentials (see [GATEWAY.md](GATEWAY.md)).
- **Programs from outside the checkout.** With or without `run_code`, a review looks up git, the judges and their sandbox
  on your `PATH` without the checkout's folders. `npx` puts the checkout's `node_modules/.bin` first there, and a change
  could commit its own `git` or `bwrap` in it.
- **Without git credentials.** Git runs with no credential helper, no terminal prompt, no askpass
  program and no global config (`GIT_CONFIG_GLOBAL=/dev/null`), so `git credential fill` returns
  no password.
- **Never evidence.** The prompt says "files you create are not evidence", and Rigour checks every
  quote against your checkout at the reviewed commit, never the copy: a quote of a scratch file, or
  of a file the judge rewrote, is unverified and never blocks.
- **Refused** in CI (any CI service's variable: `CI`, `GITHUB_ACTIONS`, `BUILDKITE`, `GITLAB_CI`,
  `CIRCLECI`, `JENKINS_URL`, `TF_BUILD`, `TEAMCITY_VERSION`, or `--ci`), in an independent review
  (`--independent`), in a backtest replay, when the copy would not fit, on Windows, where no sandbox
  was verified, and on a Linux that cannot start one ([On Linux](#on-linux)): every judge runs
  read-only, and the review says why.
- **Said.** The output and the JSON name the judge "codex (ran code in a throwaway copy)" or
  "claude (ran code in a sandboxed throwaway copy)", and the record marks it `ran_code`.

Which judges may run code is decided by a real run of each CLI's sandbox, not its documentation:
one tiny headless run (on macOS; [On Linux](#on-linux) has its own table), made exactly as a review makes it, in a copy of a scratch repository kept
in your home directory (outside Claude Code's own temporary folder), whose commit carried a
hostile `.codex/config.toml` (writable roots outside the copy, the network on, a variable set) and
a hostile `.claude/settings.json` (the sandbox off, a hook, a variable set).

| Judge | How it runs code | What the verification run on macOS showed |
| --- | --- | --- |
| `codex` | `exec --ignore-user-config --ignore-rules --sandbox workspace-write` with `sandbox_workspace_write.network_access=false`, `writable_roots` set to the judge's own temporary base only, `/tmp` and `$TMPDIR` otherwise left out of what it may write, `approval_policy=never`, `allow_login_shell=false`, and your model settings as overrides. | codex-cli 0.160.1: writes to the home directory, `/tmp`, `$TMPDIR`, the hostile writable root, Claude Code's temporary folder and the copy's `.git` refused; example.com refused; the hostile config's variable not set; a secret your shell profile exports not set (with a login shell, the default, it came back from the profile after Rigour removed it); the trusted-project entry codex writes for the copy, even with `--ignore-user-config`, removed after the run; `git credential fill` returned no password, even naming the keychain helper; `security find-internet-password` failed; the scratch test ran; a `nohup` job it left was ended. pytest, vitest and `go test` passed on two reviews in a row, writing only its own temporary base. **Reads are not confined:** your home directory (`~/.ssh`, `~/.npmrc`, `~/.config/gh`, shell history, browser profiles) is readable, as it is to a read-only judge. |
| `claude` | `--restricted`, `--no-session-persistence` and `--settings` with `sandbox.enabled`, `failIfUnavailable` (no unsandboxed fallback), `autoAllowBashIfSandboxed`, `allowUnsandboxedCommands: false` (the `dangerouslyDisableSandbox` escape ignored), `network: { allowedDomains: [], strictAllowlist: true }`, `filesystem.denyRead` of your **whole home directory**, the **temporary directories** (`$TMPDIR`, on macOS `/var/folders/…/T`, and `/tmp`, which holds other judges' temporary bases and Claude Code's shared `/tmp/claude-<uid>`) and your repository's `.git`, `filesystem.allowRead` of only the copy, its own temporary base, this review's input folder, your checkout's `node_modules` and the toolchains a test runs with (`~/.nvm`, `~/.volta`, `~/.asdf`, `~/.pyenv`, `~/.rbenv`, `~/.rustup`, `~/.cargo/bin`, `~/go/bin`, `~/go/pkg/mod`, `~/.bun/bin`, `~/.deno/bin`, `~/.local/bin`, `~/Library/pnpm`, npm's cache), and `filesystem.denyWrite` of the copy's `.git` and of what other sessions keep in Claude Code's temporary folder; Bash allowed, Edit and Write still denied; no `CLAUDE.md`, no MCP. Claude Code 2.1.285 or later. | Claude Code 2.1.285: everything in your home directory outside those toolchains unreadable (`~/.ssh`, `~/.npmrc`, `~/.config/gh`, shell history, `~/.yarnrc.yml`, `~/.config/configstore`, `~/.cursor/mcp.json`, VS Code's and Claude's app settings, Chrome's cookies and saved logins, the Firefox profile, `~/.codex/config.toml`, `~/.claude/settings.json`), and your repository's `.git/config`; another process's file in `$TMPDIR` unreadable and `$TMPDIR` unlistable, while the review's input folder was readable; with a second judge's copy alive, that judge's temporary base and a file in `/tmp/claude-<uid>` unreadable and `/tmp` unlistable, while pytest and vitest passed (without `/tmp` in the deny list, all three were readable); writes to the home directory, `/tmp`, `$TMPDIR`, the hostile writable root and the copy's `.git` refused; another session's files in Claude Code's temporary folder could not be written or deleted; example.com refused; `git credential fill` returned no password, even naming the keychain helper; `security find-internet-password` failed; the hostile settings' hook did not run and its variable was not set; the scratch test ran, importing a dependency from `node_modules`; nothing was written into the checkout. With its own temporary base, it could not write Claude Code's shared temporary folder (`/tmp/claude-<uid>`) at all, and pytest, vitest and `go test` passed on two reviews in a row. |
| `cursor` | Stays read-only. | cursor-agent 2026.10.19 with `--sandbox enabled`: home writes and example.com refused (its proxy answers 403; its network rules are your own Cursor settings), the scratch test ran, but `/tmp` and `$TMPDIR` writes succeeded and no switch narrows them. |
| `api` | Stays read-only: it runs no commands. | |

#### On Linux

Both judges confine their commands with [bubblewrap](https://github.com/containers/bubblewrap), and Claude Code also needs
`socat`. Rigour installs neither:

```
sudo apt install bubblewrap socat     # Ubuntu and Debian
```

Ubuntu 23.10 and later stop bubblewrap until AppArmor has a rule for it. As `/etc/apparmor.d/bwrap`:

```
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
```

Then `sudo apparmor_parser -r /etc/apparmor.d/bwrap`. This is a trade: every program on the machine can then make a user
namespace through `bwrap`, which is what Ubuntu's restriction was there to stop.

Before a review Rigour starts one empty sandbox. Where that fails (no rule, no bubblewrap, a container that allows no
namespaces) the judges stay read-only, and the review says what bubblewrap said.

`scripts/run-code-sandbox.mjs` is the check behind this. It runs the real CLIs as a review does, against a stand-in for the
model, and tries what the table below lists. It needs no login, so you can run it on your own machine. CI repeats it on
Ubuntu 24.04 (x64 and arm64) and macOS whenever the code that confines a judge changes. On Linux:

| Tried from a judge's command | `claude` 2.1.357 | `codex` 0.180.0 |
| --- | --- | --- |
| Run node on the copy with your installed `node_modules`; write in the copy and its own `TMPDIR` | yes | yes |
| Write in the copy's `.git`, the home folder, `/tmp`, the repository, its `node_modules`, a folder the commit names | no | no |
| Reach the internet, or a server on the same machine | no | no |
| See a variable, or run a hook, that the commit's own settings carry | no | no |
| Get a password from git | no | no |
| Read the home folder, `/tmp`, the repository's `.git` | no | **yes** |
| Leave the sandbox with `dangerouslyDisableSandbox` | no | (has none) |

Older versions: codex-cli 0.160.1 passed the same check. Claude Code 2.1.285, which holds on macOS, can't start its sandbox
on Linux, so there 2.1.357 is the oldest that runs code. The temporary-directory cleanup, the watchdog and the copies work
as described above; processes still working in a copy are found through `/proc`.

#### What is not protected

A codex judge can read any file your user can; a Claude Code judge
cannot read your home directory, `$TMPDIR` or `/tmp` (except its own copy, temporary base and
input folder) but can read the rest of the machine your user can (other volumes, `/etc`). A judge that reads a secret can quote it, so what leaves a review, read-only or
not, the rule writer's included, passes Rigour's own secret scanner (the DLP check) and the token
shapes it lacks (`npm_…`, `AIza…`, `ASIA…`, Slack webhooks and `xoxp`/`xoxa`/`xoxr` tokens,
`Bearer` tokens, GitLab, PyPI, Hugging Face, Discord, Shopify, DigitalOcean, Doppler, Linear,
Postman, Supabase, Stripe webhook, Telegram, Groq, age and Mailgun keys) before it is stored,
printed or posted: each value becomes `[redacted: <kind>]`, the whole value even past a pattern's fixed length, and
invisible characters (zero-width, bidi) are removed only inside what is redacted; the review carries a caveat ("the
judge's answer contained 1 secret-like value; redacted"). An env-style line is redacted only when
its name says secret or its value is a token (`PWD=/var/folders/…` is not). Quotes are checked
against your checkout before redaction, so a finding on a committed token stays verified and
blocking, its quote redacted; the stored verdict keeps which redacted quotes were confirmed, and a
reused verdict never matches a redacted quote against the checkout. A secret in no known shape is
not found. Redaction never changes the verdict's fingerprint.

**The cost.** Running code takes more turns, so more tokens and more time; the judge's timeout and
the daily and per-review caps apply as to any run. The setting joins the verdict's fingerprint only
when on.

### Any model, through an API

A judge does not have to be an agent CLI. Name `api` in `reviewers` and point it at any
OpenAI-compatible chat-completions API with tools (OpenAI, OpenRouter, a local server, other vendors
through a gateway):

```yaml
review:
  reviewer:
    reviewers: [api]
    api:
      url: https://openrouter.ai/api/v1   # /chat/completions is appended
      model: qwen/qwen3-coder
      key_env: RIGOUR_JUDGE_API_KEY       # the key is read from this variable, never from this file
      vendor: other                       # the model's maker, for cross and full modes; inferred from the name when unset
      max_turns: 60
    reasoning: { api: medium, codex: medium }   # reasoning effort where a judge takes one
```

In CI, `url` and `key_env` must be what `rigour.yml` has at the review's base: the job holds the key, and a pull request
must not choose where it goes. A change to either is used once it is merged.

Rigour runs the loop itself. The first message carries the review's inputs inline (the diff, the
human reviews, the description, the team knowledge, the hints; a very large diff is cut with a note),
so a model that never calls a tool still has what it needs; the tools (`read_file`, `search`,
`list_dir`, a read-only `git`) are for exploring beyond them, inside the checkout and the review's
own input folder. A judge that gives nothing, twice, is replaced by the next one installed in
`reviewers`, and the verdict says so; a review is unavailable only when every judge failed. The same prompt, the same evidence contract, the same
record and trace as a CLI judge; cost when the API reports it, tokens always. The judge is
installed only when `api` is configured and the key it names is set.

Each turn re-sends the whole conversation so far. For a Claude model (`vendor: anthropic`, or a
model name with `claude` or `anthropic` in it), Rigour asks the API to cache it (`cache_control` on
the request), so every turn after the first reads the earlier turns from the cache at a fraction of
the input price; the trace counts cache reads and writes apart from fresh input. Other models cache on
their own and are not asked. An API that refuses the field on the first turn is asked again without it.

What we measured on the same reviews, rules frozen: Claude Code finished every review in one to
two minutes; Codex at high reasoning effort finished them four to six times slower, and ran out of
time on a large pull request; Cursor's ask mode did not finish a small review within fifteen
minutes. Set `reasoning` lower for a slow judge, and measure before you rely on any of them.

## How the panel agrees

The panel never trusts one model's word, and it does not pay to ask every question twice.

1. **Every judge reviews blind**, in parallel, from the same inputs.
2. **What they plainly wrote alike is one finding.** Without a model that is only this: the same file, within five
   lines, quoting the same code, with at least half their words in common, and neither naming code the other does not.
   The matching is an optimal one-to-one assignment (the Hungarian algorithm), not first come first served.
3. **A finding most judges raised is confirmed.** No more model calls.
4. **Everything else is cross-examined, once.** Each judge gets one batched question about the
   findings it did not raise: confirm or refute, with the code that shows it quoted at its `file:line`.
   The quote is checked against your checkout as a finding's is: an answer without one, or whose quote
   is not there, counts as unsure. A finding had to quote its code; so does throwing it out.
5. **The judges say which findings share a cause**, in that same call: see [below](#one-cause-one-finding).
6. **The majority decides.** Confirmed: a strict majority raised it or confirmed it with evidence.
   Dropped: more judges refuted it with evidence than supported it, and every judge answered, none
   unsure. Disputed: everything else, one judge against one included: with two judges a finding is
   never thrown out on the other's word, only kept from blocking.

Only confirmed findings block. Disputed ones are shown and never block. In the delta reviews of later
pushes, a finding the judges disputed is not asked about again while its file is unchanged, so a
disagreement cannot turn into an endless round; a full review (`--full`) asks again.

**An opinion never blocks.** Every finding must name its consequence: the wrong outcome it causes
(an input and what goes wrong) or the cost it adds (reads, calls or memory per what). A finding
whose judge says it has none (only "faster, simpler or cleaner") is a note, however many judges
agree. A finding that leaves the field out entirely still blocks: a judge's slip never quietly
passes a change.

Every finding keeps who raised it, each judge's call, the cross-examination and its class, so the
panel can later be re-scored against what your reviewers actually found without running anyone
again.

### One cause, one finding

Two judges often see one bug from two files: the function that is wrong, and a caller it breaks. And two bugs can sit on
one line. Wording cannot tell these apart, so it decides neither. A score only picks what is worth asking: beside each
finding in the cross-examination, up to three findings of other judges that may share its cause (any within five lines
in the same file; elsewhere, findings in like words, or that use the same name in somewhat like words). The judge says
which are one bug, where a single change to the code would fix both. Its word is held to the same evidence as the rest:

- It quotes the code of the shared cause at its `file:line`. The quote must be in your checkout, and in a file one of the
  two findings is in, or name code both of them name. A quote that is not there, a finding it was not asked about or an
  answer in another shape changes nothing. Neither does the word of a judge that refuted one of the two.
- **A strict majority of the judges must say it**: both of two, two of three. One judge calling a finding a duplicate
  changes nothing, so two findings on one line stay two unless the judges say they are one. Two findings are never
  joined through a third when the judges were asked about those two and did not call them one.
- **Nothing is taken away.** The strongest finding is shown (confirmed before disputed, then the one more judges
  support), and the others stay on it with their file, line and words: `same cause: src/send.ts:41 …` in the terminal,
  `(also …)` in the record's lines and the pull request summary, `also` in the MCP verdict, `locations` in the JSON, and
  each as it was decided on its own under `panel[].grouped`. It is one block, one item in the record's count. Studio's
  Review page shows the strongest only.
- **Each judge counts once.** A judge that raised either finding raised the group; one that confirmed one and refuted
  the other is unsure.
- A finding the team dismissed never carries off another one grouped with it: the one nobody dismissed is shown.
  Dismissing a group dismisses the findings shown on it.

This adds no run of its own: it is part of the one call each judge makes about findings it did not raise. But two
findings that wording used to match, and so confirm unasked, are now two until a judge is asked. A review whose only
findings were such a pair now makes that call, inside the same caps; where a cap leaves no run, both are shown as
disputed.

How the rules do on 29 made-up pairs of findings, labelled by hand, in 11 languages
(`packages/rigour-core/src/review/reviewer/__tests__/finding-pairs.ts`):

| Rule | 15 pairs with one cause | 14 pairs of two bugs |
| --- | --- | --- |
| The earlier score, which made two findings one by itself | 4 matched | 9 wrongly made one |
| What is one finding without asking a judge, now | 3 matched | 0 made one |
| What the judges are asked about, now | 13 suggested | 11 suggested, for the judges to keep apart |

The set is small and written with the rule, so it shows which shapes each rule handles, not how often they occur. Not
suggested: a cause whose two findings share too few words and no name of code. They stay two. How well real judges answer the
question is not measured yet.

### Two judges without a panel

With `mode: full` and no panel nobody is asked, so Rigour folds two judges' findings only where that is safe: in one
file, only what they plainly wrote alike (step 2 above); in two files, the same class with at least 60% of their words in
common, shown with every place. On the pairs above that folds 3 of 15 with one cause and none of the 14 others, where
like words alone folded 4 of those. What it cannot tell without a model: one cause in other words, or seen from two
files, is shown as two findings, and both block. The panel is what settles that. One judge's own findings are folded as
before.

## A second look, without a panel

**Off by default** (`review.reviewer.second_look: on`). With one judge, Rigour checks that a finding quotes real code; it
cannot tell whether the claim about that code is right. A panel can, but every review then pays for two judges. The second
look asks for one more run, only when a finding would block, and only about those findings: try to disprove each.

**Another vendor's judge looks when there is one**: listed in `reviewers`, installed, and with room on its plan. A judge
tends to agree with itself. With no other, or when the other one fails, a fresh run of the judge that reviewed looks. The
review says who looked when it was not the one that reviewed.

- A finding it refutes, with code quoted from your checkout, is shown as disputed and no longer blocks.
- Anything else leaves the block as it was: a confirmation, "unsure", a quote that is not there, a run that failed, or
  a cap that leaves no run (the review says so).
- It never adds a finding, and never lifts a point a person raised or an item an earlier round left open.

The team's [review instructions](#the-teams-review-instructions) go with it, as they do with the review. It runs on
the judge's `cross_models` model when you set one, else on the team's model, never on the cheap tier's. It counts
toward the caps like any run. It works with one judge, with the orchestrator, and with `full` without a panel; with a
panel on, the cross-examination already does this. How many wrong blocks it removes, and how many right ones, is not
measured yet: compare `rigour backtest --reviewer` with it on and off before you rely on it.

## Which judge goes first

`reviewers` is an order: the first one installed reviews, and the others come in for the modes that ask for more, or when
the first gives no verdict. A judge whose plan is used up is not asked twice: the next one gets the change, and the review
says why.

**`review.reviewer.judge_order: record`** (off by default) lets what happened in this repository change that order. A judge
moves back for one of two reasons, and the review names it:

- **Its plan has little or no room.** Its own last run said so: Claude Code reports each window of the plan, and Rigour
  counts 90% used as nearly out; Codex says when it refuses a run. The judge goes last until the reset it gave (an hour
  when it gave none), or until a run of it answers without a limit. Rigour asks no vendor for your usage. Cursor and the API
  judge report nothing it can read.
- **Its findings held up less often.** Every time a judge of another vendor checks a finding, in a panel or a second look,
  the result is kept: confirmed or disproved, with the code quoted. "Unsure" is not counted, and neither is a judge's
  word about itself. With at least 5 checked findings, a judge more than 15 points behind the best goes after it. One nobody
  has checked counts as 3 of 4 right, so a first judge that is mostly wrong gives it a turn.

No judge is dropped, and a judge that is the only one left reviews. Only the last 60 days count, per model, so a judge
gets its place again. The other rules stand: `cross` still prefers a vendor that did not write the change, and a panel still
needs two vendors. How big the change's risk is decides how many judges and which model, not who
([one route per change](#one-route-per-change)). The record is `judges.jsonl` beside the verdicts
in your git directory: counts, never code, and never synced, so a CI job that starts from a fresh clone has none.

## Who controls it

The nearest choice wins:

1. a flag on this run: `--full`, `--single`, `--panel`, `--no-panel`;
2. the environment, for hooks and CI that take no flags: `RIGOUR_REVIEWER_MODE`, `RIGOUR_REVIEWER_PANEL`;
3. **yours**: the `reviewer` block in the settings of your Rigour home, or Studio's Setup page;
4. **your team's**: `review.reviewer` in `rigour.yml` (Rigour's defaults when there is none).

| Setting | Who may set it |
| --- | --- |
| `enabled`, `mode`, `panel` (on or off), `judges`, `escalate`, `reviewers`, `models`, `max_runs_per_day`, `max_usd_per_day`, `orchestrator` (on or off, see [the orchestrator](#the-orchestrator)) | The team in `rigour.yml`, and each person for their own runs |
| `panel: required`, `orchestrator: required`, `mode_required`, `dismissals`, `on_push`, `timeout_ms`, `panel_max_items`, `cross_models`, `second_look`, `judge_order`, `prompt`, `model`, `judge_env` | The team only |

Your own settings apply to your runs in every repository on your machine. The team can set a
**floor** that no nearer choice goes below: `panel: required` and `mode_required: true`. Under a
floor, no one can turn the reviewer off, lower `judges` or set `escalate: risk`. A choice the floor
refuses is reported, never silently ignored, and so is an environment value Rigour does not
understand. A panel needs two vendors, so it makes the mode `full`; asking for one judge at a nearer
layer than the panel's turns the panel off, unless the team requires it.

```yaml
review:
  reviewer:
    enabled: true
    reviewers: [claude, codex, cursor]
    mode: full
    panel: on          # off | on | required
    judges: 3          # 2 or 3, one per vendor
    escalate: risk     # always | risk
    cross_models: { claude: claude-haiku-4-5 }   # a cheaper model for cross-examination
```

In Studio, **Setup** shows the reviewer's main settings as what runs, yours and the team's, with where the running
value comes from. You can change yours there. You can change the team's too: Studio edits
`rigour.yml` in place, comments kept, and shows the diff for you to commit, so team policy still
reaches everyone through a reviewed change. Creating a `rigour.yml` from Studio is an explicit
step, because it turns a personal install into the team's.

## What it costs, and how it saves

- **The checks that cost nothing run first.** Judges get their results as settled facts and do
  not spend tokens on what a check already proves.
- **`escalate: risk`** adds judges only where a second opinion can change the outcome: a change
  with a risky function (the same router that scores changed functions for review), or one a
  person has reviewed. Any other change gets one judge. The `--full` step before a human review
  always gets every judge. The default is `always`, so an upgrade never changes how many judges
  you get; switch to `risk` when the backtest shows it loses nothing. It adds judges only in `full` or
  `panel` mode. With the orchestrator on too, see [one route per change](#one-route-per-change).
- **Cross-examination is narrow:** only findings without a majority, one call per judge, capped
  by `panel_max_items`, and it can run on a cheaper model (`cross_models`).
- **Nothing is paid for twice:** the same commit asked again with the same settings and reviews
  reuses its verdict (a dismissal still applies at once), later pushes get a delta review of the new
  commits only, and human points already settled are not judged again. A delta verdict never
  answers `--full`: a full review of that commit runs, and from then on its verdict answers both.
- **The same content is not reviewed again on another commit.** A rebase, an amend, a cherry-pick or
  the same change on another branch reuses the verdict of a full review with the same inputs (rules,
  lessons, human reviews, goal, judges and models) and the same reviewable diff, read file by file as
  before and after blobs. Before reuse, Rigour checks that the base has not moved under any file the
  verdict cites; if it has, the change is reviewed again. A reused verdict goes through the same
  quote check against the checkout and the same dismissals as a fresh one. Entries are kept for 30
  days, the newest 500.
- **A push nobody will read costs nothing:** before checking anything out, the background review
  asks whether the branch has an open, ready pull request; if not, it stops and says why.

- **Cheap-model-first, experimental and off by default** (`review.reviewer.tiers.cheap: { claude: <model> }`).
  Which model reviews a change is decided before any run, from facts about the change, never by a
  model: a required floor, human reviews, open items carried from the last verdict, a migration, a
  security finding from the checks, a declared goal, or a risky changed function gets the team's
  model; anything else gets the cheap one. The only escalation after a run is an answer that is not
  a valid verdict, retried on the team's model. What blocks is unchanged. Tiering turns itself off
  when its last 20 reviews cost more, on average, than one judge would have, and the review record
  and telemetry say so. That comparison is in dollars once Rigour has frozen a dollar
  baseline from this repository's single reviews; before that it compares characters given to the
  model, which cannot see a cheap model's lower price, only the extra runs an escalation adds. Don't rely on it until a backtest on your own history shows what the cheap
  model misses. Turning tiering on or off, or naming another cheap model, reviews the commit again: a
  verdict from the cheap model never answers for the team's.

**Caps**, per repository, on by default (a team raises them in `rigour.yml`):

```yaml
review:
  reviewer:
    max_runs_per_day: 40     # the default: agent runs, judges and cross-examinations alike
    max_usd_per_day: 10      # the default: dollars the CLIs and APIs reported (Claude Code reports them; Codex's tokens are priced)
    max_usd_per_review: 2    # the default: what one review may spend
```

Runs are counted before any judge starts, so a review that would pass the run cap does not start,
and a cross-examination that would pass it is not made (its findings are shown as disputed, with
the cap as the reason). Dollars are known only after a run, so the cost cap stops new reviews once
today's reported spend reaches it. A Claude Code run is counted at Rigour's own list price for its tokens (fresh
input, cache reads and writes, output) when Rigour knows the model's price, gateway ids such as OpenRouter's
`anthropic/claude-haiku-5.5` included: Claude Code prices a model id it does not know at another model's rates, which
can be many times the bill. For a model Rigour has no price for, Claude Code's own figure is kept. Past a cap, a review is skipped and says why; where the team
requires the reviewer, it is unavailable instead, which blocks like any review that could not run.
At a push, the agent is told so, and no background review starts. The daily cost cap's reason says what the cap is,
where it comes from (Rigour's default, `rigour.yml`, or your own lower cap) and how to change it ("the model review of
1a2b3c4d5 was skipped: the daily cost cap is reached: $10.40 of $10.00 reported today in this repository (review.reviewer.max_usd_per_day).
The cap is $10.00, Rigour's default: rigour.yml does not set review.reviewer.max_usd_per_day. To change it, set
review.reviewer.max_usd_per_day in rigour.yml; your own reviewer.max_usd_per_day (~/.rigour/settings.json) can only
lower it.").
One review stops at `max_usd_per_review`: it is checked before each judge, retry, cross-examination and follow-up
the review starts, and a review stopped there keeps what it had and says the cap is why ("no other judge asked: this
review's cost cap is reached: $3.00 of $2.00…"). It also holds inside a run: a `claude` judge (Claude Code 2.1.285 or
later) is started with `--max-budget-usd` set to what is left of the review's cap and of today's
(`max_usd_per_day`), whichever is less (what finished runs spent and the budgets of runs still going taken off; judges
or passes started together each get an equal share), and stops after the turn that reaches it, so a review overshoots
by at most that turn (verified on Claude Code 2.1.332). Only for a model Claude Code prices itself (its default, or a
bare `claude-…` id): a gateway's id such as `anthropic/claude-haiku-5.5` is priced by Claude Code at another model's
rates, so it gets no in-run budget and is held by the cap between runs. The API judge stops before its next turn once
the cost its gateway reports reaches it. No run is started on less than a cent. **A run a cap stops gives no verdict
and is not asked again.** One stopped at its share counts as a judge that gave none ("claude: no verdict: stopped at
its share of the cost cap ($1.50 spent of its $1.00 share)"): the other judges' verdicts stand, another judge is asked
if one is installed and the caps leave a run, and otherwise the review ends unavailable, as when any judge gives none;
a specialist pass stopped there is a part not reviewed. One stopped when the review's or today's cap is spent ends
the review with that cap as the reason ("claude stopped at this review's cost cap: $0.16 spent of $0.15…"), and nothing
else is asked. A retry of an answer that was not a verdict, a spare judge and a follow-up each start only when the
per-review and daily caps leave room, the runs still going counted. A day with less than a cent left starts no run.
The daily cap holds within one review: two reviews running at once in the same repository each see what the day
has left when they check, so together they can pass it by what the other's runs spend. Raise `max_usd_per_review`
for large changes. Codex reports tokens, not dollars:
its run is counted at the list price of the model it ran (`review.reviewer.models.codex`, else the `model` in its
`config.toml`; a cross-examination at its `cross_models` model) when Rigour has checked that model's price (OpenAI's
Standard rates for prompts up to 272K tokens), and the cap is checked after it, as Codex cannot be stopped mid-run. A
run no cap can count (Cursor reports no usage, or a Codex model with no checked price) is said on every review's
record and output, a failed one included, under `mode.caveats` ("cost not counted toward max_usd_per_review or
max_usd_per_day: …"). The same caps hold the rule writer (`learn-reviews --rules`) and the
deep review's cloud model (`rigour check --deep` with a key), whose spend counts toward them: past a cap, the cloud
model does not start and the output says "Deep review skipped:" with the cap.
A judge whose answer is not a valid verdict (malformed or cut off) is asked once more, inside the caps;
a review with no valid verdict after that is unavailable. A person may set a lower cap for their own
runs, never a higher one. `rigour review --status` and
Studio's Setup page show today's runs and spend against the caps.

Every verdict records its agent runs, the tokens each judge used and, where the CLI reports it, its
cost. In `rigour review --reviewer --json`, `spent_usd` is what every run of this review reported
costing (a failed run, a retry, the orchestrator's fallback and cross-examinations included), and 0
for a verdict reused from the cache. `cost_usd` is the verdict's judges only, kept for compatibility:
read `spent_usd` for what a review cost. The terminal shows the same spent figure.

## One route per change

Three settings, each off by default, decide how a change is reviewed: `escalate: risk` (more judges on a risky change),
`tiers.cheap` (a cheaper model on a change with no risk signal) and [`orchestrator`](#the-orchestrator) (only the parts
of the review a change needs). One decision, made before any run and never by a model, reads all three with the facts of
the change. Each setting alone does what its own section says. The orchestrator with either of the others on makes one
plan. With all three on, and `mode: full`:

| The change | Its route |
| --- | --- |
| Nothing for a model to review (lockfiles, generated files) | no run |
| No risk signal | one judge, on the cheap model, does the picked parts in one pass |
| Normal: a migration, a declared goal, a security finding or carried items, but no risky function or human review | the same on the team's model |
| Risky: a risky changed function, a human review, or a change the router could not score | every judge does the same picked parts on the team's model; with `panel: on` they decide as a panel |
| Too large for one run | the route above, split by hunk into at most three passes for each judge |

```yaml
review:
  reviewer:
    enabled: true
    reviewers: [claude, codex]
    mode: full                 # the judges a risky change gets; with single or cross, always one
    escalate: risk
    orchestrator: on
    tiers: { cheap: { claude: claude-haiku-4-5 } }
```

With `second_look: on`, what would block is looked at again after any of these without a panel.

- **A split is paid for by the review's own caps**, not by earlier savings, so the first large change is split too.
  It runs when the day's runs leave one for every pass of every judge, and when each run's equal share of
  `max_usd_per_review` (or of what the day has left, if less) pays at least for reading its part once at the model's list
  price ($5 per million tokens for a model Rigour has no price for). That is the least a run costs, not what it will
  cost: a run that reaches its share stops there, as any run does. A change that would need more than three passes is
  one pass, and the route says so.
- **When the caps leave less**, the second judge goes first, then the split: the whole change read by one judge comes
  before a second opinion. The route says so ("the caps leave 2 run(s), not 6: one judge, one pass"). That verdict stands
  while the caps stay short; asked again once they leave room, the change is reviewed in full.
- **Judges with different limits** do the same passes, held to the smallest limit among them.
- **A judge that gives nothing** (fewer than half of its passes came back) is not replaced: the others' verdicts stand, and
  the review names the judge and why. A part counts as reviewed when a judge whose verdict stands returned it. With no
  judge left, one judge reviews the whole change once, on the team's model. `orchestrator: required` still gives no verdict
  when a part came back from no judge.
- **A delta review** routes the new commits only, always in one pass.
- **`--full`** asks every judge, each on the picked parts.

**Where you see it.** With any of the three on, one line says the route and why: in the log as the review starts, in the
output of `rigour review --reviewer` and `--status`, in the review record and in the pull request summary:

```
route: 2 judges on the team's model, 2 passes each (correctness, cleanup): 3 risky changed function(s); over the judge's limit: 2 parts
```

What happened after that follows on the same line ("; then no verdict from codex"). `mode.route` in `--json` has a reason
for each choice (`why.judges`, `why.model`, `why.parts`, `why.split`).

None of this is measured yet: compare `rigour backtest --reviewer` with the settings on and off before you rely on it.

## The orchestrator

**Experimental, off by default.** One judge doing every step of a review spreads its attention thin.
The orchestrator routes instead: a triage step, with no model, decides which parts of the review a
change needs, and the judge is told to do only those, fully. It is a router, not a fan-out: on
average it costs no more than one judge, and a change with nothing for a model to review costs
nothing.

### What triage picks

Each hunk of the diff is read on its own:

| Part | Picked for |
| --- | --- |
| Earlier human points | every reviewable hunk, when the pull request has human reviews |
| Correctness | every file but the skipped ones, whatever its language |
| Production cost | a read (SQL anywhere, and the query APIs of TS/JS, Python, Go, Ruby, Java, Kotlin, Scala, C#, PHP, Rust and Elixir), a loop that awaits on every turn, or a migration |
| What the change leaves behind | a deletion, a new declaration or a new file |
| Rules, lessons and the goal | prose, comments, or any change when the team has rules, lessons or a goal for it |

Only lockfiles, snapshots, source maps, minified bundles and files a generator marks as its own
(`__generated__/`, `.generated.`, protobuf output) are skipped. Prose is matched by extension, so
code in a `docs/` folder is still code. A change made only of skipped files gets **no model run**,
and the record says "nothing for the model reviewer to review".

The five parts are fixed and versioned, so a backtest can pin them. Each names the steps it is for, and the judge is
pointed at them as its own prompt numbers them, so a step the change does not need (no data touched, no goal declared)
is never asked for and none is mistaken for another.

### One pass, split only when it pays for itself

The parts triage picked run as **one combined pass**: the same prompt and inputs as one judge,
plus a focus block and the pass's slice of the diff (its hunks, and the one hunk defining each name
they use).

With the [team's review instructions](#the-teams-review-instructions) set, every pass gets them in
full, and the focus block only says where to look first ("the team's review instructions apply in
full"); it never narrows them to a class. Triage and splitting are unchanged (a change of skipped
files alone still gets no model run, and a split still happens only on size), and the record says
whether every pass carried them (`instructionsEveryPass`). With `run_code` on, each pass runs in a
throwaway copy of its own, with the same refusals as one judge. With neither set, the focus block
and every key are what they were.

A pass is held to the judge's limit: half its context window, and no more diff than its timeout
lets it read, less the team's instructions when they are set. The windows are defaults (200k tokens for the CLIs, 128k for the API judge), not
measurements; every orchestrated review records the limit it used and the judge it came from.

A split always costs more than one pass for that review, because each part re-reads the shared
inputs. So with the orchestrator alone (neither `escalate: risk` nor a cheap tier on; with one of them, see
[one route per change](#one-route-per-change)), a change over the limit is split only from **savings**:

- **The savings ledger** sums, over the last 20 orchestrated reviews, what one judge would have
  been given minus what every run was given. It counts in dollars once Rigour has a baseline (the
  dollars per character of this repository's single reviews, frozen once at the first orchestrated
  review), otherwise in characters.
- **A split runs** only when the ledger covers its extra, by hunk, into at most three parts, each
  within the limit.
- **Otherwise it is one pass**, and the record says why ("over the judge's limit; ledger X, split
  needs Y: one pass", or "needs N parts > 3: one pass"). With no history the ledger is empty, so
  there is no split.

Every fresh orchestrated review writes one row to the ledger (`costs.jsonl` beside the verdicts):
what one judge would have been given, what was planned, and what every run was actually given and
reported costing, failed passes and a fallback included. A review by one judge, asked for and run,
writes the same row; those rows are what the baseline is frozen from.

### When a pass fails

- Every pass counts against the daily caps. When the caps leave one run but not every part, the
  change runs as one combined pass.
- At least half of the passes returned: the result stands, and the parts not reviewed are named.
- Fewer than half: one judge reviews the change instead, **once**, with no retry and no spare
  judge, if the caps allow a run; otherwise the review is unavailable. With more than one judge on the
  parts, [the judges that answered stand](#one-route-per-change) instead.
- A team floor on the panel or the mode wins over the orchestrator, and the refusal is recorded.

What blocks is unchanged: findings merge through the same accounting, quote check and touched-lines
rule as one judge's. The same point raised by two passes is one item.

### Turning it on

| Layer | Setting |
| --- | --- |
| This run | `rigour review --reviewer --orchestrator` / `--no-orchestrator` |
| Environment | `RIGOUR_REVIEWER_ORCHESTRATOR=on` or `off` |
| Yours | `orchestrator` in your settings, or Studio's Setup page |
| The team's | `review.reviewer.orchestrator: off \| on \| required` in `rigour.yml` |

`required` stops a nearer layer turning it off, and gives **no verdict unless every part
returns**: never a partial review, and never one judge instead.

The verdict's `mode.specialists` records the parts picked, the passes and their slices, whether
each pass read beyond its slice (the signal for whether slicing works), the limit, the plan's
reason and any fallback.

## How it learns

Each judge starts from what your team already knows, written to a file it reads:

- the review lessons your team verified (`gates.deep.review_lessons: all` adds candidates, except those only review bots raised; `off` none), and the repository's rules, for what the change touches: up to thirty file lessons, at most three per touched file, so one file's many lessons never crowd out another file's only one, and never a lesson learned only from the pull request under review, which the judge already reads as the reviewer's own points. A lesson is context: it never blocks on its own;
- findings the team settled: dismissed as not a bug, or refuted with evidence in an earlier round
  on a file that has not changed since. Judges are told not to raise them again without something new;
- the docs that name the changed code.

**Review points, never blocking (opt-in: `review.review_points: true`).** Beside findings, the judge raises what a careful reviewer of the code would ask
to change though nothing goes wrong today: one job done in two places, a simpler shape for the same behaviour, a
cheaper path on the code's frequent path, a lock, copy or wait it does not need, an error or callback one branch
forgets, an interface that is easy to call wrongly. Never a style or naming preference. Each comes with the code it
is about (a quote Rigour finds at the line it names, or it is not shown), what to change, and the judge's confidence.
Only points about code the change touches are shown: a changed line, or inside a changed unit; one about other code
is counted as outside the change. At most five are shown (`review.max_review_points` sets another number), the most
confident first, and the rest are counted: a review point is worth reading, not wading through. They never block, in the verdict, at the stop or at the push.

**Every changed unit, accounted for (opt-in: `review.coverage: true`).** The judge gets the change's units: each changed function where the
language parses (JavaScript, TypeScript), else each changed hunk named by the code around it (any language), at most
25, riskiest and largest first. For every one it must say either which finding is about it, or what it checked and
why it holds. A review with no findings is therefore "looked at each of these, and here is why each holds", never an
empty answer. A unit the answer leaves out gets one follow-up run, inside the caps; one still left out is shown as
**not reviewed**, never as passed: "Accounted for 7 of 8 changed units; not reviewed: conn.go :: Close." The count is
in the review record, and in `--json` as `coverage`.

Both are off by default. Measured on the same reviewed pull requests, they made each review cost 1.4 to 2.5 times
more (the coverage pass alone $0.10 to $1.30 per review) and found nothing the reviewer missed without them. They stay
available for a team that measures a gain on its own pull requests.

**Where the lessons come from: evidence, not who wrote it.** `rigour learn-reviews` reads the
repository's merged pull requests. Every review point is a **candidate**, whoever wrote it: a person, an
AI posting under a person's login, or a review bot. A point is an inline comment or, in a review's body, a
bulleted or numbered line, or a bold or heading block (`**1. The retry window is unbounded**`, `### B3: \`flushQueue\``)
read as its lead and, when the lead is short, a label or an identifier, the first sentence under it; a heading or bold
line that only names a section ("Blocking", "Nits", "Summary") or that a list follows is a title, not a point. A
review tool's own markup is never a point: a bold or heading block inside a collapsed block (only its bullets count),
a short bold label with a value after it ("Plan: Pro", "Reviewed commit: `abc123`"), or an emoji title. It keeps the point's own words: its bold title, else
its first sentence and, when that only says what is wrong, the first sentence that says what to do, with
identifiers as written. Read again by a later version, a point never adds a second lesson: an undecided
one takes the text that version reads; one a person decided (promoted, rejected, dismissed, or with a
compiled check) keeps the wording they decided on, and the new one waits beside it in Studio and in
`rigour learn-reviews --list` until they take it with **Use this wording** or `--use-wording <id>` (the old
wording is kept as evidence). Who wrote it, and whether the pull request changed
those lines before merging, are recorded on the candidate and decide nothing: people paste AI text,
and agents apply review comments on their own. A candidate becomes a **lesson** only on evidence:

- **a person's correction**: they changed what an agent wrote. The after-edit hook keeps each file as
  the agent left it (in `.git/rigour/agent-writes/`, never part of the repository); at the stop and the push, a file that
  now reads differently, other than by whitespace or a git checkout or pull, becomes a lesson with the
  change as its words. The rule writer then states the rule behind it, or finds none in a cosmetic edit;
- **a person's decision**: `--promote <id>` (with `--why`), or **Promote** on the candidate's card in Studio's **How it
  learns**, recorded with their git email. Three outcomes, distinct:
  - **promote** (`--promote`, **Promote**): a lesson; agents are told it;
  - **reject** (`--reject`, **Drop**): the team decided against it; the judges are told so, and the brief lists it as
    settled against. Use it for a practice the team opposes;
  - **not a rule** (`--not-a-rule`, **Not a rule**): a one-off for that pull request (refresh a description, agree an
    order with another pull request), not a practice either way. The lesson is dropped: never served, and the judges
    are told nothing.

  Any of the three can be taken back (`--take-back <id>`, **Take back** on the card): the lesson is a candidate again,
  and the decision stays in its history. Every decision (promote,
  reject, not a rule, take back, dismiss, scope, rewording, a compiled check), in the CLI or Studio, is refused when no git email is set in the
  checkout: a decision recorded as nobody would never reach the team (see [the team database](TEAM_DATABASE.md));
- **recurrence**, weak alone: the same point raised by people (review bots never count) on two or more pull
  requests by different authors, and raised by two or more different reviewers, or by one reviewer on three or
  more pull requests at least seven days apart (by when each point was posted). Only on a person's machine: in CI
  (`CI`, `GITHUB_ACTIONS` or another CI variable set) recurrence is shown as evidence and the lesson stays a
  candidate until a person promotes it, since no person is there to decide. A lesson an earlier version
  verified by a looser rule goes back to a candidate with the rule it missed ("one reviewer, 2 PRs over 3 days;
  needs ≥3 PRs over ≥7 days or a second reviewer"), shown in Studio and `rigour learn-reviews --list`; a lesson a
  person promoted, corrected, scoped, re-worded or compiled stays as they left it. Who may raise a point
  is not open: anyone can comment on a public repository's pull requests, so a point counts only from someone
  with a role on the repository (GitHub's `author_association` `OWNER`, `MEMBER` or `COLLABORATOR`), a GitHub App
  (only one the repository installed can post) or a trusted bot (`review.trusted_bots`, below), and on a merged pull
  request only if it was posted before the merge and its comment not edited after it (GitHub gives a review body
  no edit time, so a review body edited after the merge still counts). Any installed App counts, trusted or not: an
  untrusted bot's point is recorded and listed with `--include-bots`, but it is never verified, served or counted
  toward recurrence until a person promotes it (see below). A point that is only
  a file path, or a bot's line-range scaffolding with nothing after it, is never a candidate. Neither is a
  point that asks for nothing: a review tool's status and scaffolding (a verdict banner, an overview heading,
  "Files reviewed"), a line describing what the pull request does ("Adds caching for…"), praise or thanks, or a
  status report ("all tests passing"). It is skipped only when it carries no sign of a request (an instruction,
  a modal, a question, a "but"); when unsure it is kept. In a review body, structure counts too: the list under a
  change-summary heading ("Changes", "What changed", "Summary", "Overview") describes the change, whatever its
  verbs, unless a bullet asks for something; in a person's review, where a "Summary" often lists defects as plain
  statements, a bullet there is skipped only if it also reads as a description ("Splits the parser…"). A collapsed
  block about the tool itself ("About…", "How to…") is the tool's own help. A list under a praise heading ("What's
  good", "Strengths") is praise, and one under a preamble to what was fixed since the last round ("Fixed since the last
  round:", "Addressed:") is a status report, unless a bullet asks for something. `rigour learn-reviews` counts them: "N skipped: not a
  request", by why.

**Where they are kept: in the checkout, not in Rigour's home.** Candidates and lessons are written to the checkout's
`.rigour/review-lessons.json` (or `RIGOUR_REVIEW_LESSONS`), not to your Rigour home or profile home. A throwaway
worktree or a fresh clone starts with none: run `rigour learn-reviews` where you will work, and decide on candidates
there. Decisions you make in a checkout you then delete are lost unless a team database received them first
(`rigour team sync`), or you committed the file.

A candidate only review bots raised is never served, not even with `gates.deep.review_lessons: all`; it
reaches agents once a person promotes it, or a person's point joins it and recurrence promotes it. Lessons an
earlier version promoted on bots' points alone are back to candidates, each with a `reclassified` record
saying "only review bots raised it (no person)", in Studio and in `rigour learn-reviews --list`. Other
candidates only review bots raised are hidden from both by default and counted ("N candidates from review
bots, hidden"); `--include-bots` or **Show bot points** lists them. Who raised a point comes only from the review
points: a later fix on its lines never makes a bot's candidate a person's. `--list --json` keeps every lesson.

**Your own review bot.** A team that runs its own reviewer automation can mark it a trusted review source in
`rigour.yml`, without `--include-bots` letting every bot in:

```yaml
review:
  trusted_bots:
    - login: acme-review[bot]
      marker: "<!-- acme-review -->"   # recommended: only comments carrying it count
```

A point counts as the trusted bot's only when its login matches (case aside) and, when the entry names a `marker`,
its text carries the marker. Prefer your bot's own login (a GitHub App). A shared login is weak even with a marker:
every workflow in a repository posts as `github-actions[bot]`, so anyone who can run one (a pull request's own
workflow included) can write as your bot, marker and all. `rigour doctor`, `rigour setup --github` and
`rigour learn-reviews` (once per run) warn when the list names one. A trusted bot's point is evidence like a person's
point: its candidates are listed (`rigour learn-reviews --list`, Studio) and served where candidates are served
(`gates.deep.review_lessons: all`), not hidden as a bot's. It never counts toward recurrence, so a person still
decides every promotion (`--promote`). Reading the reviews again applies the list as it is then: a bot taken off it
is a plain bot again on its points, nothing deleted. Studio names its points "trusted bot", other bots' "bot". Empty
by default: every bot is untrusted.

**What happens after the merge never promotes on its own.** A later commit on the main branch that changes the lines a point named and says it fixed something, or a revert of the pull request, is recorded on the candidate (`rigour learn-reviews` records it as `lines`). Lessons an earlier version promoted on that alone are back to candidates, each with a `reclassified` record, listed first in Studio. The [outcome loop](OUTCOMES.md) goes further: It follows a point's lines
through every later commit as the code moves (within three lines either side, inside the window); a
commit that changes them, says it fixes something and touches at most fifteen files is recorded as
`lines` evidence, with CI regressing on the merge commit or a revert as context, and a fix elsewhere in
the file as `followup`. Studio shows that evidence on the candidate, with the fix commit, for a person
to promote or dismiss; the decision is theirs and final. It is evidence and not a verdict because, read
by a person against real history, a fix on the same lines was most often unrelated work: the same code
changing for another reason.

**Counter-evidence** holds a candidate back: its lines shipped unchanged and nothing needed fixing
within the window (30 days). With the outcome loop on, evidence can also **take a lesson back**: when
a review of a later pull request found it repeating the lesson, and that pull request merged anyway and
settled clean (CI passed, no fix on the lesson's file within the window, no revert), that is `against`
evidence. `learning.outcomes.demote_after` such pull requests (default 2), from more than one author or
merged at least a week apart, make a lesson that recurrence promoted a candidate again (`demoted`). A pull request
that followed the lesson, or that no review checked against it, never counts, and a lesson a person
promoted or corrected into being is never taken back; a person promoting it again is final. `--reject <id>` makes an **anti-lesson**: judges are told this team decided
against it, and it is never served as a lesson. Every piece of evidence stays on the lesson
(`--list` shows what promoted each). With `--until <time>`, only history before it counts, so a
measurement never sees the future: pull requests merged before it, and of those only the comments and reviews
posted before it. A comment edited after it is kept and marked (`editedAfterUntil`), since GitHub serves only the
edited text. The pull request's author commenting on their own pull request is not
a review point. GitHub is read as the account in `review.github_account` (or an explicit
`GITHUB_TOKEN`), never silently as another signed-in account.

**Replying to one of Rigour's comments teaches it.** Reply in the thread of an inline comment Rigour posted, starting
with the command:

```
/rigour not a bug because the caller holds the order lock
```

`not a problem`, `not an issue`, `not wanted` and `wrong` work too, each with an optional `here`, then `because` or `:`
and a reason. The next `rigour learn-reviews` that reads the pull request (by hand, or in the learn and nightly
workflows; nothing runs when the comment is posted) keeps the finding, its file and pull request, and the reason in the
person's words, as a **candidate** that waits for a person (`--list`, Studio). Any other reply teaches nothing: no
reason, a thank-you, a question, prose without the command. No model reads the replies.

Someone with write access, other than the pull request's author, then replies in the same thread with this and nothing
more:

```
/rigour approve
```

Now the team decided against that finding: the judges are told it is settled, with the reason, on later changes that
touch the file or share two of its specific names (not for a finding on a test, a doc or a config file), and the
briefing tells agents not to raise or "fix" it. It confirms the last reason given before it. `--take-back <id>` undoes
it, and any decision a person makes later wins. What it does not do: dismiss the finding or change a verdict. A check
that reports it goes on reporting it until someone runs `rigour dismiss <key>`.

| Who | May |
| --- | --- |
| Someone with a role on the repository (`author_association` `OWNER`, `MEMBER` or `COLLABORATOR`), the pull request's author included | give a reason |
| Someone GitHub's permission API says has write access or more, except the pull request's author | approve one |
| Anyone else, a bot, an app posting for a person, Rigour itself | neither |

The author cannot approve on their own pull request because a coding agent often posts under their login; working
alone, decide with `rigour learn-reviews --reject <id>`. When GitHub does not say what access a person has (the token
may not ask), the approval does not count, the run says so, and the next one asks again. An approval that counted
stands when its author later loses access.

A comment edited after it was posted neither teaches nor approves, since anyone with write access can edit another
person's; edits within five seconds cannot be told apart from GitHub's own timestamps. A reply edited or deleted after
it was read is withdrawn at the next read of that pull request, with any approval of it, and its words are dropped. The
reason is kept as one line of at most 300 characters without markup or invisible characters, and is shown to the judge
in quotation marks, as data. Only comments by the account Rigour posts as are its own: `github-actions[bot]`, or
`RIGOUR_BOT_LOGIN`, which the learning run needs too. Findings on a check run, or in the summary comment, have no thread
to reply in.

**A lesson people keep overruling is flagged, never removed.** A finding from a [compiled check](#lessons-compiled-into-checks)
is a lesson's: a reasoned reply to it is recorded on that lesson. Replies on two pull requests since a person last
decided on it, or one approved reply, put it in front of a person (`--list`, Studio), who keeps it (`--promote`) or drops
it (`--reject`). Until then it stays a lesson.

**Without GitHub.** The reviewer looks up the change's pull request with the GitHub CLI. When it cannot (no
`gh`, not signed in, or a GitLab or Bitbucket repository), it reports no verdict and says why: it never falls back
on its own. `rigour review --reviewer --blind` (or `RIGOUR_REVIEWER_BLIND=1`) reviews the change alone instead,
with no pull request lookup, description or human reviews. The output and the review record say "reviewed without
pull request context", and `--json` carries `blind: true`. With no description read (blind, or no pull request), a
repository rule that only the pull request's description, body, template or title can break is not served (one that
also covers code, commits, tests or docs still is), and the judge is told to answer the rest against the code only: a
description it never saw cannot break a rule.

A point that names a path is about that file. One that names none has **no file**: shown with a change,
once it is a lesson, only when it shares at least two meaningful words with the change (its paths and the
names on its added lines), as "(no file): …": up to three in the agent's question at the stop, up to fifteen
for a judge reading the whole pull request. It is never served to every change, and never called a team
standard, until a person scopes it to the repository (below).

**A person decides how far a lesson reaches.** `rigour learn-reviews --scope <id> --to repo` makes it a
standard for the whole repository: it reaches every change, whatever its files or words, in the
briefing, the briefing on a file's first edit and the judge's context. Up to ten such standards are
served, the most-raised first. `--to folder` reaches every change in the lesson's folder; `--to file`
takes it back to its own file. Studio's lesson card does the same (**Make team standard**, **Folder only**,
**This file only**) and shows how far each lesson reaches. Each is recorded with your git email and `--why`
(refused without one); a scope says how far a
lesson reaches, never whether it is right, so only a lesson (not a candidate) is served. `--list` shows
each scope.

**A long-running pull request teaches as it goes.** `rigour learn-reviews --pr <n>` learns from that
one pull request's reviews, open or merged, with the same rules. `--until <time>` takes the pull
request as it stood then.

**Turning reviews into rules (`--rules`).** A senior's point is usually about one change ("the total is
computed before the discount is applied"). With `rigour learn-reviews --rules`, the team's reviewer CLI
writes the rule behind each point that evidence made a lesson ("apply discounts before computing a total"), or judges
it no rule (a test report, a status note, a one-off fix). This is memory, never training: the rule
is text the next judge and agent read, nothing is fine-tuned, and no model is produced. Three
guards keep it honest:
- **A lesson never blocks on its own.** It is context; a finding still needs its input, consequence
  and quote.
- **The person's words travel with the rule.** Every lesson a judge or agent sees shows the original
  words and the pull request beside the rule, and every judgement, "no rule" included, is logged
  in `.rigour/review-rules-log.jsonl`.
- **Only lessons get rules**: the model is paid only for what evidence promoted, once each. A lesson
  it finds no rule in is kept, marked, and never promoted again.

Each call runs isolated and read-only like a judge, is sent only the points, and counts toward
`review.reviewer.max_usd_per_day`. A lesson already written is never sent again.

**Dismissing a finding is the team's decision, and it is off by default.** A wrong finding is fixed
by improving the reviewer (its rules, its prompt, the reviewers it runs); a right one by fixing the
code. A team that wants an escape hatch turns on `review.reviewer.dismissals: true`; no personal
setting can. Then `rigour dismiss <id> --reason "…"`, or **Not a bug** in Studio, records the
finding with its reason and who dismissed it (their git email). It never blocks again, and neither
does the same finding re-worded: the same file and class, within a few lines, in mostly the same
words. A different bug nearby is never covered by it. Every later judge is told, the background
review included. Commit `.rigour/dismissed-review-items.json` so the record is reviewed and shared.
When a team turns dismissals off again, the recorded ones stop counting.


**Two writers never overwrite each other.** The lessons file (`.rigour/review-lessons.json`, or `RIGOUR_REVIEW_LESSONS`)
is written whole, through a temporary file, so a reader never sees half of it, and under a lock (`<file>.lock`). A person's
decision in Studio or the CLI holds the lock only to read, change and write. A run that works for longer
(`rigour learn-reviews`, outcomes) does not hold it while it works. When it writes, it keeps what changed meanwhile: every lesson and
piece of evidence either side added, and each other field from the side that changed it. A lock older than 30 seconds
was left by a writer that stopped, and is taken over; a writer that waits 10 seconds for a live one stops with an error
rather than overwrite.

### Lessons compiled into checks

A verified lesson can become a check that runs without a model, on every review, for free. Only a lesson
a person confirmed (promoted or corrected) or that recurred across pull requests qualifies; one an
outcome alone suggested never does. Compilation is a template, not a model: the lesson must name its
file and its symbols in backticks and say what is wrong in so many words:

| The lesson says | The check reports |
| --- | --- |
| never, avoid, do not use `` `a` ``; use `` `b` `` instead of `` `a` `` | `a` on a changed line of the lesson's file |
| always, must, every … `` `a` `` … `` `b` `` | `a` on a changed line with no `b` within three lines |

`rigour learn-reviews --compile` (or **Propose checks** on Studio's learning page) proposes a check for
every lesson a template fits and lists them all, each with how it fired on the main branch's last 100
changes to its files: on merged pull requests a review found the lesson repeating in, and on the
others (a false fire, or a catch the review missed). These are counts, with a percentage only from
ten. A proposed check runs only once a person approves it (`--approve-check <id>`, or **Approve** in
Studio), and `--withdraw-check <id>` (**Take back**) takes it back.

Where an approved check ran on a change (the change touched its files), its lesson leaves the judge's
and the deep PR review's prompt, and the prompt says instead that the lesson is covered by that check,
with the check's findings on the change listed as already found. Where it did not run (`rigour check
--deep`, a change elsewhere), the lesson stays. Every decision is kept, on the check and as evidence
on its lesson. An approved check whose lesson a person later rejects, or evidence takes back, is
suspended: it stops running, Studio shows why, and the lesson goes back to the model reviewer.
Agents' briefings keep the lesson either way. Checks live in `.rigour/compiled-checks.json`: commit it, so the team reviews
them like code. Who approved or took back each check, by git email, is committed with it; without a
git email set in the checkout, the decision is refused. Each finding names its lesson. A compiled check is a note unless
`gates.compiled_lessons.block` is on.

## Where you see it

- `rigour review --reviewer`: the verdict, what ran and why, and each finding with its id. What is
  shown gets the same discipline as what blocks: blocking items in full; then up to five should-fixes
  the judge could show (a verified quote), worth a person's time and never blocking, most important first
  (what a colleague asked for, a wrong outcome, a cost, then a comment or code that is only untidy); everything else
  (working notes, disputed items, items whose quote or file the checkout does not have, dismissed
  items) folded into one count. `--notes` lists them all. The same point found in several places is
  one item carrying every location, and it blocks until every location is fixed. A rule break and the
  finding it caused on the same lines are one item too.
- **The record of the review**, written beside the verdict (`<git common dir>/rigour-reviewer/*.record.json`)
  and carried in `rigour review --json` under `reviewer.record`: what Rigour verified against the
  checkout (blocking items, should-fixes, the repository rules served and answered, the lessons served
  and found to apply, prior points open and resolved, how much was unverified or a note), the
  [route the change took](#one-route-per-change), what it only
  recorded as reported (human reviews seen), what people decided (dismissals), who judged (reviewer,
  version, model, cost, turns), and an integrity hash over all of it, so a copy can be checked against
  the original. `rigour review-post` puts the record in the pull request's summary comment: blocks in
  full, up to five should-fixes, the counts and the hash.
- **Readiness**, after the verdict in every output: "Technically ready" and "Product ready", and the
  coverage table filled from the record (changed units, rules, lessons, human review points) and the
  judges' answers on each acceptance criterion (met counts only with a quote that checks out). A run
  that asked for the reviewer and got no verdict is `unknown`, never `ready`; a branch review with nothing
  uncommitted reads the verdict stored for this commit, if there is one ([Ready, and what was verified](./CI.md#ready-and-what-was-verified)).
- Telemetry, only if you opted in: one anonymous `reviewer_completed` event with counts and a cost
  bucket, never code or finding text ([Telemetry](../TELEMETRY.md)).
- `rigour review --status`: what the background reviewer last decided on this branch, or why its
  last review was skipped or could not run.
- Studio's **Review** page: the verdict first, then the risky functions your agent checked.
- MCP `rigour_reviewer_verdict`: the confirmed findings, for the agent doing the fixing. It never
  runs a model and never dismisses: that is a person's call.
- In a fix round, `rigour review --scope` shows what changed beyond the points the review raised.

## On a pull request in GitHub Actions

The [pull request check](./CI.md) runs the reviewer only when a team asks for it, with `rigour setup --github
--reviewer`: a judge on GitHub's runner needs a login of its own ([The full reviewer on a pull
request](./CI.md#the-full-reviewer-on-a-pull-request)). Without it, the check makes one model pass when it has a
provider key, and none otherwise: run the panel before pushing (`on_push: wait`, or `rigour review --reviewer --full`
before asking for a human review).

## Upgrading

Nothing changes until you turn something on: the default is still one judge, no panel. The first
review after upgrading is a full review of the branch rather than a delta, because the reviewer's
instructions changed; later pushes get deltas again.

## Measure it before you rely on it

The quickest proof: `rigour backtest --last 20 --reviewer` runs the review on the last twenty merged
pull requests and leads with blocks on approved heads and points caught rounds early
([BACKTEST.md](BACKTEST.md)).

What is designed here (the matching, the majority rule, the consequence rule) is tested; how much a
panel improves on one judge is not yet measured on public pull requests, and depends on your code
and your reviewers. The backtest measures it on yours.

`rigour backtest --reviewer` replays reviewed pull requests with their reviews hidden. With two or
more judges it also reports each judge's catches, what only that judge caught, how often each pair
of judges agrees (Cohen's kappa: when it is high, they share blind spots and another judge adds
little) and the cost per caught point. That is how you choose one, two or three judges, and
whether `escalate: risk` loses anything. See [Backtest](./BACKTEST.md).
