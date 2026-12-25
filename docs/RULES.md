# Rules your team wrote

Your team's rules live in `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, Cursor rules (`.cursor/rules`) and
`.github/copilot-instructions.md`. Agents read them and forget them. Rigour holds a change to the ones worded as
orders, without a model of its own, and says plainly which ones nothing checked.

```bash
rigour rules          # every rule: what breaking it does, and how it gets checked
```

## What stops the work

A rule stops the work when it is worded as an order: *must*, *must not*, *is forbidden*, or a sentence that opens with
*never*, *always* or *do not*. Anything else is advice, which is only said. *Every*, *only* and *required* do not make a
rule an order by themselves, and neither does a sentence that states a fact ("the cache never expires").

A person can set any rule to `stop`, `warn` or `off`, in Studio (Governance, *Rules your team wrote*) or with
`rigour rules set <id> stop|warn|off|default`. It is written to `rigour.yml`, for you to commit:

```yaml
rules:
  1a2b3c4d5e:
    mode: warn
    rule: Never use `as any`; write the type.
```

A rule's words are changed in its own file, since every agent reads that file too. A reworded rule has a new id and
follows its wording again.

## How a rule is checked

Rigour starts with the added lines. It looks for named bans such as “Never use `console.log`” and checks
specific TypeScript patterns for orders about dead code and error handling. These checks can identify unused local
functions, contradictory numeric bounds and empty catches. A clean literal check covers only that name.
If a rule also specifies a replacement, Rigour must check that part too. A direct wrapper around an imported
helper can be checked locally. More complex data flow needs review.

For unresolved orders, including those with no clear file or symbol, an ordinary local review automatically
asks the first eligible configured [reviewer CLI](./REVIEWER.md) to check the current diff. This focused check
runs separately from full pull request review. See [what leaves the machine](./SECURITY.md#the-reviewer-your-agent-clis).
A reported break must quote the added line and give a fix. A finding of compliance or inapplicability must quote
a changed line from every file in scope. Rigour verifies the locations and quotes. The model can still misjudge intent.

The writing agent can record its own assessment with

```bash
rigour rules answer <id> --verdict kept|broken|not-applicable --quote "<a line of the change>" --note "<what it checked>"
```

The answer holds until a file it concerns changes. A reported break blocks. The writer’s assurance alone leaves the rule unverified.

## A rule nothing can check, worded so that something can

In 11 public projects, half of the must rules (225 of 447) name no file or code. Your agent can read
the code and propose a more specific wording for you to approve.

```text
Customer messages must never hold internal details.
Every message in `src/messages/` must go through `publicText()`, so that it holds no internal details.
```

- **When it is asked.** Once the agent has no concrete repair left, it can be asked to clarify one outstanding order. Rigour selects one from a
  rules file of a folder it changed, or one that shares words with its change. At most one a day in a repository, each
  rule once, never while an earlier wording waits for you, and never in a report-only week or where `ask_agent` is off.
  A proposal does not clear an unchecked order. To start it yourself, `rigour rules` marks these rules; ask your agent to run `rigour rules word <id>`.
- **What the agent does.** It proposes a wording with `rigour rules word <id> --as '…'`, or says with
  `--judgment '<why>'` that no file or code settles the rule. That is remembered, shown in `rigour rules`, and not asked
  again.
- **What is refused.** A wording that still names nothing Rigour can match to a change, names a file or code that is not
  there where the rule applies, is no longer an order or says *should* where the rule did not, or would be more than that
  one rule in its place. Rigour does not judge whether the new wording asks the same thing. It says when the number of
  orders differs, and shows you both.
- **What you see.** The old words, the new ones, what they name and in how many files, and how many of the last 50
  commits they would have stopped or asked about. A rule about a wide folder is asked about often: that count tells you.
- **Your answer.** In the chat, with `rigour answer <id> yes|no`, or in Studio. A no is final. A yes changes that rule in
  its file, with its marker, indentation, wrapping and line endings kept, and leaves the change for you to commit. What
  hangs under the rule (nested points, an example, a *Why*) stays. If the rule's words changed since, nothing is written
  and the question is withdrawn.

Rigour does not offer this for a rules file git does not track, one that says it is generated, one in a vendored folder,
or a link to a file outside the repository.

## When one is broken

- The edit hook can report a named ban immediately. The finish hook checks the change and sends the rule,
  line and repair back to the writer. On the next finish it checks the new diff. A clean check sends no repair.
- `rigour review` exits 1 for a blocking finding. If a required check remains unresolved and there is no
  finding, the review reports `ERROR` and exits 3. Technical readiness stays `unknown` for an unchecked order.
  A missing CLI, an exhausted budget, a timeout or unverifiable evidence cannot clear it.
- CI and independent reviews use the base rules. They do not rely on the local writer’s assurance or run
  this automatic CLI check. Unresolved orders still count as unchecked.
- Enforcing hooks hold unresolved orders. The finish hook limits retries to three consecutive holds.
  Report-only hooks leave the decision to the person. The enforcing push check still runs independently.

`gates.team_rules.ask_agent: false` stops questions to the writer. `gates.team_rules.enabled: false` turns off the rule gate.

## Accepting a break

Sometimes breaking the rule is right. A person accepts it, for that line, with a reason:

```bash
rigour dismiss <key> --reason "the vendor's callback has no type"
```

It shows the rule and the line, and asks at the terminal. Studio's *Needs you* list does the same. The reason, the
person's git email and the line go to `.rigour/rule-overrides.json`: commit it with the change. If the line changes, the
rule holds again.

An agent cannot do this for a person in passing:

- the command refuses in a shell Claude Code, Cursor's agent, Codex, Gemini CLI or Cline runs, and anywhere there is no
  terminal to answer at;
- Studio refuses when an agent started it, or when it was not started at a terminal;
- an entry written straight into `.rigour/rule-overrides.json`, or a mode loosened in `rigour.yml`, counts only once it
  is on the base branch, or when Rigour's own record outside the repository (`~/.rigour`) says a person made it here.

An agent can also edit the rule itself. On its own machine the edited file is the one read, so the push and the review
name every must rule the change took out or reworded, for you to look at. A wording you said yes to is not named on your
machine; a check without your record, as in CI, still names it.

This guards against an agent deciding for you, not against one set on it: a program that runs as you can write what you
can. The check that a change cannot talk its way past is the one that reads the base alone:
[`rigour review --base origin/main --independent`](./CONFIGURATION.md#a-branch-cannot-loosen-its-own-review). There, an
accepted break counts once it is merged. For the same reason, a teammate who checks out the branch before then is told
about the break again.
