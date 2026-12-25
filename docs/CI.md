# Pull requests and CI

Rigour can review every pull request in GitHub Actions and post what it finds on the pull request. This
page covers what that check does, a workflow to copy, how to make it a required check, and what to do
when it misbehaves. For what Rigour does on a developer's machine, see
[During development](./DEVELOPMENT.md).

On GitLab, see [Review merge requests on GitLab](./GITLAB.md).

## What the pull request check does

The check runs two commands:

1. `rigour review --base origin/<base branch> --json` reviews the branch against its base and writes a
   JSON report.
2. `rigour review-post --report <file>` posts that report on the pull request.

The review is the same one the push gate runs, with the same rule for what blocks
([What blocks](./DEVELOPMENT.md#what-blocks-and-what-does-not)):

- It reports findings on the lines the pull request changed. Problems the base branch already had are
  counted, not listed.
- Findings in `.rigour/dismissed.json` are left out and counted as dismissed.
- With a model key in the `RIGOUR_API_KEY` secret, a model also reviews the riskiest changed functions
  ([Model review](./MODEL_REVIEW.md)). Without a key, only the deterministic checks run and no code
  leaves the runner.

The verdict is one of three:

| Verdict | Meaning |
| --- | --- |
| `PASS` | Nothing on the changed lines must be fixed. |
| `FAIL` | At least one finding on the changed lines must be fixed. |
| `ERROR` | A mandatory rule was left unchecked, a requested model review did not run, or a blocking check crashed. An `ERROR` is never a pass. |

### Ready, and what was verified

Every review also answers two questions, the same way in the terminal, `--json`, `--github-summary`, the
pull request's summary comment and the MCP `rigour_review` tool:

```
Technically ready: ready (model review not run; 1 check not run) · Product ready: unknown (no acceptance criteria)
```

Each answer is `ready`, `not ready` or `unknown`. They read the review; they never change the verdict, the
exit code or what blocks.

**Technically ready**

| Answer | When |
| --- | --- |
| `not ready` | A blocking finding, or an open item from the [reviewer](./REVIEWER.md). |
| `unknown` | A check crashed, a mandatory rule lacks independent evidence, the review is `ERROR`, or this run asked for the reviewer (`rigour review --reviewer`) and it gave no verdict (unavailable or skipped). |
| `ready` | Everything that ran passed and nothing this run asked for was left unverified. What did not run (the model review, checks that are off, a skipped deep review), and how much was noted are listed after it, never hidden. |

A missing full model review affects readiness only when requested. The [mandatory rule checks](./RULES.md) apply independently. A run without full review reads "model review not run" as a
caveat on `ready`, unless it reviews exactly what the reviewer already stored a verdict for: the branch
against its base (`rigour review --base <ref>`, or the MCP tool with `base`), with no uncommitted change
to a tracked file, and the branch's last verdict a full review of HEAD against the same base commit, its
file the one its fingerprint names and its record intact. Then that verdict fills the coverage rows and
the line says "model review from the stored verdict on this commit" with its date. A review of
uncommitted work never uses one: the verdict never saw that code. A stored verdict reflects the human
reviews as they were when it ran.

**Product ready** reads the acceptance criteria in the pull request's description, under the headings the
[goal check](./GOAL.md) reads: `Done when`, `Acceptance criteria`, `Definition of done` or `Success criteria`.

| Answer | When |
| --- | --- |
| `unknown (no acceptance criteria)` | No description was read, or it has none of those sections. |
| `unknown (not checked)` | Criteria exist and nothing checked any of them: no reviewer verdict, `review.goal` off, or the rules-and-goal step did not return. |
| `unknown (not verified)` | Some criteria were checked, but not every one was shown met with evidence. |
| `unknown (stored verdict; the description was not re-checked)` | The judge's answers come from a stored verdict, and this run did not read the same description it was built from. |
| `not ready` | A criterion was shown not met. |
| `ready` | Every criterion was shown met. |

Each criterion is decided by evidence only:

- One that names a file in backticks fails when the goal check finds the change never touches a file it
  names. Touching the file proves nothing, so a touched one reads "not verified (file touched, not
  judged)", and "checked by the goal check (not run)" when the goal check is off.
- Any other is the reviewer's goal step. It fails when any judge (with two judges, every judge's answer is
  kept) says not met with a quote that checks out against the checkout. It is verified only when every
  judge that answered says met, each with a file, line and quote that check out, the same check a not-met
  answer gets. Met without a quote that checks out is "not verified (no evidence)"; so is a judge that
  could not tell, or a not-met whose quote did not check out. The judge is not asked to quote what it
  finds met in this release, so expect `unknown (not verified)` until it does.

A stored verdict's answers count only for the description it was built from: the reviewer keeps the
description's hash beside the verdict (`inputs.body_sha256`, line endings and outer whitespace aside), and
a later run compares it with the description it read (`--pr-body`, or the pull request's body in a GitHub
Actions job). A different or missing hash (a verdict from before 7.1 has none) leaves product ready
`unknown (stored verdict; the description was not re-checked)`.

A criterion's text is given to the judge as written, in its prompt: write criteria as you would for a
reviewer, and keep secrets out of the description.

**The coverage table** follows the two answers. Each row is one of four states:

