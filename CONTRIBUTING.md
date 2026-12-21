# Contributing to Rigour

Thank you for helping. This page covers how to build and test Rigour, the rules every change follows, and
how releases work.

## Set up

You need Node 22.13 or later, pnpm 10 (the version CI uses) and git.

```bash
pnpm install
pnpm build      # every package
pnpm test       # every package's tests, the release checks and the docs check
```

The repository is a pnpm monorepo:

| Package | What it is |
| --- | --- |
| `packages/rigour-core` | The checks, the review, the reviewer, storage and the team database |
| `packages/rigour-cli` | The `rigour` command, the agent hooks and Studio's server |
| `packages/rigour-mcp` | The MCP server agents call |
| `packages/rigour-studio` | Studio's web page, built into `packages/rigour-cli/studio-dist` |
| `packages/brain-*` | The local model runtime for each platform |

A change to core is seen by the CLI and the MCP server only after core is rebuilt
(`pnpm --filter @rigour-labs/core build`). A change to Studio ships only after the CLI is rebuilt, which
copies it into `studio-dist`; commit that output with the change.

To try your build on another repository, run it there against that repository's default branch:
`node /path/to/rigour/packages/rigour-cli/dist/bin.js review --base origin/main`.

## Rules for every change

- **Tests next to the code.** Every change comes with a `*.test.ts` beside what it changes, testing the
  behaviour a user would notice. Tests never touch a real home directory: each package's `vitest.setup.ts`
  points `RIGOUR_HOME` and `RIGOUR_AGENT_HOME` at throwaway folders, and no test runs a real agent CLI.
- **A test that makes a git repository removes it** with `fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })`.
  Each package's `vitest.setup.ts` turns off git's automatic garbage collection and maintenance (`gc.auto=0`,
  `maintenance.auto=false`) for every git a test runs, so no git is still writing when the test cleans up.
- **A setting exists only if code reads it.** Adding a `rigour.yml` setting means describing it in
  `scripts/docs/config-descriptions.json` and running `pnpm docs:config`; `pnpm test` fails when the
  [configuration reference](docs/CONFIG_REFERENCE.md) is out of date. Removing one means removing its
  description.
- **A check blocks only when it can show the defect.** A new check starts advisory. It joins the blocking set
  (`PROVEN_GATES` in `packages/rigour-core/src/review/quiet.ts`) only after it has been run over real merged
  pull requests and its findings were real defects. See [What Rigour checks](docs/CHECKS.md).
- **Docs describe what the code does today.** A claim the code does not make true is a bug. Update the page
  in `docs/` in the same pull request as the behaviour.
- **Rigour reviews itself.** Before you open a pull request, `rigour review --base origin/next` (the branch it
  merges into) must show nothing to fix.

### Adding a check

1. Write the check in `packages/rigour-core/src/gates/` (a `Gate` the runner runs on files) or
   `packages/rigour-core/src/review/` (a check of what a change added, run by the review).
2. Register it: gates in `packages/rigour-core/src/gates/runner.ts`, review checks in
   `packages/rigour-core/src/review/review.ts`.
3. Add its settings to `ConfigSchema` in `packages/rigour-core/src/types/index.ts`, with an `enabled` switch,
   and describe them for the reference.
4. Test that it finds the defect, stays silent on the fixed code, and stays silent on look-alikes.
5. Add a row for it to [What Rigour checks](docs/CHECKS.md).

### Upgrading the embedding library

`rigour setup` installs one exact version of the embedding library (`TRANSFORMERS_SPEC` in
`packages/rigour-core/src/pattern-index/semantic-runtime.ts`), and indexes on users' machines hold vectors it computed.
A push that changes it runs [Embedding parity](.github/workflows/embedding-parity.yml), which embeds 200 lines of
this repository with the version on `main` and with the new one, on Linux and macOS, and prints each install's size.
When the lowest cosine is at least 0.99, the index version stays. Below that, raise `EMBEDDING_TEXT_VERSION` in
`embeddings.ts` so every index is rebuilt on first use, and say so in the release note.

## Pull requests and releases

Open pull requests against `next`. Their titles follow [conventional commits](https://www.conventionalcommits.org)
and decide the release: merging to `next` publishes a release candidate (`npm install @rigour-labs/cli@next`), and a
maintainer releases it by merging `next` into `main`, which publishes under `pending` and moves `latest` once the release
gates pass. See [the release checklist](RELEASE_CHECKLIST.md#how-a-release-reaches-latest).

| Title | Release |
| --- | --- |
| `fix: …` | Patch. For a fix to something that shipped. |
| `feat: …` | Minor. For something a user could not do before. |
| `docs: …`, `test: …`, `chore: …`, `ci: …` | No release. |

CI runs the build, every package's tests and the accuracy suite on Linux, macOS and Windows. Keep a pull
request to one concern, and say in its description why, what you decided and how you verified it.

The pull request template lists what a reviewer will check.

## Reporting a problem

[Open an issue](https://github.com/rigour-labs/rigour/issues/new/choose) and pick the form that fits: a bug, a false
positive (Rigour flagged something that is not a problem), or a lesson Rigour missed (a review point it should have
learned or briefed). Questions and ideas go to [Discussions](https://github.com/rigour-labs/rigour/discussions). A
security vulnerability: see [Security](docs/SECURITY.md#reporting-a-vulnerability).

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
