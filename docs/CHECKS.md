# What Rigour checks, and how accurate it is

This page lists every check Rigour runs, what each one finds, and whether its findings block or are only notes. It then explains how Rigour decides what to show you, and how to measure its precision on your own code.

Every setting named here is listed with its default in [CONFIG_REFERENCE.md](CONFIG_REFERENCE.md).

## What blocks

One rule decides what blocks, in `packages/rigour-core/src/review/quiet.ts` (`mustFix`). The review verdict, the stop hook and the push gate all use it, so they never disagree about a finding. A rule that says how sure it is (the finding's `certainty`) decides first: only a `proven` finding blocks, and one marked `likely` or `possible` never does, whatever its check or severity. Otherwise a finding blocks when any of these is true:

- It comes from a **proven** check: one that traces the defect itself rather than guessing at it. These gate ids are proven: `semantic-bugs`, `hallucinated-imports`, `security-patterns`, `deep-analysis`, `diff-tests`, `unused-export`, `orphan-file`, `offset-paging`, `unbounded-window`, `duplicate-function`, `partial-fix`, `partial-wiring`, `migration-order`, `duplicate-null-filter`, `nullable-filtered-column`, `optional-always-supplied`, `write-only-property`, `typed-checks-unavailable`. `unused-export`, `orphan-file`, `offset-paging`, `unbounded-window`, `duplicate-function`, `partial-fix` and `partial-wiring` block only when the team turns on their `block` setting (below); otherwise they are notes.
- Its severity is `critical`.
- Its severity is `high` and it was verified (the semantic rules and verified model findings set this), or it came from a security check.

Everything else is a **note**: listed with `rigour review --notes`, never deciding the verdict. A security note is shown at most `high` and any other note at most `medium`, whatever its check's own label: "high" in a review means an impact Rigour stands behind.

Three more things can block, outside that rule:

- **Branch checks**, before an agent stops (on a branch) and before a push: the branch no longer merges cleanly into main (`merge-conflict`), or a file still names a file the branch deleted (`stale-reference`).
- **The repository's own tools**, before a push only: formatter, linter, type check, related tests, the type-checked lint overlay and knip. See [The push-time toolchain](#the-push-time-toolchain).
- **A check that could not run.** If a proven check crashes, or the TypeScript program for the typed checks cannot be built, the review is `ERROR` (exit code 3), never a pass.

Two settings change the picture:

- `review.include_heuristics: true` makes every finding on a changed line count, notes included. With it on, notes block too.
- A finding must sit on a line the change touched to block. A finding about a whole file (no line) is shown as a note. A finding with no file at all is counted and not listed.

## Where each check runs

| Moment | What runs |
|:---|:---|
| After every edit (agent hook) | A fast per-file subset: protected paths, file size, hallucinated imports and promise safety (JS/TS), security patterns, the write contract (JS/TS). See [After-edit checks](#after-edit-checks). |
| Before the agent says done (stop hook) | The review below, without the typed checks, plus the branch checks when on a branch. At most three stops. It also asks the agent, once per session for each, to check the change against the team's verified review lessons that apply to it (and the repository rules that name it, when `gates.deep.repo_rules` is on). |
| Before `git push` | The review with the typed checks, the branch checks, and the push-time toolchain. The reviewer too, when it is turned on ([REVIEWER.md](REVIEWER.md)). |
| `rigour review` | The review with the typed checks. No branch checks, no toolchain. Model review only when you pass `--deep`, `--pro`, `--max` or `-k` ([MODEL_REVIEW.md](MODEL_REVIEW.md)). |
| All four above | Where the change reaches another repository through a name both use: advice, never a block ([OTHER_REPOSITORIES.md](OTHER_REPOSITORIES.md)). |
| `rigour check` | The repository-wide gates and the `commands:` in rigour.yml. None of the review-only checks. |

### `rigour review` and `rigour check` compared

| | `rigour review` | `rigour check` |
|:---|:---|:---|
| What it looks at | The files a change touched (uncommitted work, `--base <ref>`, `--diff` or stdin) | The whole repository, or the paths you pass |
| Gates from the gate runner | Yes, scoped to the changed files | Yes |
| Review-only checks (unused exports, orphan files, query shapes, duplicate functions, partial fixes and wiring, optional parameters, quadratic copies, migration order) | Yes | No |
| Typed checks (redundancy) | Yes | No |
| `commands:` from rigour.yml | No (they run at push) | Yes; a command that exits non-zero is a finding |
| Which findings count | Only those on changed lines that the base did not already have | Every finding |
| What fails | Blocking findings only (the rule above) | The same rule: a finding `rigour review` would block, plus a `commands:` entry that exits non-zero, a gate that crashed and the retry loop breaker. Every other finding is a note: listed, never a fail. `--strict` fails on any finding (the write contract's notes aside, unless `write_contract.block` is on) |
| Dismissals and muting | Applied | Not applied |
| Without a rigour.yml | Rigour's defaults | Rigour's defaults; the report goes to Rigour's folder for the repository (`~/.rigour/repos/<id>/`), not the working tree |
| Exit codes | 0 pass, 1 fail, 3 a check could not run | 0 pass, 1 fail, 2 config error (an invalid rigour.yml, or a `-c` file that is not there), 3 model review asked for but could not run |

Use `rigour review` for changes and pull requests ([CI.md](CI.md)). `rigour check` is a whole-repository audit; on an existing codebase it will report the code's history, not your change.

## The checks

"Default" says whether the check runs without configuration. "Blocks" applies the rule above to the severities each check produces.

### Correctness of the change

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Semantic bugs | Type-aware rules that trace a value from where it enters to where it does harm, across files. See [Semantic rules](#semantic-rules). | JS/TS | `semantic-bugs` | On | Yes |
| Behaviour change | Runs changed exported functions before and after the change and reports inputs whose result changed. `rigour review --diff-tests` with `--max` or `-k`; vitest or jest packages. Refused in CI and in an independent review, which never run the change's code. | JS/TS | `diff-tests` | On request | Note, since an intended change also changes behaviour; blocks when the pull request's goal declares an invariant ([GOAL.md](GOAL.md)). Any one invariant makes every difference block, also in functions it is not about |
| Partial fix | A change adds a broader condition, but the narrower one it replaces is still tested elsewhere in the same folder. | JS/TS, Svelte | `partial-fix` | On (`change_sweep`) | Note; `change_sweep.block: true` makes it block |
| Partial wiring | A change adds a prop to some mounts of a component, and a sibling mount of the same kind (agreeing on a literal prop in at least three files) still lacks it. | Svelte, JSX/TSX | `partial-wiring` | On (`change_sweep`) | Note; `change_sweep.block: true` makes it block |
| Logic drift | A comparison operator changed in a function (`>=` became `>`) compared with the main branch. Return and branch count changes are opt-in (`track_returns`, `track_branches`). | Languages with an adapter (see below) | `logic-drift` | On | Note |
| Async and error safety | Unhandled promises, unsafe `fetch`, async functions that never await, `.Result`/`.Wait()` deadlock risks, and similar. | JS/TS, Python, Go, Ruby, C# | `promise-safety` | On | Note |
| Side effects | Timers never cleared, spawned processes never reaped, infinite loops doing I/O, retries without a limit, file watchers that trigger themselves, leaked resources, unbounded recursion, restart loops. | JS/TS, Python, Go, Rust, C#, Java, Ruby | `side-effect-analysis` | On | Note; `block: true` makes the critical ones (infinite I/O loops, self-triggering watchers, restart loops) block |
| Inconsistent error handling | The same error type handled in more than `max_strategies_per_type` ways across files. A handler that only hands the error to a helper (`return handle(e)`) is no way of its own. | Languages with an adapter | `inconsistent-error-handling` | On | Note |
| Model review | Findings from a model that read the changed code. Only when you ask for one. | Any | `deep-analysis` | On request | Yes |

"Languages with an adapter" means JS/TS, Python, Go, Ruby, C#, Java, Kotlin and Rust.

### The change against its goal

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Goal scope | A changed file outside the `Scope` the pull request's description declares, or inside its `Out of scope`. Tests, snapshots, lockfiles, changelogs and release notes are exempt. See [The goal check](GOAL.md). | Any | `goal-scope` | Off (`review.goal`) | Yes |
| Goal done when | A `Done when` item in the description names a file or symbol the change never touches. | Any | `goal-done-when` | Off (`review.goal`) | A file blocks; a symbol is a note |

### Dead code and duplication

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Unused export | An export on an added line that no other file imports from its module, or from a barrel that re-exports the module with `export * from` (a chain of them too). A test is not a consumer, except of a test helper (a path with `test-utils`, `test-helpers`, `test-setup`, `fixtures`, `__fixtures__`, `mocks` or `__mocks__`). Framework route and hook exports are skipped, and so is a module loaded by a path no file writes out whole: one an `import()`, `import.meta.resolve`, `require`, `require.resolve` or `new URL()` template (`` `./src/stub-${name}.js` ``) or a Vite `import.meta.glob` pattern can name. An `export` line inside a string or template (code a plugin generates) is not an export. | JS/TS, Svelte | `unused-export` | On | Note; `block: true` makes it block |
| Compiled lesson | A verified review lesson a person compiled into a check: a symbol it forbids, or one it requires a partner for within three lines, on a changed line. Only approved checks run ([REVIEWER.md](REVIEWER.md#lessons-compiled-into-checks)). | Any | `compiled-lesson` | On | Note; `block: true` makes it block |
| Rule your team wrote | A must rule from `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, Cursor rules or Copilot instructions that an added line breaks by its words, or that the agent says its change breaks ([Rules your team wrote](RULES.md)). Rules nothing checked are named, not passed. | Any | `team-rule` | On | Yes; per rule under `rules` |
| Orphaned file | A new code file that nothing imports or runs. Routes, hooks, tests, migrations and config files (`vite.config.ts`, and variants such as `vite.config-partial.js` or `vitest.config.e2e.ts`) are skipped. A file named alone in quotes (`resolve(root, 'entry.js')`, `"main": "index.js"`) counts as named when it sits beside the naming file or in a folder above it. A folder of new files that only import each other is reported as a whole. | JS/TS, Svelte | `orphan-file` | On | Note; `block: true` makes it block |
| Duplicate function | A function the change adds whose body already exists anywhere in the repository, under any name, also with its variables renamed (comments, layout, quotes and semicolons ignored; at least 25 tokens). One that only moved is not reported, nor one in a test, an example or a migration. In JS/TS and Svelte, also a changed function with the same body as another in the touched files (at least 4 statements and 6 lines). | JS/TS, Vue, Svelte, Python, Go, Rust, Java, Kotlin, C#, Ruby, PHP | `duplicate-function` | On | Note; `duplicate_functions.block: true` makes it block |
| Optional member every host supplies | An optional property that every object providing it sets. | TypeScript | `optional-always-supplied` | On (`redundancy`) | Yes |
| Write-only property | A property the hosts set that nothing reads. It blocks only when the value is shown never to leave. Stored in a container (`map.set`, `push`, `add`, an index assignment), returned from an exported function nothing in the program calls, serialised (also inside another type, or as an object literal passed to `Response.json`), or put in a string, it is a hint naming where. A read through a same-shape type it was carried as counts as a read. | TypeScript | `write-only-property` | On (`redundancy`) | Yes |
| Optional only for tests | A parameter the change adds as optional that every non-test call passes. | JS/TS | `optional-for-tests` | On | Note |
| Near-duplicate across files | Functions in different files that are near-identical by structure or meaning, even with different names. | JS/TS, Python, Go, Rust | `duplication-drift` | On | Note |
| Reference to a deleted file | A file that still names a file the branch deleted. Stop and push only. | Code, docs, config, scripts | `stale-reference` | On | Yes (branch check) |

### Data and queries

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Offset paging | `.range()` or `.offset()` inside a loop or a pager callback on an added line. Each page re-reads the rows before it, and rows inserted mid-sweep are skipped or read twice. | JS/TS (query-builder chains) | `offset-paging` | On (`query_patterns`) | Note; `query_patterns.block: true` makes it block |
| Unbounded window | A lower bound on a time column taken from a window object, with no upper bound on the same column in the same query. A bare "since" query is not reported. | JS/TS | `unbounded-window` | On (`query_patterns`) | Note; `query_patterns.block: true` makes it block |
| Redundant null filter | `.not(col, 'is', null)` in a chain that already ranges or equals on `col`. | TypeScript | `duplicate-null-filter` | On (`redundancy`) | Yes |
| Nullable type for a filtered column | The query filters a column non-null, but the row type still says `\| null`, so every guard on it is dead. It reads the column's effective type in the row the query returns: a row type that already narrowed it (`Base & { col: string }`, a mapped type that drops `null`) is not reported. | TypeScript | `nullable-filtered-column` | On (`redundancy`) | Yes |
| Dead null guard | A guard (`??`, `?.`, `== null`, `!x.col`, a truthiness test) on a column every query returning the row type filters non-null, while no code builds that row with the column missing or null. A string column's truthiness test is reported with the empty-string case named; number and boolean ones are not reported. | TypeScript | `dead-null-guard` | On (`redundancy`) | Note |
| Constant member | A property every production object of the type sets to the same literal, while code branches on it: the other branches never run outside tests. | TypeScript | `constant-member` | On (`redundancy`) | Note |
| Constant argument | A parameter every production call (two or more) passes the same literal, while the body branches on it. A function passed around as a value is never reported. | TypeScript | `constant-argument` | On (`redundancy`) | Note |
| Nullable type for a NOT NULL column | The row type of `.from('t')` says `\| null` for a column the migrations in `schema_migrations` make NOT NULL. | TypeScript | `nullable-not-null-column` | On (`redundancy`) | Note |
| Quadratic copy | An accumulator copied whole on every loop step (`acc = [...acc, item]`). | JS/TS | `quadratic-copy` | On (`change_sweep`) | Note |
| Migration out of order | A migration the change adds that sorts before the newest migration on the base. Only folders in `dirs` (default `**/supabase/migrations`). | SQL migrations | `migration-order` | Off | Yes, when enabled |
| Unindexed read | A supabase-js read whose table, as the repository's migrations define it, has no index that can serve it. Row-level policies and partial indexes are taken into account. | JS/TS, SQL migrations | `unindexed-reads` | Off | Note |
| Write the database will reject | A supabase-js insert or upsert, or a raw SQL `INSERT` in a string, that the table's migrations say the database will reject: a required column no row sets, bulk rows whose keys differ, a literal outside a CHECK list or enum, an ON CONFLICT target with no unique constraint. See [The write contract](#the-write-contract). | JS/TS, SQL migrations | `write-contract` | On (`write_contract`) | Note; `write_contract.block: true` makes it block |

### Security and secrets

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Security patterns | SQL injection, XSS, path traversal, hardcoded secrets, insecure randomness, command injection and more. Only findings at or above `block_on_severity` (default `high`) are reported. A call written in a string literal or a comment (`MSG = "subprocess.call(cmd, shell=True)"`) is not a call; patterns about a string's contents (secrets, keys, header values) still match inside strings. Code inside a string interpolation (`f"{…}"`, `${…}`) counts as string, and a string spanning lines is read as code past its first line. | JS/TS, Python; secret patterns also Java and Go | `security-patterns` | On | A credential in a format only a real secret has (AWS access key, Stripe live key, `sk-`/`ghp_`-style keys, a private key block) blocks; every other pattern is a note, since it cannot see whether its input is trusted. `security.block: true` (set by the healthcare, fintech, government and devsecops presets) makes every pattern block, a secret in a plain assignment included: a secret-named key given a literal that is no placeholder, reference, test value or documented example (`password = "…"`, `dbPassword = "…"` or `apiToken: "…"` in code, JSON, YAML or TOML, never a name inside a longer word such as `passwordless`; `DB_PASSWORD=…` in a .env file; finding type `secret_assignment`). Without it, that one is a note like the others. `security.secret_assignments: false` turns it off. A hard-coded secret's fix says to rotate the key when its line is in a commit, and to take it out before committing when it is not |
| Frontend secret exposure | A server secret referenced from a file that ships to the browser (`process.env.X` / `import.meta.env.X` without a public prefix), or a live key literal in source. Only `critical` and `high` are reported by default. | JS/TS, Vue, Svelte | `frontend-secret-exposure` | On | A literal secret key (it ships in the bundle) blocks; a secret-named variable is a note, since bundlers inline only public-prefixed ones. With `security.block: true` the variable blocks too. One key is one finding: where the security check reports the same line as a hard-coded secret, only that finding is kept (its hint says when the file ships to the browser). A literal key in a file not known to be client code is reported as a key in source, not a frontend exposure, and a CommonJS module (`require`, `module.exports`, no ES import or export) is Node code: no secret-named variable is reported there |
| Prototype pollution | A write through `__proto__`, `constructor` or `prototype` (likely); a read of one, or an `Object.assign({}, …)` merge (possible). Pollution needs a key an attacker controls, which the rule cannot trace. | JS/TS | `ast-analysis` (`SECURITY_PROTOTYPE_POLLUTION`, `…_MERGE`) | On | Note; with `security.block: true` a write blocks |
| Unsafe call | A dangerous execution sink found from the syntax tree. | Go, Java, Rust, C#, C++ | `ast-analysis` (`SME_SECURITY_SINK`) | On | Yes |
| Security-deprecated API | An API deprecated for security reasons (`new Buffer()`, weak hashes and similar), used in code: the same text in a string literal or a comment is not a use. A note by default (deprecated is not always vulnerable); with `block_security_deprecated: true` it is critical and blocks. Python and Go test files are skipped. | JS/TS, Python, Go, C#, Java | `deprecated-apis` | On | Note; `block_security_deprecated: true` makes it block |

### Mistakes coding agents make

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Hallucinated import | An import of a package, file or module that does not exist in the project, its manifests or the standard library. A Rust file is checked against its own crate's Cargo.toml and its workspace; a Go file against go.mod, including the modules it requires. With no manifest found, an unresolved import is a note, not a block. In Ruby, C#, Java and Kotlin a manifest can't prove an import wrong (a package may use any name inside, and what it depends on can be imported too), so one that nothing declares is a note, and nothing at all when another file already imports from the same place; the compiler or the test run settles it. A missing `require_relative` file is still a finding. In JS/TS, a bare package must be a built-in, declared in the nearest package.json or the workspace root's, a workspace package, or installed; nothing is fetched. A module with a scheme (`node:fs`, `bun:sqlite`, `cloudflare:sockets`, `astro:content`, `virtual:x`, `npm:x`, `jsr:x`, a URL) is the runtime's or a bundler's and is never reported; a relative import is resolved without its `?query` or `#hash` (`./table.csv?url&no-inline`), against any file on disk, a new one included; one into build output that is absent or git-ignored (`dist`, `build`, `out`, `.svelte-kit`, `.next` and the like) is a note. A named import from a module of the repository (`import { notThere } from './util.js'`, `export { x } from './y'`) must be a name that module exports; only a module whose exports can be listed whole is judged: ES module syntax, `export * from` chains through relative paths, JSDoc `@typedef`/`@callback` types of a JavaScript file and a `.d.ts` beside it. A module with CommonJS `exports`, `export =`, `declare module` or a star export of a package is not judged. In Python, a relative import must resolve to a file of the repository, and a top-level module that is not the standard library or a module or package of the repository (anywhere in it: scripts put their own folder on the path) must be declared in a manifest or lockfile (`requirements*.txt` and the files it includes with `-r`, `pyproject.toml`, `setup.cfg`, `setup.py`, `Pipfile`, `Pipfile.lock`, `poetry.lock`, `uv.lock`, `pdm.lock`, conda's `environment.yml`, `tox.ini`) or installed in a virtualenv inside the repository (`.venv`, `venv`, `env`). A distribution counts under the names it is imported by (`PyYAML` as `yaml`, `beautifulsoup4` as `bs4`, `google-cloud-storage` as `google`). An import inside `try:` (an optional dependency), a private module (`_x`), `pip`, `setuptools`/`pkg_resources` and, in a test file, `pytest` are not judged; a Python file with no manifest in its folder or above gets a note. Nothing is fetched. Each finding is one import, and names it, its file and its line. | JS/TS, Python, Go, Ruby, C#, Rust, Java, Kotlin | `hallucinated-imports` | On | Yes |
| Phantom API | A call to a method that does not exist on a known standard-library module (`fs.readFileAsync`, `path.combine`). In JS/TS, a call inside a scope that declares the module's name again (a parameter `path: string`, a local, a catch binding) is on that local, and is not checked. | JS/TS, Python, Go, C#, Java, Kotlin | `phantom-apis` | On | Note |
| Deprecated API | A removed or superseded API (not the security ones above). | JS/TS, Python, Go, C#, Java | `deprecated-apis` | On | Note |
| Context window artifacts | A long file whose quality falls from top to bottom: fewer comments, shorter names, sparser error handling. | Languages with an adapter | `context-window-artifacts` | On | Note |
| Context drift | A new variation of an existing environment-variable name, or naming and import styles that differ from the project's dominant style. | Most code files | `context-drift` | On | Note |
| Retry loop | The same operation has failed `max_retries` times in a row; tells the agent to stop and read the documentation. | Any | `retry_loop_breaker` | On | Counted in a review (no file); fails `rigour check` whatever its severity |
| Protected file changed | A modified file under `safety.protected_paths` (default `.github/**`, `docs/**`, `rigour.yml`). | Any | `file-guard` | On | Note |
| Dependency issues | A forbidden package, an unused dependency, a heavy package with a lighter alternative, two packages for one purpose. | package.json; forbidden packages also requirements.txt | `dependency-guardian` | On | Note |
| Deprecated dependency | A dependency whose installed version npm marks deprecated. Asks the registry; cached for a day; an unreachable registry means no findings. | package.json | `deprecated-dependencies` | Off | Note |
| Agent team, checkpoints | Multi-agent scope conflicts and quality decline over a long session. | Any | `agent-team`, `checkpoint` | Off | Note |

### Tests

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Verification integrity | Compares statically named Jest, Vitest and Node test runner (`node:test`) declarations in changed JS/TS test files, `it.each` / `test.each` / `describe.each` included. Reports new skips, focus and removed tests with base or candidate locations. Also reads vitest's `test.for`, `it.skipIf(…)` and `it.runIf(…)` (as skipped where their condition holds), a test made with `test.extend` fixtures, a title held in a `const` or written as a template (`` `reads ${format}` ``), a skip, todo or only option (`test(name, { skip: true }, fn)`), and a skip the test makes through its context (`t.skip()`, `ctx.skip()`; under an `if`, where that condition holds). A new test is reported only when it is skipped or focused for good (`.skip`, `.only`, `skipIf(true)`): one that runs only where its condition holds (`runIf(isBuild)`) took nothing away. A test retitled in place is the same test when its new body keeps most of the old one; when it is the only definition left in its place and its body changed too much to say, it is a note (possibly moved or renamed), never removed. Also reports skips a change adds to Python tests (`@pytest.mark.skip`/`skipif`/`xfail`, `pytestmark = …`, `pytest.skip(`, `pytest.importorskip(`, `@mark.skip` after `from pytest import mark`, `self.skipTest(`, `@unittest.skip…`, `collect_ignore`) and test runs it narrows or lets pass on failure: in CI workflows, composite actions and pytest or tox config (`--deselect`, `--testPathIgnorePatterns`; on a command that runs tests, `--ignore`, `--exclude` and a `-k` containing `not`; on a step, job or tox environment that runs tests, `continue-on-error: true`, `allow_failure: true`, `if: false`, `ignore_outcome`; a test command followed by `\|\| true`, `\|\| exit 0` or `\|\| :`), and in JS runner config and package.json (Jest's `testPathIgnorePatterns` and `modulePathIgnorePatterns`, vitest's `test.exclude`, beyond the runner's defaults). Not read: `if: false` on a job that calls a shared workflow, `continue-on-error` on a step that calls a composite action, and, with `--diff`, a line the checkout does not hold as the diff leaves it (only the added line itself is read). A removed or turned-off test or test setting is a point to fix, shown after the verdict and never blocking; a skip only on some platforms, versions or installs (in JS/TS, a `skipIf`/`runIf` on `process.platform`, `os.platform()`, `process.versions` or a flag such as `isWindows`; one on an environment variable such as `process.env.CI` is still one to fix), or one the change moved, is a note. Dynamic declarations (a title held in a variable that is not a `const` string) can make the comparison incomplete; a base test missing from such a file is reported as possibly moved or renamed rather than removed, a note. Checks definitions without executing tests. | JS/TS, Python skips, CI config | `verification-integrity` | On | Note |
| Test quality | Empty tests, tautological assertions, tests that mock everything, async tests that never await or assert. A call to an assertion helper counts as an assertion: one the test imports named `expect…`, `assert…` or `should…`, or one defined in the test file or an in-repo module it imports whose body asserts (in JS/TS and Python, including a base-class method called on `self`). | JS/TS, Python, Go, Java, Kotlin | `test-quality` | On | Note |
| Coverage | A file below 50% line coverage (80% for complex files), read from an existing `lcov.info` or `coverage-final.json`. Silent when there is no report. | Any with a coverage report | `coverage-guard` (`DYNAMIC_COVERAGE_LOW`) | On | Note |

At push, the tests that import changed files also run; see the toolchain below.

### Structure and style

| Check | What it finds | Languages | Gate id | Default | Blocks |
|:---|:---|:---|:---|:---|:---|
| Complexity, size of classes and signatures | A function over `ast.complexity` (10): one, plus one per branch (`if`, a loop, `case`, `?:`; in Python also `try`, `except` and `with`) and per chain of the same `&&`/`||` or `and`/`or` (`a && b && c` is one; each change of operator is another), not counting nested functions, a class over `ast.max_methods` (10), a function over `ast.max_params` (5). Python needs a `python3` or `python` on the path. | JS/TS, Python; cognitive load for Go, Java, Rust, C#, C++ | `ast-analysis` (`AST_COMPLEXITY`, `AST_MAX_METHODS`, `AST_MAX_PARAMS`, `SME_COGNITIVE_LOAD`) | On | Note |
| Architecture boundary | An import that a `gates.architecture.boundaries` rule denies. | JS/TS | `ast-analysis` (`ARCH_BOUNDARY`) | On when rules exist | Note |
| Outdated syntax | `var`, `require()`, `arguments` and similar, per `staleness.rules`. | JS/TS | `ast-analysis` (`STALENESS_*`) | Off | Note |
| Style drift | A changed or new file whose naming or error-handling style deviates by more than 25% from its language's code committed on the main branch (outside Git, a baseline file built on the first full scan). A one-word lowercase name (`run`, `data`) or a dunder (`__init__`) counts as neither camelCase nor snake_case; a private name is read without its leading underscores (`_load_rows` is snake_case). | Languages with an adapter | `style-drift` | On | Note |
| File size | Files over `max_file_lines` (500). In a review, the edit hook, the stop hook and the push gate, only a file the change took over the limit (or a new long file) is the change's. | Any | `file-size` | On | Note; a change that crosses the limit blocks with `gates.file_size.block: true` |
| Forbidden markers | `TODO` and `FIXME` comments (`forbid_todos`, `forbid_fixme`). | Code, shell, YAML, JSON | `content-check` | On | Note |
| Required files | Files in `required_files` that do not exist. Nothing is required unless the repository's rigour.yml lists files. | Any | `structure-check` | Off (empty list) | Note |
| Environment | A required tool missing or at the wrong version, a required environment variable missing. | Any | `environment-alignment` | On | Note |
| Merge conflict | The branch no longer merges cleanly into main. Stop and push only. | Any | `merge-conflict` | On | Yes (branch check) |

## Semantic rules

The `semantic-bugs` gate builds a TypeScript program and runs rules that name both ends of a defect: where a value enters and where it does harm. Anything the engine cannot resolve produces no finding. It uses no model and no network. Test files and `.d.ts` files are skipped.

Rules that run by default:

| Rule | Catches |
|:---|:---|
| `credential-redirect` | A custom credential header sent by a `fetch` that may follow redirects. `fetch` drops `Authorization` on a cross-origin redirect but keeps custom headers. |
| `in-memory-aggregation` | Every page of a paged read collected into an array that is then only counted or capped. |
| `degraded-response-cached` | A response cached with a positive `max-age` while its body can carry a failure fallback. |
| `vue/static-computed` | `computed(() => x)` where `x` was built once in setup, so it never updates. |
| `react/inline-html-object` | `dangerouslySetInnerHTML={{ __html }}` built inline in a React 19 component, which rewrites the element on every render. |
| `ts/internal-in-public-signature` | An exported function destructures an `@internal` property while `stripInternal` is set, so the published types do not check. |
| `deps/internal-symbol` | Reading a library's internal `Symbol.for(...)` with the type error silenced. |
| `deps/codegen-undeclared-import` | Generated code imports a package the generating package does not declare. |
| `vite/rollup-only-hook-field` | A plugin hook returns `syntheticNamedExports` in a package built for Rolldown-based Vite. |
| `dom/self-query-in-component` | A component scans the whole document to find its own element. |
| `exports/condition-parity` | A conditional entry (`index.browser.ts`, `index.react-server.ts`) exports fewer names than the default entry. |

Candidate rules run only when named in `gates.semantic_bugs.rules` or with `rigour scan-rules --rules <ids>`: `solid/jsx-and-conditional`, `paths/unnormalized-module-key`, `env/bare-browser-global`, `exports/forgotten-type`, `imports/barrel-cycle`.

```yaml
gates:
  semantic_bugs:
    enabled: true
    rules: [credential-redirect]   # optional; the default set when omitted
```

**Rules learned from your fixes.** `rigour learn <commit>` (or `--before <file> --after <file>`) turns a fix into a rule for the same bug. A candidate rule is kept only if it fires on the code before the fix, is silent after it, and fires on at most `--max-hits` (default 3) other places in the repository as it was at the fix, so code written since never narrows or rejects it. Where a kept rule fires in the code as it is now is listed apart, as places to review now (`openNow` in `--json`). Kept rules are saved in `.rigour/rules/` and run by this gate as `learned/<id>`. In a team setup they are reviewed and committed like code; a personal setup keeps `.rigour/` out of git, so there they run on this machine only until you `git add -f .rigour/rules` (`rigour learn` says which applies). Learning the same fix again (with another `--within` or `--block`) replaces the rule with the same pattern rather than adding a second one. Use `--dry-run` to see what would be learned.

- **What a fix can teach.** Four kinds of change become rules: a call gains an option (`{ windowsHide: true }`), an option's value gains a condition, a call keeps its arguments under another callee (`path.join(a, b)` becomes `path.posix.join(a, b)`: other `path.join` calls are pointed out), and an argument gets wrapped (`readFile(file)` becomes `readFile(normalizePath(file))`: other bare arguments to that call are pointed out, never a literal). A switch to a helper the fix itself wrote is a restructure, not a rule. Any other change to a function is reported as unsupported.
- **They advise by default.** A learned rule proved itself on one fix, so its findings are `likely`: `rigour review` lists them by default under "From a past fix here, never blocks", apart from the folded notes, and they never block a review, the stop hook or a push. `rigour learn --block` saves rules that block (their findings are `proven`), and so does setting `"blocking": true` in a rule's file.
- **How far they reach.** A rule that matches a call by the declaration it resolves to (a function of this repository, or a library member such as `RolldownBuild.write`) or by the import it comes from covers the whole repository when it passes there at the fix: the same API, wherever it is called. Otherwise, and for a rule that matches by name or text, it covers the package of the fixed file: the nearest folder above it with a `package.json` (short of the repository root), else the file's top-level folder (`src`), else the whole repository for a file at the root. The folder is saved in the rule as `within` (absent for the whole repository). `--within <dir>` picks another folder, which must exist, and `--within .` the whole repository. Rules saved before `within` existed apply to the whole repository.
- **A call is matched by what it calls.** When the callee resolves to a declaration, the rule keys on that declaration, so a different function with the same name never matches; when it resolves to nothing (plain JavaScript, missing types, and a call into an installed package: packages are not loaded, only the repository's own code and the language's built-in types), the rule keys on the import the callee comes from (`child_process#exec` for `import { exec } from 'node:child_process'`, a relative import as the repository file without its extension), which also covers the whole repository; the bare name is used only when neither resolves. A rule keyed on a declaration stays silent wherever the call no longer resolves to it. A library's declaration is named by its package and its path in the package (`lib:undici-types/fetch.d.ts#fetch`, with `@types/` left off; TypeScript's own `lib:lib.dom.d.ts`), so two packages that both declare `request` in an `index.d.ts` are two APIs. A rule saved by an earlier version with a key such as `lib:index.d.ts#request` keeps matching what it matched then. An option rule covers a function and its `Sync` twin (`readFile`, `readFileSync`), and every process spawner in `child_process` (`exec`, `execFile`, `spawn`, `fork` and their `Sync` forms): one fix that adds `windowsHide` to `exec` points at an `execSync` without it, whichever argument holds its options.
- **They are checked against today's code at every run.** A rule that requires an option says nothing where the callee's parameter type no longer has that option (it was renamed or removed since the fix). It reports only an option it can see is missing: no options argument, or an object literal without it (directly or through a variable it can follow). Options passed through a variable it cannot follow, a parameter, a call result or a spread it cannot resolve are not reported (a rule narrowed to the one fixed call, a regression guard, still reports them there).
- **A dismissal survives edits.** A learned finding's key is the rule, the enclosing function and the call's text, never its line, so `rigour dismiss` keeps working when code above it moves.

**Rules learned from agent fixes.** When a review reports a finding and a later review of the same file no longer does, the file before and after is kept on this machine in `.git/rigour/agent-fixes/`. `rigour learn --agent-fixes` turns those into rules with the same validation.

## Typed checks

The checks with gate ids `duplicate-null-filter`, `nullable-filtered-column`, `nullable-not-null-column`, `optional-always-supplied`, `write-only-property`, `dead-null-guard`, `constant-member` and `constant-argument` use the project's own TypeScript program (its `tsconfig.json` and installed `typescript`). Building it takes seconds, so they run at push and in `rigour review`, not at every stop. They only look at lines the change touched or members it declared.

- The typed checks run in a process of their own, with only the environment node needs, as much memory as a review in one process had (Node's own heap limit, or the larger `--max-old-space-size` in your `NODE_OPTIONS`, never more than the machine or its container has) and three minutes (one minute at push). Past either limit, or killed by the system for memory, the review goes on, never a crash and never a pass: on your own machine the typed checks are not judged (`redundancy` reads SKIP with the reason, `typed_not_judged` in `--json`); in an enforcing review (CI, or `--independent --base`) they could not run, and the review reports `typed-checks-unavailable` and blocks. A very large repository can reach the limit on every review: a team that would rather go without these checks than have such reviews blocked sets `gates.redundancy.enabled: false` in its `rigour.yml`.
- If the project is TypeScript and the program cannot be built (dependencies not installed, generated config missing), the review reports `typed-checks-unavailable` and blocks. A checkout that cannot prove the change is never a pass. In CI, with `--independent --base`, in a backtest and in the background review (which check out a commit rather than your working copy), the program is built with Rigour's bundled TypeScript and the checkout's code (its `typescript`, `svelte-kit sync`) never runs; a tsconfig that needs a framework sync then reports `typed-checks-unavailable` with the reason, and blocks. An enforcing review must not run the pull request's code (a sync, a build, install scripts) in an earlier step; for a SvelteKit project, set `gates.redundancy.enabled: false` in the base branch's rigour.yml, or run `svelte-kit sync` in a separate job with no secrets and pass `.svelte-kit/` to the enforcing job as an artifact. A compiler option the bundled TypeScript does not know (one a newer TypeScript added) is left out of the program and named in a hint; any other tsconfig error still blocks. In CI or with `--independent --base`, a project that declares dependencies but has no `node_modules` (an enforcing review installs nothing from the pull request) gets the typed checks not judged: `redundancy` reads SKIP with the reason (`typed_not_judged` in `--json`), shown as not verified in readiness, never as a pass. `hallucinated-imports` then reads a lockfile (npm, pnpm, yarn) for what is installed. With `--independent` it reads the base branch's lockfile, never the pull request's: a package counts as installed when the base lockfile installs it or the pull request declares it in package.json (a change anyone reviewing it sees); one only the pull request's lockfile names, undeclared, still blocks as not in package.json. In CI without `--independent` there is no base to read, so the working tree's lockfile and tsconfig are read; npm's v1 `dependencies` section counts only in a v1 lockfile (npm ci ignores it in v2 and v3), and a pnpm lockfile with a value that spans lines is not read (nothing counts as installed). A lockfile over 50 MB is not read. A specifier in an alias form (`~/db`, `$lib/x`, `#internal`, `@/x`) is a note, not a block, when the tsconfig extends a package that is not installed and might define it as a path alias; an independent review reads that tsconfig at the base commit, and `@tsconfig/*` bases, which define no paths, leave nothing unread. Anything that could be a package name, in any case, declared, locked and installed nowhere, still blocks. In CI or with `--independent --base`, a `node_modules` that git tracks or that is a link is the pull request's own content and is treated as absent.
- `wire_contracts` lists files whose types another service reads, so their members are never reported as write-only.
- An optional member every host supplies is only a hint when values of the type are also read back from JSON as that type (`JSON.parse`, `readJson`, a response's `.json()`, through an `as`, an annotated variable, a type argument or the declared return type). Data written before the member existed lacks it, so it stays optional until that data is migrated.
- `schema_migrations` lists folders of SQL migrations (default `supabase/migrations`; relative, absolute or `~/`; another repository is fine, read only). Rigour replays them to learn which columns are NOT NULL. Missing folders are skipped.
- A function that scans a collection and is called once per item of another is a hint for the reviewer. Hints are listed with `rigour review --notes`.

```yaml
gates:
  redundancy:
    wire_contracts: ["src/lib/contracts/**"]
    schema_migrations: ["../database/supabase/migrations"]
  unused_exports:
    allow: [register]              # export names a tool loads by name
    block: true                    # this team's reviewers block on dead exports
  orphan_files:
    allow: ["scripts/one-off/**"]  # files a tool loads by path
```

**Dead code is a note unless your team blocks on it.** Across real approved pull requests from many
teams, the exports reviewers let through were mostly test seams and types another export's signature
needs. Blocking on them by default stopped approved code. A team whose reviewers do block on dead exports
or files sets `block: true`, and from then on the review, the stop hook and the push gate refuse them.

Turn any review-only check off with `enabled: false` under its setting: `unused_exports`, `orphan_files`, `query_patterns`, `duplicate_functions`, `optional_params`, `change_sweep`, `redundancy`. `migration_order` and `unindexed_reads` are off until you set `enabled: true`.

## The write contract

A deterministic check, with no model cost, for inserts and upserts the database will reject. It reads the repository's
own SQL migrations (every `.sql` file under a `migrations` folder, or the globs in `gates.write_contract.migrations`;
each folder is its own database, replayed in file-name order) and learns each table's columns: NOT NULL, DEFAULT,
generated and identity columns, CHECK constraints that limit a column to a list of literals, enum types, and the unique
constraints and indexes an ON CONFLICT target can use. ALTER TABLE and ALTER TYPE are applied in order.

It then reads the writes in the files a change touches: supabase-js `.from('t').insert(rows)` and
`.upsert(rows, { onConflict, defaultToNull })`, and raw SQL `INSERT INTO t (cols) VALUES …` / `ON CONFLICT (cols)` in a
string. It reports, with the file, line, table and column:

- **A required column no row sets**: NOT NULL, no default, not generated or identity. The database rejects the insert.
- **Uneven keys in a bulk write**: an array whose rows set different keys, where a key some rows leave out is a NOT NULL
  column. supabase-js names every key of every row as a column and sends a row's missing ones as NULL, so the whole batch
  is rejected, even when the column has a default. With `defaultToNull: false` a missing key takes the column's default,
  so only a NOT NULL column with no default is reported.
- **A literal outside a CHECK list or enum** (`status: 'archived'` where the CHECK allows `'active', 'paused'`).
- **An ON CONFLICT target no unique constraint or unique index covers**, which Postgres rejects. A partial unique index
  (one with a WHERE) or a DEFERRABLE unique constraint does not count: Postgres can use neither as the arbiter for a
  target without the index's predicate (supabase-js cannot write one), and the finding says which it was. A nullable
  conflict column filled with NULL is silent by design: Postgres inserts duplicate rows rather than rejecting them.

**What it follows.** Rows are read through the code that builds them, in the same file, a relative import or a
tsconfig `paths` alias: object literals, where a key added only sometimes (`...(cond ? { k } : {})`, `...(cond && { k })`,
`if (cond) row.k = …` with no `else` that sets it too) makes bulk keys uneven and a single row's required column
possibly missing; builders, as every object they return; `.map`, `.flatMap`, `.slice`, `.concat`, `.flat()`, array
spreads, `Array.from(…, fn)`, loops that push, and `.filter` (one that tests a key only some rows set is not followed);
lodash `chunk`/`groupBy` with `Object.values` and local helpers that slice; and a parameter, back to every call in the
files (not tests) that import its module (two calls deep, four in `rigour check`; each judged on its own; a guard like `if (!x.a) throw` settles
`x.a ?`). A change to what can carry rows (an export the writes' files name, with the helpers it uses, or a call into an
import; not a type; a default export by any name) is followed to the writes it feeds (importers and what each calls
into, through helpers and barrels: two imports deep and 20 files in the edit hook, six and 200 in `rigour check` and a
review), reported on the changed line naming every write; what lies past a bound (unless nothing it reaches can write), or a write reached but not judged, is a write not
judged on the change. `.vue`, `.svelte` and `.astro` files are not read. The edit hook also has 300 ms, reads importers from git and keeps them in `.git/rigour/import-graph.json` for
the commit (files changed since are read again; not files marked assume-unchanged or skip-worktree, nor submodules). A
read that fails is retried after a minute (doubling on repeats, to ten; ten when git fails), and the line says how to
judge now; with nothing reached, it only says importers were not searched. The client is traced to `createClient(url,
key, { db: { schema } })` or `.schema('s')`; untraced, a name in one schema only is that table.

It does not judge a write when:

- the rows' shape is unknown (something it does not follow, a computed key, a value changed later), or a bound was hit:
  past the reach above, callers through a re-export (an import exported again), `require()`, `import()` or
  `import x = require()`, or importers not searched (no git, or git failing or out of time). The reason names the
  bound reached: per write, `too far to follow: more than 2 calls deep`, `… more than 12 files` (40 in `rigour check`)
  or `… more than 400 steps`; from a change, `… beyond 2 imports` or `… beyond 20 files`; in any run, `… past the 300 ms
  allowed` (the hook's time; `rigour check` has no such limit) or `… more than 1000 files parsed in one run`. In the
  hook it adds `run \`rigour check\``, which follows further (not past the steps or the files parsed, the same in both);
- the table is not in one migrations folder or the client's schema; a name several schemas create with an untraced
  client; a schema set at runtime; or an untraced client in a file that never names supabase;
- the replay does not model what touches the table (an unparsed statement, unknown ALTER, rename, inheritance,
  partitioning, BEFORE/INSTEAD OF INSERT trigger or rule, DDL in a function), a column is of a domain type, or a key
  the write sets is not a column (the migrations are not the code's schema).

Each is reported with its reason, never as a finding or a change to PASS, FAIL or NOTE: `rigour check` prints `write
contract: 1 write not judged: rows built elsewhere` (`--json`: `unjudged`); the hook and readiness (not verified) do so
for changed lines. With no migrations it does not apply (`no migrations found`, or `migrations could not be read`), said
by a review or the hook only when the change touched a write. In the hook an error in the check is one line. A
migration or source over 20 MB is not read whole. One the change did not touch (a seed the base already had) is left
out and the rest read (`migration not read: … is over 20 MB (the others were)`); one the change touched leaves the
check inapplicable (`migrations could not be read: …`), and a source is a write not judged. With `rigour review
--independent` or in CI, the checkout is the change's: a migration or changed source that leads outside the repository
(a link; one within the repository, as from a package to a shared folder, is read), is not a regular file or cannot be
read, or one the change touched over 20 MB, is refused, and the check errors (`not read in an independent or CI review:
…`) instead. Any check the team set to `block: true` that errors there makes the review ERROR, so a change cannot turn
a block into a pass.

A write the check abstains on (out of its reach, or a migration statement it does not model) never blocks, even with
`block: true`, so a pull request can sometimes cause an abstain instead of a finding; the not-judged note always says
so, with its reason. The same holds for deleting a migration, or breaking its link (a link to nothing is not listed):
the writes it defined are then not judged, or the check does not apply, never a block, even with `block: true` in an
independent review; the deletion is in the diff, and the note always says so.

Its findings are `likely`: a note in review, never deciding the verdict, and a warning the agent sees after the edit.
They block only when the team opts in:

```yaml
gates:
  write_contract:
    block: true   # the edit, the stop and the push refuse a write the migrations say will be rejected
```

`enabled: false` turns it off. `rigour check`, the whole-repository audit, lists its findings as notes and passes
(exit code 0) when they are the only ones; with `block: true` they fail it like any other blocking finding. While they are
notes, the check's status in the run's summary is `NOTE`, not `FAIL` (as for any check whose findings are all
advice): `rigour check` shows it with its own symbol,
`--json` and `--ci` say `NOTE`, `rigour explain` lists them as notes, not blocking, and the MCP `rigour_check` and
`rigour_explain` tools give the agent each note with its file and line.

The parsed migrations are kept for the life of the process, keyed by each file's path, size and modification time, so
an edit hook or a long-running server replays them only when a migration changes.

## The push-time toolchain

Before a push, Rigour runs the repository's own tools on what the branch changed. Their failures block the push.
A tool that could not run blocks nothing: the push gate says which and why, and lets the push through.

| Tool | What runs | When it is skipped |
|:---|:---|:---|
| `format` | `prettier --check` on changed files | prettier not installed |
| `lint` | `eslint --max-warnings=0` on changed code files | eslint not installed |
| `overlay` | eslint with type-checked `typescript-eslint` rules the repository does not enable (`no-unnecessary-condition`, `no-floating-promises`, `no-misused-promises` and others), layered on the repository's own `eslint.config.*`. Blocks on changed lines only; the rest is counted. | eslint or `typescript-eslint` not available |
| `typecheck` | The root `typecheck` or `check` script, affected workspace checks for a monorepo without a root tsconfig, or the root Svelte or TypeScript check | no applicable script or TypeScript project |
| `test` | `vitest related --run` on changed code files; a test file that fails in the parallel run is run again alone | vitest not installed |
| `knip` | `knip --production`, reporting only the changed files | knip not installed |

Rigour uses the project's installed tools and runs package scripts with the project's own package manager, read from
its lockfile (`pnpm-lock.yaml`, `yarn.lock`, `bun.lockb` or `bun.lock`, `package-lock.json`; else package.json's
`packageManager`; else npm): `pnpm run --silent typecheck` in a pnpm repository. It skips a tool the project does
not declare. When the project declares dependencies and has no `node_modules`, none of the detected tools runs, and
the push gate says so once, with the install command to run (`pnpm install`); a tool declared in package.json but
not installed, a program that is not there, and a tool that crashed are said the same way. None of these blocks the
push, since none says anything about the change. A command under `commands:` still runs.

In a monorepo with no root typecheck script or `tsconfig.json`, Rigour checks the changed workspaces and their transitive dependents declared in package manifests. It uses each
package's `typecheck` or `check` script when present, or its own `tsconfig.json` with the installed compiler.
A change to a `tsconfig*.json` file anywhere in the repository checks every workspace, since other packages can extend it.
For failed workspace checks, Rigour can compare TypeScript diagnostics against the merge base in a temporary
checkout using the installed dependencies. Identical diagnostics there are counted as pre-existing. New errors
and failures Rigour cannot compare still block the push. A dependency input change prevents comparison.

To run your own command instead of the detected one, set it under `commands:` in rigour.yml. Rigour runs it as written, on the whole project, and its failure blocks the push (a program that is not there is said, not a failure). The keys are `format`, `lint`, `typecheck` and `test`.

```yaml
commands:
  typecheck: "npm run typecheck"
  test: "npm test"
```

`rigour check` also runs these commands, and a command that exits non-zero is a finding there. `rigour review` does not run them.

## After-edit checks

The edit hook runs a fast subset on each file an agent writes, with a default time limit of 5 seconds:

- protected paths (`safety.protected_paths`) and agent memory and skill paths (`governance`);
- file size (`max_file_lines`);
- hallucinated imports, for JS/TS files: the review's resolver on the one file, so a made-up package (declared in no package.json, in no workspace, installed nowhere) blocks at the edit; an import it cannot judge, into build output not built here, is a note. Off when `gates.hallucinated_imports.enabled` is false;
- promise safety, for JS/TS files;
- security patterns, for every language;
- the write contract, for JS/TS files: a note unless `gates.write_contract.block` is on, which Claude Code is given as context beside the edit.

Only what the edit did blocks. Each file is compared with its last commit (HEAD): a finding the file already had there,
the same check with the same message, is a note the hook prints and never blocks. File size is a note: a file's length
is a team's preference. With `gates.file_size.block: true`, an edit that takes a file over `max_file_lines` (a new long
file included) blocks; growing a file that was already over is a note either way, and shrinking one is no finding.
A file git does not know yet is all the change's. Protected and governed paths always block.

Files matching `ignore` in rigour.yml are skipped. If the time limit runs out before every file is checked, that is reported as a failure. Setting the hooks up is covered in [DEVELOPMENT.md](DEVELOPMENT.md).

## How Rigour decides what to show

A review reports what the change introduced, not what the code already had.

1. **Changed files only.** The gates run on the files the diff touches. Generated files (names such as `*.gen.ts`, `generated/`, lockfiles, or a `@generated` / `DO NOT EDIT` marker in the first kilobyte) are left out.
2. **Changed lines only.** A finding is listed when its line is one the change added or modified, or when the change deleted lines inside it. A model finding on an unchanged line inside a changed function is placed on the nearest changed line. A check that lists a file's violations as one finding (deprecated APIs, phantom APIs, async safety, test quality) is listed when any of them is on a changed line, placed on the first such line. Other findings in a changed file are counted.
3. **Pre-existing findings are counted, not listed.** Rigour runs the same gates on the repository as it was at the base commit (a read-only copy made with `git archive`). A finding the base already had is not reported, even if its numbers moved (a function at complexity 105 that reaches 109 is the same problem). Findings in files the change adds always count as new. Model findings are never compared this way; the model only reviews the change. The output says how many were left out.
4. **Proven or note.** The rule in [What blocks](#what-blocks) splits what is left into blocking findings and notes.

Two settings change this:

| Setting | Default | Effect |
|:---|:---|:---|
| `review.show_preexisting` | `false` | `true` skips step 3 and reports findings the base already had. |
| `review.include_heuristics` | `false` | `true` makes every finding on a changed line block, notes included. |

`rigour review` lists the first five blocking findings; `--all` lists every one, and `--notes` lists the notes and hints, each under its own count line. The "Not shown" lines (issues the code already had, issues on lines the change did not touch) list nothing beneath them; `review.show_preexisting: true` reports the first kind as findings.

**The score** (`rigour check`, `rigour review --ci` and `--json`) counts every finding in the files checked, notes included: critical 20, high 10, medium 5 and low 2 points each, capped per check, from 100. It measures the code, not the verdict: a review can pass at 62/100 when every finding is a note or older than the change. Below 100, the output says so in one line.

## How precision is kept honest

Rigour does not publish an accuracy number for your code. It gives you the tools to measure it, and it quiets checks your team keeps rejecting.

### Dismiss what is wrong

When a finding is not a bug, dismiss it by the key printed with it:

```bash
rigour dismiss 3f9a1c0b7d2e4a61 --reason "small lookup table, no index needed"
```

The key is built from the gate, the file and what the finding is about, never where it is, so the dismissal survives edits elsewhere in the file:

- Line references (`L12:`, `src/a.ts:12`, `at line 12`) are left out of the key, and so are counts, percentages and sizes (`went from 500 to 502 lines`, `deviates 73%`, `4 copies`). Numbers that name something, such as a version or a port, stay.
- A check that knows its subject keys on it: the import specifier for hallucinated imports, the function for complexity and logic drift, the file for file size, the dimension for style drift, and the rule, the enclosing function, the message and the code for a semantic bug.
- Any other finding whose message names a line is keyed on its message and the code on that line, so lines added above it keep the key, two `var`s in one file stay two findings, and editing the flagged line itself makes it a new finding.
- A check that lists a file's violations in one finding (promise safety, phantom APIs, deprecated APIs, test quality) reports each violation on a changed line as its own finding with its own key, so another violation coming or going in the file does not bring a dismissed one back.

Dismissals recorded by earlier versions, whose keys held the line and the counts, keep working: Rigour matches a finding on its old key too. The first time a review matches one that way, it adds the finding's new key to `.rigour/dismissed.json`, with the same reason and date, so the dismissal still holds once the code moves; in a team setup, commit that change. `rigour review --json` gives a finding's old key as `legacy_key` when it differs, and the pull request bot does not comment twice on a finding it commented on under that key.

`rigour dismiss` takes only a key Rigour has reported in this checkout (it remembers the last 2,000 in `.git/rigour/reported-findings.json`) and a reason of at least five characters; for a key from a pull request comment, run `rigour review --base <branch>` here first. Dismissals are stored in `.rigour/dismissed.json`; in a team setup, commit it so the finding stays quiet for everyone (a personal setup keeps `.rigour/` out of git, so there it stays on your machine). Only people dismiss: the command asks at your terminal and refuses an agent's shell, and an entry nobody is on record for does not count ([What only a person decides](./PERSON_DECISIONS.md)). With `rigour review --independent --base <ref>`, dismissals are read from the base, so a change cannot dismiss its own findings.

### Quiet the checks your team rejects

Rigour counts, per check, the findings that were later fixed and the findings that were dismissed. `rigour precision` shows each check's precision in this repository: (fixed + 1) / (fixed + dismissed + 2).

```bash
rigour precision
```

A check is a gate and a finding title with its numbers read as `N` (`file-size: File has N lines (max: N)`), so findings that differ only in a count are counted together. A note-level check with at least 5 outcomes and a precision below 0.25 is muted: its findings are counted, not listed. Proven checks are never muted. The counts live in `.rigour/check-outcomes.json`.

### Score the review against your own pull requests

`rigour backtest` runs the review on commits people reviewed (listed in `.rigour/backtest.json`), with each human review hidden, and scores Rigour's findings against the points the reviewer made. A point counts as caught only when a blocking finding matches it; a match in a note counts as missed. A blocking finding on code the reviewer called good counts as a false block. Use it before changing a rule or turning on a check. See [BACKTEST.md](BACKTEST.md).

### The accuracy suite

Rigour's own repository has a regression suite for the checks that block. Contributors run it with:

```bash
pnpm accuracy:check
```

It runs the tests for hallucinated imports (including SvelteKit), phantom APIs, security patterns (including the OWASP set), test quality, deprecated APIs, side-effect analysis, frontend secret exposure, the semantic gate, rule learning and the semantic benchmark. The semantic benchmark requires a case for every semantic rule plus negative cases, and fails if any case is missed or any false positive appears. See [../CONTRIBUTING.md](../CONTRIBUTING.md).

### Narrow before you disable

When a check is noisy on part of your code, exclude that part rather than the check:

```yaml
ignore:
  - "legacy/**"
gates:
  hallucinated_imports:
    ignore_patterns: ["^@generated/"]
  duplication_drift:
    similarity_threshold: 0.85
```
