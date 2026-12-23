# A public benchmark, on the plan you already have

[Code Review Bench](https://github.com/withmartian/code-review-benchmark) (MIT) keeps an offline set of 50 pull
requests from five open-source projects, the problems people found in them (173 "golden comments"), and what
CodeRabbit and some twenty other tools said about each. `pnpm benchmark:public` runs Rigour's reviewer on the same 50
and scores it by the benchmark's own counting, beside the published tools. It works with Claude Code or Codex signed
in on your machine and needs no API key.

It is a script for people working on Rigour, not a `rigour` command: it needs this repository and a clone of the
benchmark, and it says nothing about your code. To measure Rigour on your own pull requests, use the
[backtest](./BACKTEST.md), whose replay this script runs on.

No result of Rigour's is published here yet. This page says how to get one and how to read it.

## First: does every setting work with a real model?

```bash
pnpm install && pnpm build
node scripts/real-judge-check.mjs --out result.json
```

It reviews small repositories it makes itself, with the `claude` and `codex` signed in on your machine: a planted bug, a
harmless change, find-everything, the short prompt, the second look, the orchestrator, a context file, a related
repository, an MCP tool, `run_code` and a panel. It says pass or fail for each and posts nothing. That is a dozen small
reviews for each judge, on your plan. `--judge claude` runs one of them, `--only mcp,run-code` some of the checks. On Linux,
`run_code` needs [bubblewrap](./REVIEWER.md#on-linux) first.

## Run it

```bash
pnpm install && pnpm build
git clone https://github.com/withmartian/code-review-benchmark ~/bench/crb

# The published scores, counted again from the clone. No model, no network.
pnpm benchmark:public published --benchmark ~/bench/crb

# Five pull requests, one from each project: a look at what a review costs you before the rest.
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --limit 5 --judge-model claude-sonnet-5-5

# All of them. The five already reviewed are not reviewed again.
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --judge-model claude-sonnet-5-5
```

On a Codex plan, name Codex as the reviewer in a settings file and as the judge:

```yaml
# codex.yml
version: 1
review:
  reviewer:
    reviewers: [codex]
```

```bash
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --name codex --config codex.yml --judge codex --judge-model gpt-6.2-sol
```

The two CLIs mix: one can review and the other judge. `--config` takes any `rigour.yml`; without it Rigour's defaults
review. Name the reviewer's model there too (`review.reviewer.models`), so the result does not change when your CLI's
default does. Your own reviewer settings (`~/.rigour/settings.json`, `RIGOUR_REVIEWER_*`) are refused when they would
change the review, since nobody else could reproduce it.

A run that stops at a cap or a plan's limit says why. The same command carries on, after Ctrl-C too: a review or an
answer already there is never asked for again. The report is printed and kept in `<work>/runs/<name>/report.txt` and
`report.json`; `report` prints it again, and `--profile strict` or `all` scores the same answers under the benchmark's
other profiles.

## What it costs

- **Reviews.** At least one agent run per pull request, with a retry or a follow-up on some. Rigour's [spending
  caps](./REVIEWER.md) hold: by default $2 a review, and $10 and 40 runs a day, so all 50 take more than one day
  unless you raise them (`--max-usd-per-day`, `--max-runs-per-day`, `--max-usd-per-review`). The caps count per run
  name. The cap per review can cut a review short, so it is one of the settings: changing it takes a new `--name`. What
  a review of these pull requests really uses has not been measured; `--limit 5` tells you.
- **Matching.** One short question for each pair of a golden comment and a finding, as the benchmark asks it, and one
  about duplicates for each pull request: about 700 questions at four findings a pull request. Their dollars count
  toward the daily cost cap; their number does not count toward the run cap.
- The dollars shown are what the CLI's tokens would cost at API prices. On a plan nothing is billed: it is usage, and
  a plan's own limits can stop a run before Rigour's caps do. Codex reports tokens, which Rigour prices when it knows
  the model; a run it cannot price is said, and the cost caps cannot count it.
- **Disk and network.** The two snapshots of three pull requests from three projects took 284 MB, and a run's checkout
  about 200 MB more. Fetched once, with git, from public repositories: no GitHub token is needed.

## Who judges, and what can be compared

Whether a finding "is" a golden comment is decided by a model, and the model matters: CodeRabbit's published F1 goes
from 31.6% to 42.8% over the six published judges, on the same comments (each judge model also split them into issues
itself). So every report names its judge, and:

- **Your CLI judges with a model the benchmark published** (`--judge-model claude-sonnet-5-5`; the clone's
  `offline/results/` names them): the published tools are shown as scored by that same model, and compare directly.
- **Your CLI judges with any other model**: the report says INDICATIVE ONLY and shows each published tool's lowest and
  highest score over all published judges. To compare like with like, have the same judge score a published tool too:
  `--rejudge coderabbit` asks it about the comments CodeRabbit made (about 1,700 questions for all 50).
- **The benchmark's own code judges.** Every run also writes Rigour's findings in the format its steps 2.5 and 3 read,
  to `<work>/runs/<name>/pipeline/`. `--judge none` skips the CLI's judging and prints the commands. They need `uv`
  and an API key. `report` then shows that judge's scores as well.

The questions, their system messages and the list of tools the benchmark hides are read from your clone, never copied
here, so they are the ones that clone publishes. The counting is the benchmark's: a golden comment is found once
however many findings match it; a finding that matches any is never a false positive, nor is its duplicate; a match in
a category the profile leaves out (style and speculative, under the default Core) counts neither way; the scores are
of the sums over all pull requests. A question the judge never answered leaves its pull request unscored, not scored
as a miss.

Two rows are Rigour's. `rigour` counts what `rigour review --reviewer` shows a person: the checks' findings, what
blocks, the first five should-fixes and the review points. `rigour-blocking` counts only what would stop a push.

## Which code is reviewed

Every published tool reviewed a copy of the pull request, and the benchmark's data names the copies. A copy's default
branch is the base and its `refs/pull/1/head` the reviewed commit. The script reads both, checks the head against the
pull request the golden comments name, and works out where the branch left its base from commits alone. A pull request
whose copy is gone, or whose two heads differ, is listed as not scored with the reason.

Five of the 50 carry a note from the benchmark's authors that the reviewed commit is not in the original project (or
that no such pull request exists there). The copies hold those commits, and every tool was scored on them, so they are
reviewed too; `checkout` prints the note.

