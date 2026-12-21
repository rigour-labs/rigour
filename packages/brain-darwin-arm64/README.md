# @rigour-labs/brain-darwin-arm64

Part of [Rigour](https://github.com/rigour-labs/rigour), which briefs your coding agent before it edits, using your
team's own review history. You do not install this package yourself: [@rigour-labs/core](https://www.npmjs.com/package/@rigour-labs/core)
lists it as an optional dependency, and npm installs it only on darwin-arm64.

It holds a small `rigour-brain` launcher for Rigour's optional local model review (`rigour review --deep`). The
launcher runs `llama-cli` when it is on your `PATH`; otherwise it says to run `rigour deep pull`, which installs the
llama.cpp engine Rigour uses. No model or engine ships in this package.

MIT © [Rigour Labs](https://github.com/rigour-labs)
