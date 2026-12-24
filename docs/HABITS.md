# Your team's habits

Every team does some things the same way without having written it down: everyone imports the project's own `http`
client and no one the `axios` package under it, hook files are all in kebab-case, every handler has a schema beside it.
A new colleague picks this up in a week. An agent does not: it writes what it has seen most in other projects.

Rigour notices such a habit, asks a person **once** whether it is how the team wants it, with the evidence, and from
then on tells every agent:

```text
252 of 274 files in `apps/web` that need one or the other import `cn` from `@/lib/cn` instead of the `clsx` package.
Is that how your team wants it?
```

- **Yes**: it is part of [the briefing](./BRIEF.md) of every agent that is about to change files it is for.
- **No**: it is remembered, and never asked again.
- Until someone answers, no agent is told: a habit nobody confirmed is a count, not a rule.

A habit is told before the code is written, and named again beside the functions `rigour review-task` and the
`rigour_review` tool list for a careful look. It never blocks anything: no check fails on it, no model that reviews the change is given it,
and no agent is held at the finish for it. For something that must hold, [write a rule](./RULES.md).

## When you are asked

Rigour looks once a day at most, at the first prompt of an agent's session or when you open Studio, in a process of its
own that nothing waits for. It reads the code again only when at least ten files changed since the last look. It does not
look in CI, nor where briefings or lessons (`gates.deep.review_lessons`) are off.

At most three habits wait for your answer at a time, and the next comes as you answer one. The order is what an agent
would otherwise get wrong most:

1. what people had to ask for or correct, most often first;
2. the project's own way to something, in the most files first;
3. what no neighbouring file's name shows, such as the error class or the file that must come with this one;
4. names and style, then how tests are written.

You answer in Studio, under *Needs you* on *This week*, with `rigour answer` in your terminal, or in the agent's chat
([Questions for you](./AGENTS.md#questions-for-you)). An agent cannot answer for you. A question goes away unanswered
when what it asks about is no longer so.

After an answer you are not asked about the same way of doing the same thing in a folder inside that place, or around
it. A teammate's no is not known on your machine: only a yes is shared.

## After a yes

The habit is kept with the team's [lessons](./LESSONS.md), so every worktree has it, and so does your team: through
`.rigour/review-lessons.json` where you commit it, or a [team database](./TEAM_DATABASE.md) once an `sme` or `owner` said
yes. An agent hears it once a session, with the first file it is for, and how many files do it now:

```text
1. Import `cn` from `@/lib/cn`, the project's own, instead of the `clsx` package. (your team's habit, 252 of 274 files here)
```

At most three are told for a file and five for a task, beside the rest of the briefing.

**When the team moves on.** A habit you confirmed is told while at least three in four files still follow it. Once fewer
do, no agent is told until they do again; Studio's *Memory* page says so. A new way that nine in ten files follow is a new
question. The files are counted at the daily look, so a change of ways made today is seen tomorrow. To end a habit at
once, take it back on the *Memory* page, or with `rigour learn-reviews --take-back <id>`. One that came from requests
has no files to count, and holds until someone takes it back.

## What counts as a habit in the code

At least 20 committed files show it one way or the other, and at least nine in ten of those do it the same way. The
question gives the count, and with it come three files that do and up to two that do not. A file that uses another of the
project's own modules instead of the package is neither: it is not counted in the question, and many of them mean there
is no one way to ask about.

| Kind | Examples |
| --- | --- |
| The project's own way to something (JavaScript, TypeScript) | its own client, logger, hook, settings module or design system, instead of the package (or `fetch`, `console`, `process.env`) under it |
| Where things go and what they are called | `*Repository.ts` in every `repositories/` folder, `*.handler.ts` with a `*.schema.ts` beside it, the casing of component, hook, class and other files (JavaScript, TypeScript) |
| How code is written | an error class over a plain `Error`; components as functions or arrow functions, exported by name or as the default, props as `type` or `interface`; `import type`; Python's `from __future__ import annotations`, `X \| None` and exception class; Go's `errors.Wrap`; Ruby's frozen strings; PHP's strict types, final classes and promoted properties; Java's constructor injection; a licence header |
| How tests are written | beside the code or in a folder, their names, runner and assertions, functions or classes |

In a monorepo a habit can hold in one package and not in the next. It is then asked about, and told, for that package
alone. A repository that is mixed gives none.

## What does not

- Anything a formatter or a linter enforces already. Rigour reads the config files of ESLint, Biome, Oxlint, Ruff,
  RuboCop, golangci-lint and Pint as text; it never runs them. A rule that a shared preset from a package turns on is
  not seen, except for the best-known presets.
- Anything one of the team's [written rules](./RULES.md) speaks of, whether it says the same or the opposite.
- What any agent does without being told, such as wrapping Go errors with `%w`.
- Tests aside, what is in test, generated, vendored, example and documentation files.
- A folder that is only a little more alike than the rest of a mixed repository.

## What people keep asking for

A habit also shows in what people ask for in reviews, or correct in what an agent wrote. When the same request comes up
in a second pull request or session, or from a second person, Rigour asks about it once, and shows who asked and where.

Two requests are one only when they are about the same thing and want the same of it, compared by their words and the
code they name, with no model. Rigour would rather miss a pair worded differently than join two that differ. A review
bot's comments do not count, nor does a request a person already decided on as a [lesson](./LESSONS.md).

Everything is worked out on your machine, from the repository and the lessons Rigour keeps for it. Nothing is sent.
