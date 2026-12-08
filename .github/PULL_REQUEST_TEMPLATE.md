## Why

<!-- The problem this solves, or the issue it closes (Closes #123). -->

## What changed

<!-- The behaviour a user would notice, and the decisions you made. -->

## How you verified it

<!-- The tests you added (each fails without the change) and the commands you ran. -->

- [ ] The title follows conventional commits (`fix:`, `feat:`, `docs:`, `chore:` …) and the pull request targets `next`
- [ ] Tests sit next to the code they cover (`*.test.ts`)
- [ ] `pnpm build` and `pnpm test` pass
- [ ] `node packages/rigour-cli/dist/bin.js review --base origin/next` shows nothing to fix
- [ ] Docs in `docs/` describe the new behaviour; a new `rigour.yml` setting is described for the configuration reference (`pnpm docs:config`)
- [ ] `rigour.yml` is unchanged