| State | Means |
| --- | --- |
| `verified` | Checked, and it holds. |
| `failed` | Checked, and it blocks: a check with a blocking finding, a broken rule the team wrote as a requirement, an open human review point, a criterion shown not met. |
| `noted` | Found, never blocking: a check whose findings are all notes (including a check whose summary is `NOTE`, such as the write contract until `write_contract.block` is on), a broken rule written as guidance, a lesson the change repeats. Counted as "N noted" after `ready`. |
| `not verified` | Not checked: a check that is off or could not run, writes the write contract saw on changed lines and could not judge ("N writes not judged (reason)", its own row beside the check's verified, noted or failed row), the write contract with no migrations ("no migrations found"), a changed unit nobody reviewed, a rule or lesson nobody answered, a criterion without evidence. Never a pass. |

The categories are the checks, the changed units (reviewed before this change, or named
as not reviewed), the team's rules, the team's lessons (covered by compiled checks, answered not repeated,
repeated, not answered), human review points (resolved, open, to answer in the reply) and each acceptance
criterion. Without a reviewer verdict, the rules, lessons and review points rows say the model review did
not run; a part a stored record from an older Rigour does not have reads "not in the stored record". In the
terminal, `rigour review` prints the readiness line and one line saying what it is; `rigour review --all` adds the
table. `--all` in the terminal and the `--ci` text show one row per category, wrapped to the terminal's width, naming every failed,
noted and not verified item (the first six, then a count); the markdown table has the same columns and
points at the JSON report (the job's report artifact) for the rest. `--json` and the MCP tool carry every
row under `readiness.coverage`, beside `readiness.technical`, `readiness.product` and the printed
`readiness.line`.

In `--json`, `total_failures` also counts advisory findings and findings on lines the change did not touch: to count
what must be fixed, use `filtered_failures` (or `failures.length`).

`rigour review-post` then posts (and, when the report includes the reviewer's record, the summary carries it: blocking items, up to five should-fixes, the counts and the integrity hash):

- **Inline comments**, at most two by default (`--max-comments`). The most severe go first, and among
  equal severity, security findings before model findings before the rest. A finding is posted once:
  a later push does not repeat it. When the report holds the [reviewer](./REVIEWER.md)'s findings, those that
  block are posted the same way, on their lines. Judges word a finding anew on each push, so theirs are matched
  to an earlier comment by file, class, line and words.
- **An answer when the finding is gone**, one line in its thread, and the thread closed where the token may
  ([below](#when-a-finding-is-fixed)).
- **One summary comment**, edited in place on every push: the verdict, the two readiness answers and the
  coverage table (from the report's `readiness`), the number of findings, notes
  elsewhere in changed files, how many findings were dismissed, any change the pull request makes to
  `rigour.yml` or `.rigour/`, and, with a model, how many changed functions it reviewed, the model and
  what the run cost.
- **The job summary** gets the same summary text.

Each inline comment ends with the `rigour dismiss <key>` command for that finding. It works in a checkout where `rigour review` has reported that finding (run `rigour review --base <branch>` there first): a key Rigour never reported is refused.

### Test changes in the review

The summary shows newly skipped and focused Jest or Vitest declarations. When Rigour cannot match a previously runnable test to a candidate definition, it shows the base declaration. Clean branch reports link to the recorded revisions. These are advisory observations about test definitions. The JSON field `test_changes` carries the full evidence and lists incomplete comparisons, including unsupported dynamic declarations. A missing match can mean a test was retired, rewritten or moved. When the candidate file could only be partly read, the base declaration is shown as possibly moved or renamed.

The check runs without a model. Independent review reads `gates.verification_integrity.enabled` from the base. Studio shows the local policy in Setup. After a full `rigour review --base <branch>` on a clean named branch, Pull requests shows the locally recorded comparison and the revisions it covered, including when the optional model reviewer was off. The branch view shows the latest recorded comparison. A numbered pull request shows comparisons tied to its number or to a revision recorded for that branch and pull request. An independent run records which policy it used. A hosted CI run records its evidence in its own checkout and GitHub report.


## What it does not do

- **It does not run the reviewer.** The [reviewer](./REVIEWER.md), from one judge up to three, runs
  your coding agents' own CLIs (Claude Code, Codex, Cursor) with each developer's login. Those CLIs live
  on developers' machines, not on a CI runner, so the reviewer runs at push and on request
  (`rigour review --reviewer`). The model review in CI is separate: it calls a provider's API with a key.
- **It does not run your formatter, linter, type check or tests.** The push gate runs the team's
  `commands`; the CI review leaves them out. Keep your existing CI jobs for those.
- **It does not fail the job by default.** It posts and passes. See
  [Make it a required check](#make-it-a-required-check).

## Set up with `rigour setup --github`

One command writes three workflows into `.github/workflows/`, every one pinned to the Rigour you have installed
(or `--rigour-version X.Y.Z`) and run on your own runners:

```bash
rigour setup --github                      # write them; commit them yourself
rigour setup --github --open-pr            # commit them on a branch off the default branch and open a pull request (needs gh)
rigour setup --github --enforce            # the review fails the job on FAIL or ERROR (a required check)
rigour setup --github --check-run          # findings as check run annotations instead of inline comments
rigour setup --github --close-threads      # close a comment thread once its finding is gone (see below)
rigour setup --github --on-request         # review again when someone comments /rigour review (see below)
rigour setup --github --reviewer claude    # run the full reviewer on each pull request (see below)
rigour setup --github --install-scripts    # let the project's install scripts run in the review job (see the warning below)
```

A workflow file already there is kept, since your edits are yours; `--force` replaces it. `--open-pr` leaves your working
tree alone: it commits in a temporary git worktree, pushes `rigour/github-workflows` and runs `gh pr create`; the install
step is chosen from the default branch's lockfile, not your working tree's.

**What judges the pull request is installed before the pull request can run anything.** Each workflow installs the
pinned CLI first, into the runner's temp directory, outside the checkout, from `https://registry.npmjs.org` with every
`.npmrc` ignored (`--userconfig /dev/null`, the `@rigour-labs` scope's registry named too, and the directory emptied
first, since npm reads a `.npmrc` there whatever `--userconfig` says) and its install scripts off, then runs
`npm audit signatures` on that install, which fails the job if a
package's registry signature does not verify. It links the `node` it was installed with, by its real path, and every
later step runs that `node` on that install by absolute path. A binary a pull request puts first on `PATH` replaces neither.
`RIGOUR_API_KEY` is given to the review step only.

Every step that runs Rigour also sets `BASH_ENV`, `ENV`, `LD_PRELOAD`, `LD_AUDIT`, `LD_LIBRARY_PATH`,
`DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `DYLD_FRAMEWORK_PATH`, `DYLD_FALLBACK_LIBRARY_PATH` and `NODE_OPTIONS`
empty in its own `env:` (the runner applies a step's
`env:` over `$GITHUB_ENV`), and its first line unsets, with bash builtins, every `NODE_*`, `npm_config_*`, `GIT_*`,
`LD_*`, `DYLD_*` and `SSL_CERT_*` variable. An earlier step could otherwise have written one of them to `$GITHUB_ENV`
to load its own code into node or bash, point git at a program, or trust its own certificate (`NODE_EXTRA_CA_CERTS`)
and read the key and token through a proxy. Its second line makes git read no global or system configuration
(`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, and `XDG_CONFIG_HOME` pointed at an empty path under the
runner's temp directory; `HOME` is kept) and, over the repository's own configuration, run no fsmonitor and no hooks
(`core.fsmonitor=false`, `core.hooksPath=/dev/null`), since each names a program git would run. A self-hosted runner behind a TLS-inspecting proxy that needs its own
certificate authority must edit that line. This narrows one channel and is not a boundary: nothing inside a step can undo
a directory an earlier step put first on `PATH` through `$GITHUB_PATH` (it decides which `git` Rigour runs), and code
that already ran in the job could change the install itself. That is why nothing the pull request controls runs
before Rigour, and why the composite action must come before any step that runs the pull request's code.

**An enforcing review (`--enforce`) installs nothing from the pull request.** Any install reads the pull request's
own package manager configuration (`.npmrc`, `.yarnrc.yml`, `.yarn/`, `pnpm-workspace.yaml`, `.pnpmfile.cjs`), and
some of its settings run a program even with scripts off: a `.npmrc` `git=` setting and one git dependency in the
lockfile make `npm ci --ignore-scripts` run the pull request's script, which could rewrite the installed Rigour to print
PASS. So the enforcing job has no install step. Without `node_modules` the review reads the lockfile for what is
installed (an import of a package the lockfile installs is not reported missing; one declared and locked nowhere still
blocks), and the typed checks, which read types from `node_modules`, do not run: `redundancy` reads SKIP with the
reason (`typed_not_judged` in `--json`), and readiness shows them as not verified. They do not block: the verdict is
decided without them. Typed checks that do run and go over their memory or time limit are different: in an enforcing
review (CI, or `--independent --base`) that is `typed-checks-unavailable`, which blocks, never a pass. A very large repository can reach
the limit on every pull request; a team that would rather go without these checks sets `gates.redundancy.enabled:
false` in the base branch's `rigour.yml`. If something needs the dependencies,
install them in a separate job with no secrets. `CODEOWNERS` on those files gates what merges, not what a pull
request's own run reads.

An advisory review (no `--enforce`) of a TypeScript project with a lockfile still gets an install step after Rigour's,
**with its scripts off**: `npm ci --ignore-scripts` with `npm_config_git=git` and `npm_config_node_options=--no-deprecation`, `pnpm install --frozen-lockfile
--ignore-scripts --ignore-pnpmfile`, `yarn install --frozen-lockfile --ignore-scripts` with `YARN_IGNORE_PATH=1`
(Yarn 1), or `yarn install --immutable --mode=skip-build` with `YARN_ENABLE_SCRIPTS=false` and `YARN_IGNORE_PATH=1`
(Yarn 2 and later). The two npm variables override a project `.npmrc` `git=` and `node-options=`, both of which npm
uses while it fetches a git dependency, scripts off or not (the environment wins over the project's file; an empty
`node-options` would fall back to it, hence a harmless value). pnpm and Yarn 1 run `git` from `PATH` and read no such
`git` setting. `YARN_IGNORE_PATH=1` makes Yarn ignore the release the
repository names (`yarn-path` in `.yarnrc`, `yarnPath` in `.yarnrc.yml`). Corepack runs with
`COREPACK_ENABLE_UNSAFE_CUSTOM_URLS=0`, so a `packageManager` field pointing at a URL is refused. These are defence in
depth for the settings we know of, not a boundary: Yarn 2 and later still load the plugins `.yarnrc.yml` lists, and a
package manager has other settings that name programs. That is why the advisory review is never a required check.
`rigour setup --github` refuses a Yarn 2+ `yarn.lock` whose `package.json` names no `"packageManager": "yarn@…"`
(corepack would run Yarn 1, which cannot read it), and warns when a pnpm project names no pnpm.

> **Warning: `--install-scripts`.** A project whose typed checks need what an install script generates (a Prisma
> client, for instance) can turn scripts back on. The pull request's own scripts then run in the review job, before
> the review, and can change what it reports: the generated file says so in a `# WARNING` line. Do not rely on that
> review as a required check; generate what you need in a step that does not run the pull request's code instead.

| File | Runs on | Permissions | What it does |
| --- | --- | --- | --- |
| `rigour-review.yml` | every `pull_request` push | `contents: read`, `actions: read`, `pull-requests: write` (and `checks: write` with `--check-run`); with `--close-threads`, a second job with `contents: write` and `pull-requests: write` | The [review below](#the-workflow): `fetch-depth: 0`, the pinned install first, the project's install with its scripts off (advisory only: none with `--enforce`), `--independent` and the enforce step with `--enforce`, then `review-post`. |
| `rigour-learn.yml` | each push to the default branch (and by hand) | `contents: read`, `pull-requests: read`, `checks: read` | Finds the pull requests the push merged, then `rigour learn-reviews --pr N` and `rigour outcomes --pr N --outcomes`, then `rigour team sync` when a team database is configured. Restores and keeps `.rigour/review-lessons.json` and `.rigour/outcomes.json` in `actions/cache`. |
| `rigour-request.yml`, with `--on-request` | each new comment on an issue or pull request | `actions: write`, `pull-requests: write` | On `/rigour review` by someone who may write, [runs the review again](#ask-for-a-review-in-a-comment). |
| `rigour-outcomes.yml` | nightly (and by hand) | `contents: read`, `pull-requests: read`, `checks: read` | `rigour learn-reviews --limit 50` and `rigour outcomes --last 50 --outcomes`, then the same team sync, with the same cache. |

Each has a concurrency group and a timeout: a new push cancels the old review, and the learn and nightly workflows
queue in one group, `rigour-learning`, that never cancels, so neither saves over the cache the other is using. None uses `pull_request_target`, and none checks out a fork's code with secrets: a fork's pull request gets
no secrets and a read-only token, so its review runs the deterministic checks. Protect `.github/workflows/` with a
`CODEOWNERS` entry ([why](#require-it-on-the-branch)). Every action is pinned to a full commit SHA, with its release in
a comment beside it.

Learning runs only on the default branch, on the push a merge makes or the nightly schedule (which GitHub always runs
on the default branch), never on a `pull_request` event: a pull request's cache scope is one its own workflow runs can
write, and a `pull_request` run restores from it first. `rigour-learn.yml` triggers on `push` with
`branches: ['<default branch>']`, so a push to a pull request's branch starts no run at all, and on `workflow_dispatch`,
to learn again by hand from what the default branch's latest commit merged. Its job also checks
`github.ref_name == github.event.repository.default_branch`, so a run started by hand on another branch, or a push
after the default branch is renamed, is skipped. The nightly workflow's check also lets its `schedule` through, whose
event names no branch. On the default branch the learn and nightly workflows share a cache only default-branch runs
write, and the team database sync never runs in a pull request's context.

`rigour setup --github` names the default branch from git (`origin/HEAD`), else from `gh repo view` when gh is
installed and logged in. When neither answers it writes `main` and says it assumed it; run
`git remote set-head origin --auto` and `rigour setup --github --force`, or edit the `branches:` line, if yours is
another. It refuses a default branch whose name is not plain (letters, digits and `._/-`), writing nothing, rather
than guess one. `--open-pr` needs the real one, since it branches off it.

`rigour doctor` and Studio's **Setup** page list each one: "Reviews pull requests", "Learns when a pull request
merges" and "Sweeps outcomes nightly", with the file that does it, or `rigour setup --github` when one is missing. The
two learning workflows are optional: without them they read "Not set up (optional)", never a gap. A file is recognised
by the `# rigour:workflow <kind>` line the command writes first, or by what it runs.

**What to configure.** Nothing is required. Optional, in the repository's settings:

| Name | Kind | Used by | What |
| --- | --- | --- | --- |
| `RIGOUR_API_KEY` | secret | review | The model review's provider key ([above](#what-the-pull-request-check-does)). |
| `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, or the `api` judge's | secret | review, with `--reviewer` | The reviewer's login ([below](#the-full-reviewer-on-a-pull-request)). |
| `RIGOUR_TEAM_DATABASE_URL` | secret | learn, outcomes | The [team database](./TEAM_DATABASE.md) URL with the bot's own login. |
| `RIGOUR_TEAM_DATABASE_URL_COMMAND` | variable | learn, outcomes | Instead of the secret: a command that prints the URL (a secret manager's CLI on the runner). |
| `RIGOUR_ORGANIZATION_ID`, `RIGOUR_TEAM_ID`, `RIGOUR_ACTOR_ID` | variables | learn, outcomes | The bot's membership row. |
| `RIGOUR_TEAM_REPOSITORIES` | variable | learn, outcomes | The team's repositories, comma-separated (nothing is sent for a repository not listed). |

Give the bot a login and a membership of its own with the role `member`, never a person's
([An automation gets a login of its own](./TEAM_DATABASE.md#2-create-a-login-and-a-membership-for-each-person)). As a
`member` its sync receives the team's promoted lessons and decisions on this repository's review lessons; its own
decisions are held, since only an `sme` or `owner` shares one, so what it learns stays a candidate until a person
decides. The same holds for a `/rigour approve` reply in a pull request thread ([how it
learns](./REVIEWER.md#how-it-learns)): with a team database it is evidence for an `sme` or `owner`, without one it is
the decision. If Rigour comments as an account other than `github-actions[bot]`, set `RIGOUR_BOT_LOGIN` in both learning
workflows too, or replies to its comments are not read. Without a database URL the sync step says "No team database
configured" and does nothing.

### The team's lessons on a pull request

The learn and nightly workflows leave what the team knows for the review: after their database sync they run `rigour
learn-reviews --export` and upload the file as the `rigour-lessons` artifact, kept 30 days. It holds the lessons and
the points the team rejected, the team database's decisions included, and no one's name. The review job downloads it
before anything the pull request controls runs and reads it through `RIGOUR_REVIEW_LESSONS`, so a model review knows
what a developer's own does and the database's password never reaches a pull request's job.

The review takes the file only from a run on this repository's default branch that no pull request started. It is an
artifact and not the learning cache because a pull request's own runs can save a cache under the same name, and its
review would restore that one first. When there is no file, or GitHub does not answer, the review says so and goes on
without the lessons.

**On a public repository** anyone signed in to GitHub can download an artifact, so there the file holds only what the
repository's own pull requests taught (`--own`), never what came from the team database.

With `--independent`, a `.rigour/review-lessons.json` that git tracks is read as of the merge base: a pull request
cannot commit a lesson that steers its own review.

### The full reviewer on a pull request

By default the workflow's model review is one pass with a provider key. `rigour setup --github --reviewer <judge>`
runs the [reviewer](./REVIEWER.md) in its place, with the settings in `rigour.yml` (its mode and caps):

| `--reviewer` | Secret | What runs |
| --- | --- | --- |
| `claude` | `CLAUDE_CODE_OAUTH_TOKEN` (a Claude plan's token, from `claude setup-token`) or `ANTHROPIC_API_KEY` | Claude Code at one pinned version, read-only. `review.reviewer.reviewers` lists `claude`, the default. |
| `api` | the one `review.reviewer.api.key_env` names | The model API in `review.reviewer.api`. `review.reviewer.reviewers` lists `api`. |

The judge reads text and code a pull request's author wrote, which may try to steer it. So it runs in a job of its
own, `judge`, whose GitHub token can only read, and a second job, `review`, posts the report and enforces it without
ever holding the model's login. **Require `review`**: it runs even when `judge` failed, and then fails for want of a
report. A pull request from a fork gets no secrets, so the reviewer does not run there and the log says so.

What differs from a developer's machine:

- **An advising review builds on the last push's.** The first push is reviewed whole. A later one reads only the
  commits since, with the findings still open, under the same rules as on a developer's machine: whole again after a
  rebase, a new human review, a changed description or rule, four such reviews in a row, or more than 400 changed
  lines. The verdict is kept in GitHub's cache under the pull request's number, and for this the job checks out the
  pull request's head, not GitHub's merge of it into the base.
- **An enforcing one (`--enforce`) reads every push whole.** A pull request's own runs can write its cache, so a
  verdict from there may be forged and never decides a check.
- `max_usd_per_review` holds; the daily caps count only what one run spends.
- Judges `rigour.yml` lists that the runner does not have are skipped and named. A team floor that needs a second one
  (`mode_required: true`) makes the review `ERROR`, never a quiet pass.
- No judge runs the change's code (`run_code`).
- Claude Code's file tools can read any file the runner's user can, its own login included. Rigour removes that login
  from what it prints and posts, which narrows the risk and does not end it: give the token to nothing else.

## The workflow

Copy this to `.github/workflows/rigour-review.yml` (or let `rigour setup --github` write it). Two things to set:

- **The version.** The `RIGOUR_VERSION` line pins the CLI. Set it to an exact version you have tested
  (`npm view @rigour-labs/cli version` prints the latest) and change it on purpose. Do not use `latest`:
  a new release would change your check without a pull request.
- **The model key (optional).** Add your provider's key as a repository secret named `RIGOUR_API_KEY`.
  Without it, the check runs the deterministic checks only.

```yaml
name: Rigour review
on:
  pull_request:

permissions:
  contents: read        # check out the code
  pull-requests: write  # post the inline comments and the summary comment

concurrency:
  group: rigour-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true  # a new push stops the review of the old one

jobs:
  review:
    runs-on: ubuntu-latest
    env:
      RIGOUR_VERSION: 'X.Y.Z'     # PIN: the exact @rigour-labs/cli version you tested
      RIGOUR_PROVIDER: claude     # used only when RIGOUR_API_KEY is set
      RIGOUR_MODEL: ''            # empty: the provider's default model; name one to control cost
      RIGOUR_API_BASE_URL: ''     # only for a gateway or self-hosted endpoint; built-in providers need none
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0  # the review diffs this branch against its base
          persist-credentials: false

      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: 22

      # First, before anything the pull request controls runs, outside the checkout; later steps run this node
      # on this install by absolute path, so nothing the pull request installs can replace either.
      # Every step that runs Rigour empties these, and its first line drops NODE_*, npm_config_*, GIT_*, LD_*,
      # DYLD_* and SSL_CERT_* variables an earlier step could have written to $GITHUB_ENV (see above).
      - name: Install Rigour
        working-directory: ${{ runner.temp }}
        env:
          BASH_ENV: ''
          ENV: ''
          LD_PRELOAD: ''
          LD_AUDIT: ''
          LD_LIBRARY_PATH: ''
          DYLD_INSERT_LIBRARIES: ''
          DYLD_LIBRARY_PATH: ''
          DYLD_FRAMEWORK_PATH: ''
          DYLD_FALLBACK_LIBRARY_PATH: ''
          NODE_OPTIONS: ''
        run: |
          for v in $(compgen -e); do case "$v" in NODE_*|npm_config_*|NPM_CONFIG_*|GIT_*|LD_*|DYLD_*|SSL_CERT_*) unset -v "$v" ;; esac; done
          export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$RUNNER_TEMP/rigour-no-config" GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null
          rm -rf "${{ runner.temp }}/rigour"
          mkdir -p "${{ runner.temp }}/rigour"
          npm install --prefix "${{ runner.temp }}/rigour" --userconfig /dev/null --registry=https://registry.npmjs.org --@rigour-labs:registry=https://registry.npmjs.org --ignore-scripts --no-audit --no-fund "@rigour-labs/cli@${RIGOUR_VERSION}"
          npm audit signatures --prefix "${{ runner.temp }}/rigour" --userconfig /dev/null --registry=https://registry.npmjs.org --@rigour-labs:registry=https://registry.npmjs.org
          ln -s "$(node -p process.execPath)" "${{ runner.temp }}/rigour/node"

      # TypeScript projects, advisory review only: install dependencies so the typed checks can load their types,
      # with their scripts off. Without them the typed checks are reported as not judged. Remove for other
      # projects, and for an enforcing review, which installs nothing from the pull request (see below).
      # npm runs the `git` and `node-options` a project .npmrc names while it fetches a git dependency, scripts off
      # or not: these override them (defence in depth only, see above).
      - name: Install project dependencies
        env:
          npm_config_git: git
          npm_config_node_options: --no-deprecation
        run: npm ci --ignore-scripts

      - name: Review the change
        env:
          BASH_ENV: ''
          ENV: ''
          LD_PRELOAD: ''
          LD_AUDIT: ''
          LD_LIBRARY_PATH: ''
          DYLD_INSERT_LIBRARIES: ''
          DYLD_LIBRARY_PATH: ''
          DYLD_FRAMEWORK_PATH: ''
          DYLD_FALLBACK_LIBRARY_PATH: ''
          NODE_OPTIONS: ''
          RIGOUR_API_KEY: ${{ secrets.RIGOUR_API_KEY }}
          BASE_REF: ${{ github.base_ref }}
        run: |
          for v in $(compgen -e); do case "$v" in NODE_*|npm_config_*|NPM_CONFIG_*|GIT_*|LD_*|DYLD_*|SSL_CERT_*) unset -v "$v" ;; esac; done
          export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$RUNNER_TEMP/rigour-no-config" GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null
          args=(review --base "origin/${BASE_REF}" --json)
          if [ -n "$RIGOUR_API_KEY" ]; then
            args+=(--deep --provider "$RIGOUR_PROVIDER")
            [ -n "$RIGOUR_MODEL" ] && args+=(--model-name "$RIGOUR_MODEL")
            [ -n "$RIGOUR_API_BASE_URL" ] && args+=(--api-base-url "$RIGOUR_API_BASE_URL")
          fi
          code=0
          "${{ runner.temp }}/rigour/node" "${{ runner.temp }}/rigour/node_modules/@rigour-labs/cli/dist/bin.js" "${args[@]}" > "$RUNNER_TEMP/rigour-review.json" || code=$?
          echo "rigour review exited $code"
          # Print the verdict and why a review did not finish. A report without a status is a run
          # that did not start (bad rigour.yml, a git error): print it and stop.
          "${{ runner.temp }}/rigour/node" -e '
            const r = require(process.argv[1]);
            if (!r.status) { console.error(JSON.stringify(r)); process.exit(1); }
            console.log("Verdict: " + r.status);
            if (r.gate_errors?.length) console.log("Could not run: " + r.gate_errors.join(", ") + ((r.typed_error || r.typed_not_run) ? " (" + (r.typed_error || r.typed_not_run) + ")" : ""));
            if (r.deep?.error) console.log("Model review did not run: " + r.deep.error);
          ' "$RUNNER_TEMP/rigour-review.json"

      - name: Post the review
        env:
          BASH_ENV: ''
          ENV: ''
          LD_PRELOAD: ''
          LD_AUDIT: ''
          LD_LIBRARY_PATH: ''
          DYLD_INSERT_LIBRARIES: ''
          DYLD_LIBRARY_PATH: ''
          DYLD_FRAMEWORK_PATH: ''
          DYLD_FALLBACK_LIBRARY_PATH: ''
          NODE_OPTIONS: ''
          GITHUB_TOKEN: ${{ github.token }}
        run: |
          for v in $(compgen -e); do case "$v" in NODE_*|npm_config_*|NPM_CONFIG_*|GIT_*|LD_*|DYLD_*|SSL_CERT_*) unset -v "$v" ;; esac; done
          export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$RUNNER_TEMP/rigour-no-config" GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null
          "${{ runner.temp }}/rigour/node" "${{ runner.temp }}/rigour/node_modules/@rigour-labs/cli/dist/bin.js" review-post --report "$RUNNER_TEMP/rigour-review.json" --max-comments 2
```

Notes on the workflow:

- **Node 22.13 or later.** The CLI requires it.
- **`fetch-depth: 0`.** The review finds where the branch left its base with `git merge-base`, which
  needs the history and the `origin/<base>` branch.
- **The key never goes on a command line.** Rigour reads `RIGOUR_API_KEY` from the environment.
- **A provider named without a key is an error,** not a quiet switch to another model. That is why the
  workflow adds `--provider` only when the secret is set.
- **Install Rigour as a devDependency instead, if you prefer.** Then `npm ci` installs the version your
  lockfile pins, it goes through your normal dependency review, and you run `npx --no-install rigour` in the two
  steps instead of the install above. The enforcing check below should not do this
  ([why](#make-it-a-required-check)).

### Optional: skip what was already reviewed

When a developer's agent reviews a risky function before the pull request (`rigour review-task`, then
`rigour review-ack` or the MCP `rigour_review` tool), Rigour records it locally. To let CI see those
records, run `rigour review-export` and commit `.rigour/reviewed.json` (hashes and verdicts only, no
code). The model review then skips functions whose exact code was already reviewed. Any edit to a
function makes its record stale. An enforcing check ignores these records.

### Cloud agents: keep acks and verdicts across runs

A cloud agent that reviews a pull request starts from a fresh clone each run, and its acks (`rigour_review_ack`) and
the reviewer's verdict (kept in the clone's git directory) go with the clone, so every push reviews everything again.
Save them at the end of a run and read them back at the start of the next:

```bash
mkdir -p "$RUNNER_TEMP/rigour-state"
rigour review-export --bundle "$RUNNER_TEMP/rigour-state/review-state.json"   # end of a run
rigour review-import --if-present "$RUNNER_TEMP/rigour-state/review-state.json" # start of the next
```

The file holds the acks (with their notes) and the branch's last verdict with its open items, keyed by branch, head
commit and tree. Import merges every ack this clone does not have: an ack is keyed by its function's content hash, so
one whose code changed since never matches, and one dated in the future is left out. It takes the verdict only on the
same branch, with its commits named by full commit id (a ref such as `HEAD` or a short id is refused), each this
branch's HEAD or an ancestor of it (a delta review builds on it), and never over a verdict the clone has on the same
commit or a later one; otherwise it says why it skipped it. An imported verdict is dated when it was imported, never
by the file.

**A bundle is only as trustworthy as whoever can write the cache that carries it.** A pull request's cache scope is
written by that pull request's own workflow runs, so a bundle restored there may be forged. Use it to save an agent's
time, never to decide a check. An enforcing run (`--independent`) reads neither acks nor a stored verdict, imported
or not, and readiness shows the model review as "not verified (stored verdict not trusted in enforcing run)", never as
passed; a review in CI without the reviewer does the same ("in CI"). A reviewer that runs in CI to advise builds on
the verdict ([above](#the-full-reviewer-on-a-pull-request)). Do not restore it in an enforcing workflow. For a cloud agent's own
runs, carry it with `actions/cache`, keyed by branch and commit, in a directory of its own: never cache
`${{ runner.temp }}/rigour`, where the workflows install Rigour and `node`, since a pull request's run could then
save a changed install for the next run to execute.

```yaml
      - uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0
        with:
          path: ${{ runner.temp }}/rigour-state
          key: rigour-review-state-${{ github.head_ref }}-${{ github.event.pull_request.head.sha }}
          restore-keys: rigour-review-state-${{ github.head_ref }}-
      - run: rigour review-import --if-present "$RUNNER_TEMP/rigour-state/review-state.json"
      # ... the agent's run ...
      - run: mkdir -p "$RUNNER_TEMP/rigour-state" && rigour review-export --bundle "$RUNNER_TEMP/rigour-state/review-state.json"
      - uses: actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0
        with:
          path: ${{ runner.temp }}/rigour-state
          key: rigour-review-state-${{ github.head_ref }}-${{ github.event.pull_request.head.sha }}
```

It contains review notes and verdicts that quote code: keep it in your own cache or artifact, never somewhere
public. The team database does not hold acks:
the file covers the throwaway clone without a schema change.

### The composite action

The repository root also contains a composite action (`action.yml`) that runs the same two commands.
If you use it, reference a release tag, which has the form `vX.Y.Z`
(`uses: rigour-labs/rigour@vX.Y.Z`), never `@main`, and set its `version` input to the same version:
the input defaults to `latest`, which is resolved from the registry when not enforcing. With `enforce: true` the
version is required and must be exact (`X.Y.Z`; a dist-tag such as `latest`, a path or a URL fails the job and says
so), and the action installs it the way the workflows above do: from registry.npmjs.org into the runner's temp
directory (ignoring the checkout's `.npmrc` and `node_modules`, every user `.npmrc`, and anything an earlier step left
in that directory, with install scripts off), checks it with `npm audit signatures`, and runs it from there by
absolute path with the `node` it was installed with. Every step that runs Rigour clears the loader and runtime
variables and the git configuration described [above](#set-up-with-rigour-setup---github). When not enforcing, the
action runs `node_modules/.bin/rigour` if the repository installs Rigour itself, and otherwise fetches the CLI with
`npx`. It does not install your project's dependencies. When not enforcing, add that step before it for a TypeScript
project. When enforcing, read "No pull request code before the review" under
[Make it a required check](#make-it-a-required-check). Its inputs are listed in `action.yml`; `post-as: check-run`
posts a check run ([below](#results-as-a-check-run)) and needs `checks: write` in the calling workflow.

### When a finding is fixed

On each push, `rigour review-post` looks at the threads Rigour itself started. One whose finding is gone gets one
line, `No longer reported as of <commit>`. Gone means:

- **A check's finding:** the check that found it ran again and reports it nowhere, not even as a note. One that is
  now switched off, was skipped or crashed closes nothing. A dismissal counts as gone.
- **The reviewer's finding:** the reviewer finished, the code under the comment changed, and no judge says it any
  more, not even as disputed or as a note. Judges are not the same twice, so silence alone closes nothing.
- **The single model pass's finding:** never. It looks only at the functions it judges risky, so not saying a
  thing again proves nothing.

A finding that comes back gets a new comment. A thread a person wrote in is answered and left for them to close, and
one a person closed or opened again stays as they left it.

**Closing the thread needs `contents: write`.** GitHub gives `resolveReviewThread` to no lesser token, and that one
can also push, so the job that reads the pull request never gets it. Without it the answer is posted and the thread
stays open. `rigour setup --github --close-threads` adds a job of its own for it, which checks nothing out, takes
nothing from the pull request, and runs `rigour review-post --close-threads`. A fork's pull request has a read-only
token, so its threads stay open.

### Ask for a review in a comment

`rigour setup --github --on-request` adds `rigour-request.yml`. A pull request comment that starts with
`/rigour review` then runs the last push's review again, and Rigour reacts to the comment with 👀. It is a fresh look:
the reviewer reads the whole change, whatever the earlier review found, and the summary comment is edited in place.

- **Who:** someone GitHub says may write to the repository. Anyone else's comment does nothing.
- **What it can touch:** it only starts the review's run again (`actions: write`) and reacts (`pull-requests: write`).
  A comment starts a workflow with the repository's secrets, on a fork's pull request too, so this one checks nothing
  out, installs nothing and uses no secret. The review runs as it did the first time: a fork's still gets no secrets.
- **When it cannot:** with no review on the pull request's last commit there is nothing to run again. It reacts with
  😕 and its run fails, saying so. GitHub runs a workflow again for up to 30 days, at most 50 times.

### Results as a check run

`rigour review-post --as check-run` puts every finding on one check run named **Rigour review**, each as an
annotation on its line, instead of inline comments. The summary comment is still posted and says the findings are
on the check run. It needs `checks: write` in the job's `permissions` (`rigour setup --github --check-run` adds it).

- Annotations go 50 per request, as GitHub requires, up to 500 per run; the summary counts any not annotated.
- The check run's conclusion is `success` on `PASS`. `FAIL` and `ERROR` are `neutral`, unless `--blocking` (which
  `--enforce` adds) makes them `failure`. `ERROR` is never `success`.
- It is idempotent per head commit: the run carries a hash of what it shows, so the same findings posted again
  update that run and add nothing. Different findings on the same commit (a re-run after a settings change) get a new
  run under the same name, which GitHub shows instead of the old one: annotations cannot be taken off a run.
- A fork's pull request has a read-only token: the check run is not posted, and the job log says why (HTTP 403).

## Make it a required check

By default the job posts and passes, whatever it found. To block merging on a `FAIL` or `ERROR`,
change two steps and add one.

**1. Review independently.** Add `--independent` to the review:

```bash
args=(review --base "origin/${BASE_REF}" --json --independent)
```

With `--independent` the review trusts nothing the pull request wrote:

- The model reviews every risky changed function, whatever agents recorded as reviewed
  (`.rigour/reviewed.json` and the local log are ignored). The summary says how many recorded reviews
  were set aside.
- `.rigour/dismissed.json`, the check outcomes and `rigour.yml` are read as of the merge base, not as
  the pull request left them. A pull request cannot dismiss its own finding or switch a check off. A
  dismissal made in the pull request takes effect once it is merged. A file named with `-c` is read as of the merge
  base too: one the base does not hold (a file outside the repository, or one only the pull request adds) is refused,
  never replaced by the defaults without a word.
- Nothing of the review is kept in your own Rigour database (`~/.rigour`, or `RIGOUR_HOME`): no scans, findings or
  pattern strengths, and no decay of the patterns your own repositories taught it. Reviewing someone else's checkout
  is not your history. A review in CI, or one that trusts only its base, keeps nothing there either.
- The typed checks build the TypeScript program with Rigour's own bundled compiler, never the checkout's
  `node_modules/typescript` (a fork can commit one), and never run its `svelte-kit sync`. The same holds for any
  review in CI. An enforcing review installs no dependencies, so for a project that declares any the typed checks
  do not run (`typed_not_judged`): readiness shows them as not verified, and they do not block. Where the dependencies are present, a
  SvelteKit project whose `tsconfig.json` extends `.svelte-kit/` gets `typed-checks-unavailable` with the reason,
  which blocks: see "No pull request code before the review" below for the ways out. On a person's own machine
  Rigour still uses the project's compiler and its sync.
- Not covered: dismissals of the reviewer's own items (`.rigour/dismissed-review-items.json`) are read
  from the pull request. They are off unless `review.reviewer.dismissals: true`; keep that off for an
  enforcing check.

**2. Use the pinned install, first, by absolute path.** Keep the "Install Rigour" step before the project's
install and call Rigour by its absolute path, not `rigour` or `npx --no-install rigour`: the pull request's own lockfile, its
install scripts and its `PATH` should not choose the binary that judges it. Remove the project's install step: an
enforcing job installs nothing from the pull request.

**No pull request code before the review.** An enforcing job must not run any of the pull request's
code in a step before Rigour: code run earlier in the job can change what later steps run (through
`GITHUB_ENV`, `GITHUB_PATH`, `NODE_PATH`, `npm_config_*`, or files in the runner's temp directory). That
includes installing its dependencies, even with `--ignore-scripts`: an install reads the pull request's own
package manager config, which can run a program (a `.npmrc` `git=`, a yarn plugin). Install them, if anything
needs them, in a separate job with no secrets, and never run a framework's sync (`svelte-kit sync`) or a build
before the review. Where the dependencies are present anyway (a runner that keeps them), a SvelteKit project,
whose tsconfig extends the generated `.svelte-kit/tsconfig.json`, reports `typed-checks-unavailable` and blocks. Two safe
ways out: set `gates.redundancy.enabled: false` in the base branch's rigour.yml, or run `svelte-kit sync` in a separate job with no secrets and pass `.svelte-kit/` to the enforcing job as an artifact.

**3. Fail after posting.** Add this as the last step, so the pull request shows why it failed:

```yaml
      - name: Enforce the verdict
        env:
          BASH_ENV: ''
          ENV: ''
          LD_PRELOAD: ''
          LD_AUDIT: ''
          LD_LIBRARY_PATH: ''
          DYLD_INSERT_LIBRARIES: ''
          DYLD_LIBRARY_PATH: ''
          DYLD_FRAMEWORK_PATH: ''
          DYLD_FALLBACK_LIBRARY_PATH: ''
          NODE_OPTIONS: ''
        run: |
          for v in $(compgen -e); do case "$v" in NODE_*|npm_config_*|NPM_CONFIG_*|GIT_*|LD_*|DYLD_*|SSL_CERT_*) unset -v "$v" ;; esac; done
          export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$RUNNER_TEMP/rigour-no-config" GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null
          status=$("${{ runner.temp }}/rigour/node" -e "process.stdout.write(String(require(process.argv[1]).status || 'ERROR'))" "$RUNNER_TEMP/rigour-review.json")
          echo "Rigour review: $status"
          [ "$status" = "PASS" ]
```

`FAIL` and `ERROR` both fail the job. Only `PASS` lets it pass.

### Require it on the branch

In the repository's settings, add a branch ruleset for your default branch with **Require status checks
to pass** and select the job's check (`review` in the workflow above). A pull request can then merge
only when the check passes.

A `pull_request` workflow runs the workflow file from the pull request, so a pull request can still
edit the workflow that judges it. To close that gap, either:

- protect `.github/workflows/` with a `CODEOWNERS` entry and require review from code owners, or
- on an organization or enterprise, use a ruleset with **Require workflows to pass before merging**,
  which runs a workflow stored in a repository you choose.

The summary comment also names any `rigour.yml` or `.rigour/` file the pull request edits, so a
reviewer sees a change to Rigour's own settings.

## What runs where

| What | Where | Notes |
| --- | --- | --- |
| Fast checks after every edit | Developer's machine | Agent hooks ([During development](./DEVELOPMENT.md#the-three-moments)). |
| Branch review before the agent says "done" | Developer's machine | Agent stop hook, at most three stops. |
| Branch review, format, lint, type check and related tests before `git push` | Developer's machine | git's `pre-push` hook, set up by `rigour setup`. |
| The reviewer (one judge or more) | Developer's machine | Uses the agents' own CLIs and logins ([The reviewer](./REVIEWER.md)). |
| Risky-function review by the agent (`rigour review-task`, `rigour review-ack`) | Developer's machine | Shared with CI only through a committed `.rigour/reviewed.json`. |
| Dismissing a finding (`rigour dismiss`) | Developer's machine | Shared through a committed `.rigour/dismissed.json`, which CI reads. |
| Learning from past reviews (`rigour learn-reviews`) | Developer's machine, or CI with `rigour setup --github` | Reads GitHub with `GITHUB_TOKEN`, the account named in `review.github_account`, or the `gh` login; writes local files only. In CI the learn and nightly workflows keep them in `actions/cache` and sync with the team database. |
| What happened after a merge (`rigour outcomes`) | Developer's machine, or CI with `rigour setup --github` | On the default branch's push after a merge, and nightly, in CI. |
| Branch review of the pull request (`rigour review --base`) | CI | Deterministic checks always. |
| Model review with an API key (`--deep` with `RIGOUR_API_KEY`) | CI, or a machine with a key | Riskiest changed functions only. |
| Posting comments (`rigour review-post`) | CI only | Needs the GitHub Actions environment. |

## Cost control

Only the model review costs money. The deterministic checks run on the runner.

- **No key, no cost.** Without `RIGOUR_API_KEY`, no model is called.
- **Only risky functions go to the model.** Rigour scores each changed function for risk. Functions
  below `gates.deep.router.min_score` (default 1) get the deterministic checks only, and at most
  `gates.deep.router.max_functions` (default 12) go to the model. When no changed function is risky, no
  model call is made.
- **Name the model.** `RIGOUR_MODEL` sets `--model-name`. Leaving it empty uses the provider's default
  model, which may not be the one you would pay for.
- **Skip what was reviewed.** A committed `.rigour/reviewed.json` lets the non-enforcing check skip
  functions already reviewed before the pull request. An enforcing check reviews them anyway.
- **Bound the run.** `gates.deep.budget_ms` caps the whole model review; files not started in time are
  reported as skipped. `gates.deep.max_tokens` and `gates.deep.timeout_ms` bound each call.
- **One review per pull request at a time.** The `concurrency` block cancels the review of an older push
  when a new one arrives.
- **See what each run cost.** The summary comment shows the model and the cost when it is known
  (reported by the provider, or tokens times list price; nothing for a model without a known price).

These settings are described in [Configuration](./CONFIGURATION.md).

## Pull requests from forks and Dependabot

GitHub limits what a `pull_request` workflow gets when the pull request comes from a fork:

- **Secrets are not passed**, except `GITHUB_TOKEN`. `RIGOUR_API_KEY` is empty, so the check runs the
  deterministic checks only.
- **`GITHUB_TOKEN` is read-only.** `rigour review-post` cannot post: it prints
  `Posted 0 inline comment(s); summary not updated.` and exits 0. The job summary is still written.
- **Dependabot pull requests are treated the same way.**

With the enforcing variant, the verdict still fails the job, and the job summary shows why.

Do not switch to `pull_request_target` to get secrets for forks. It runs with the base repository's
secrets and a write token, and checking out the pull request's code under it runs untrusted code with
both. GitHub's documentation warns against it.

## Exit codes

`rigour review`:

| Code | Meaning |
| --- | --- |
| 0 | `PASS` |
| 1 | `FAIL` |
| 2 | The command was called wrongly or the input is bad: invalid `rigour.yml`, a missing file, a git error, a provider named without a key. With `--json`, stdout has `{"error": ...}` instead of a report. |
| 3 | `ERROR`, or an internal error. |

The workflow above does not stop on 1 or 3: the report is still posted. It stops when the report has
no verdict (code 2 or an internal error), and prints why.

`rigour review-post` exits 0 when it ran, even if GitHub refused a comment. It exits non-zero, saying why,
when the report has no verdict (the review did not start), when it is not in GitHub Actions on a
`pull_request` event, or when it cannot read the report or list the pull request's comments.

## Troubleshooting

**`git merge-base origin/main HEAD failed`.** The checkout is shallow, or the base branch was not fetched. Set `fetch-depth: 0` on
`actions/checkout`.

**The verdict is `ERROR`.** The summary comment gives the verdict, not the reason. The "Review the
change" step's log prints it, from the report's `gate_errors`, `typed_error`, `typed_not_run` and `deep.error` fields:

- *Could not run: typed-checks-unavailable.* The project has a `tsconfig.json` Rigour could not load,
  usually because dependencies are not installed. Install them before the review step in an advisory job
  (an enforcing job installs nothing: there, for a project that declares dependencies, the typed checks are
  reported as not judged, `typed_not_judged`, instead). In CI or with `--independent --base`, Rigour builds the program with its own
  bundled TypeScript and never runs the checkout's code: a `tsconfig.json` that extends a generated one
  (`.svelte-kit/tsconfig.json`) cannot be loaded, so the check cannot run (`typed_not_run` says so) and
  blocks. Never run the sync before an enforcing review; instead set `gates.redundancy.enabled: false` in the base branch's rigour.yml, or run `svelte-kit sync` in a separate job with no secrets and pass `.svelte-kit/` to the enforcing job as an artifact.
- *Model review did not run.* A wrong key, provider, model name or base URL, or the provider failed.
  The message is the provider's error.

**The summary has no "Model:" line.** No model ran. The secret is not set, is named differently, or is
not available to this pull request (a fork or Dependabot).

**`--provider claude needs an API key`.** The workflow passed `--provider` without a key. Add
`--provider` only when `RIGOUR_API_KEY` is set, as the workflow above does.

**`summary not updated` and no inline comments.** The token cannot write to the pull request: the
`permissions` block is missing `pull-requests: write`, or the pull request is from a fork.

**A finding is in the summary but has no inline comment.** Only the first `--max-comments` findings are
posted inline. GitHub also refuses a comment on a line outside the pull request's diff; that comment is
dropped and the summary still goes out.

**Comments posted by another identity are not recognised.** Rigour treats only comments from
`github-actions[bot]` as its own. If you post with a GitHub App or another token, set
`RIGOUR_BOT_LOGIN` to that account's login in the post step, or every push adds a new summary comment.

**A dismissal in the pull request has no effect.** With `--independent`, dismissals are read from the
base branch. The dismissal applies once it is merged.