Rigour sees two snapshots, the base and the head, as two commits with no other history: no later fix, no commit
message. The review is blind (no pull request is looked up), so no human comment, title or description reaches it, and
no dependencies are installed. When Claude Code's record of a review shows it opened the clone or another run's
results, that review is not scored.

`checkout` does only this part, and prints each base and head:

```bash
pnpm benchmark:public checkout --benchmark ~/bench/crb --work ~/bench/work --repo sentry --limit 2
```

## Compare two settings

Give each setting a run of its own, and run one of them twice:

```bash
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --name plain        --judge-model claude-sonnet-5-5
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --name plain-again  --judge-model claude-sonnet-5-5
pnpm benchmark:public run --benchmark ~/bench/crb --work ~/bench/work --name second-look  --judge-model claude-sonnet-5-5 --config second-look.yml
pnpm benchmark:public compare --benchmark ~/bench/crb --work ~/bench/work plain plain-again second-look
```

where `second-look.yml` sets `review.reviewer.second_look: on` (or `orchestrator: on`, or anything else to try).

A model does not say the same thing twice, so two runs with the same settings score differently. `compare` says by how
much, on the pull requests every run scored, and calls a difference between settings real only when it is larger than
that and its 95% interval (drawing the pull requests again, 2,000 times) leaves out zero. Without a repeated run it
says that no difference can be called real. One repeat is a rough measure; more make it firmer.

## Known limits

- **Models may have seen these pull requests.** They are public and most are older than today's models. That can lift
  every tool's score, Rigour's included, and newer models' the most: a published tool's number is from the day it was
  run, with the models of that day. The backtest on your own private history has no such problem.
- **Rigour works with less than the others did.** The published tools saw the title and the description. Rigour's
  check of the description's claims, its merge-impact step, lessons and the pull request's own discussion have nothing
  to work on.
- **The golden comments are not everything that is wrong.** A true finding nobody wrote down counts as a false
  positive, for every tool.
- **A finding is a candidate as it is.** For the other tools a model first split their comments into issues. Rigour's
  findings are single issues already, so that step is skipped.
- **A CLI is not the bare API.** Claude Code is asked with no tools and the benchmark's system message in place of its
  own. Codex takes no such message, so the benchmark's goes in front of the question, after Codex's own instructions.
- **50 pull requests are few.** A few points of F1 between two tools can be chance.
- A partial run is labelled PARTIAL, and its table scores the published tools on the same pull requests only. Its
  numbers are not the benchmark's.
