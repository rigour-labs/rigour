# Rigour Release Checklist

This checklist is release-blocking for end-user readiness.

## How a release reaches `latest`

`next` is the release candidate; `main` is `latest`. Pull requests target `next`.

1. **A merge to `next`** with a `feat:` or `fix:` commit: semantic-release publishes every package as a release
   candidate (`6.9.0-rc.1`, `rc.2`, ...) under the `next` dist-tag. `npm install @rigour-labs/cli` is unaffected;
   `npm install @rigour-labs/cli@next` gets the candidate. A candidate gets a git tag (semantic-release computes the
   next version from the tags) but no GitHub Release: only a stable version from `main` becomes one, so the Releases page
   has one release per version. The configuration is `release.config.mjs`.
2. **Release Gates** run on the published candidate (automatic, `scripts/release-gates.mjs`, in throwaway folders with
   their own HOME and npm cache):
   - a clean install of every package from an empty cache, failing on any deprecation warning;
   - the first commands a user runs: `init`, `check`, `review --base main --json` (it must say what it checked),
     `brief --json`, `thread --json`;
   - an upgrade from the current `latest`: a repository set up with it opens with the new version, nothing it wrote lost;
   - no credential-shaped string in any published tarball.
   **Distribution Smoke** installs the exact version with `npx` and `npm i -g` on Linux, macOS and Windows.
   **Global upgrade (macOS)** upgrades a global install in place from the current `latest` to this version, on Node 24
   and 26, with npm's default prefix and a Homebrew-style one, and checks that `rigour` is still on PATH and runs. It is
   report-only (it never blocks a release) and records the npm and Node versions in its summary: a failure there is
   most likely npm's in-place replace, to reproduce minimally and take to npm.
3. **A pull request from `next` into `main`**, merged by a maintainer once the candidate's gates are green, is the
   decision to release. Before merging it, the maintainer runs their own confidentiality sweep locally on the
   candidate's tarballs (`npm pack @rigour-labs/<package>@next`): a check for anything that must never be published,
   kept out of this repository by design. On main, semantic-release publishes the final version
   under `pending`, the same gates and smoke run on it, and only then does **Promote to latest** move `latest`, publish
   the Homebrew formula and the MCP Registry entry. The stable version's GitHub Release carries the release notes:
   features, then fixes and performance improvements; chore, test, ci and docs commits are left out. **Homebrew Smoke**
   then installs from the tap on macOS.
4. After a release, merge `main` back into `next` so the next candidate starts from it.

A pull request's title is its release intent, and every commit on its branch must release no more than the title
(`feat:` a minor, `fix:` or `perf:` a patch): pull requests merge with a merge commit, which keeps the branch's commits,
and semantic-release reads them all. The **Commit types within the title's release** check fails a pull request where one
does not. Give the commit the title's type, or change the title if the release really is bigger.

Run the gates by hand on any published version: `node scripts/release-gates.mjs <version> [previous]`.

**Rollback:** point `latest` back at the previous version, package by package:
`node scripts/promote-release.mjs <previous> latest`. A version left at `pending` or `next` is never installed by
default; the next release supersedes it.

## Packaging
- [ ] `npm view @rigour-labs/cli version` returns the target release version.
- [ ] `npm view @rigour-labs/core version` matches CLI version.
- [ ] All brain packages are published at the same version:
  - [ ] `@rigour-labs/brain-darwin-arm64`
  - [ ] `@rigour-labs/brain-darwin-x64`
  - [ ] `@rigour-labs/brain-linux-x64`
  - [ ] `@rigour-labs/brain-linux-arm64`
  - [ ] `@rigour-labs/brain-win-x64`
- [ ] `npm run verify:brain-packages` passes (binary executable bits preserved).
- [ ] `npm run verify:release` passes.

## Install Channels
- [ ] `npx @rigour-labs/cli@latest demo` runs to its last step on a clean machine.
- [ ] `npm i -g @rigour-labs/cli@latest` + `rigour --version` works on a clean machine.
- [ ] `brew install rigour-labs/tap/rigour` works on clean macOS, at the release's version.
- [ ] The MCP Registry lists `io.github.rigour-labs/rigour` at the release's version.
- [ ] `rigour doctor` detects and reports PATH/version conflicts correctly.

## First-run path (by hand, on a real repository)
- [ ] `rigour demo` ends with the learned rule flagging the next change ("From a past fix here, never blocks").
- [ ] `rigour brief "<task>" --files <file>` gives cited items on a repository with no Rigour history (build commands,
      past fixes, files that change with it).
- [ ] `rigour review --base <default branch>` on a branch that imports a made-up package reports it; on a repository
      without that base branch it says which branch to use.
- [ ] `rigour setup --report-only`, then a push that adds a test AWS key is refused and every other finding is only
      reported; `rigour setup --block` makes the push gate block again.
- [ ] `rigour doctor` shows no `✘` after setup; `rigour uninstall --dry-run` lists what setup wrote.

## Local and cloud model review
- [ ] `rigour deep pull` downloads and verifies the local engine and model.
- [ ] `rigour review --deep --provider local` (and `--pro`) reviews with the local model.
- [ ] `rigour review --deep -k <KEY> --provider <cloud>` reviews with the cloud provider.
- [ ] If an API key is configured in settings and the user runs `--deep` without a provider, the CLI says which
      provider it uses and how to force local.
- [ ] `EACCES` recovery for the local engine works (auto-repair / managed reinstall fallback).

## Documentation
- [ ] README.md, docs/QUICK_START.md and the cli, core and mcp package READMEs lead with `demo`, `brief` and
      `review --base`, and name this release in one line with a link to its notes.
- [ ] `docs/releases/<version>.md` exists, with upgrade notes for any behaviour change, and docs/README.md lists it.
- [ ] Troubleshooting includes PATH/version shadowing and `EACCES`.
- [ ] Privacy wording is consistent across CLI output, MCP output, and README.

## Before announcing
- [ ] `next` is merged into `main` and `npm view @rigour-labs/cli dist-tags` shows `latest` at this version: GitHub
      visitors see `main`, and `npm install` installs `latest`.
- [ ] The npm page of `@rigour-labs/cli`, opened in a browser, shows the README.
- [ ] Stale dist-tags are cleared (`npm dist-tag rm @rigour-labs/<package> beta`; `pending` after promotion).

## Freeze Rule
- [ ] No feature work after this release candidate except blocker fixes.
- [ ] Any post-release change requires issue link + regression test.
