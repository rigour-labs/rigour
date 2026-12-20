# Benchmarks

Labelled cases that keep Rigour's semantic checks honest. Each case has the code before a fix and after it; a check
must fire on `before/` and stay silent on `after/` and on the negative cases.

| Folder | Read by |
| --- | --- |
| `semantic/` | `packages/rigour-core/src/semantic/benchmark.test.ts` and `pnpm benchmark:semantic` (recall and false positives) |
| `learn/` | `packages/rigour-core/src/semantic/learn/learn.test.ts`: the fixes `rigour learn` must and must not turn into rules |
| `intent/` | `packages/rigour-core/src/semantic/intent/intent.test.ts` and `scripts/measure-intent.mjs` |

The tests run with `pnpm test` and `pnpm accuracy:check`. How accuracy is measured: [What Rigour checks](../docs/CHECKS.md).
