# Examples

## The whole loop, runnable

```bash
npx @rigour-labs/cli demo
```

`rigour demo` is the runnable example. It builds a small billing service with an `AGENTS.md` in a temporary git
repository and runs Rigour's own commands on it: `rigour brief` before an agent writes, `rigour review` of its change
(a made-up package and a signed header a redirect would leak), `rigour learn HEAD` on the fix, and the learned rule
flagging the same bug in a new file. It takes about 15 seconds and changes nothing outside its temporary folder.

## A pull request review in GitHub Actions

[`github/rigour-review.yml`](./github/rigour-review.yml) reviews each pull request with the GitHub Action in this
repository's [`action.yml`](../action.yml). Copy it to `.github/workflows/`, and replace `vX.Y.Z` and `X.Y.Z` with
the release you tested. `rigour setup --github` writes the CLI's own workflows instead: see
[Pull requests and CI](../docs/CI.md).
