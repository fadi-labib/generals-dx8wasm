# Contributing

Thanks for looking. Bug reports and pull requests are welcome.

## Before you start

- Read [`AGENTS.md`](AGENTS.md) for the repo layout and conventions, and the build steps in
  [`README.md`](README.md) (Prerequisites, Quick start). The engine is a git submodule
  (`git submodule update --init --recursive`) and the dx8wasm SDK is expected as a sibling checkout.
- **Game data is never committed.** No `.big`, `.bik`, extracted assets, screenshots of
  proprietary art beyond what is needed for a bug, or packed bundles. `build/` and `dist/` are
  ignored; keep it that way.

## Checks

- `bash scripts/ci.sh` is the fast path: guardrails and engine-free tests. It needs no GPU, no
  engine build and no game data, and it is what the GitHub workflow runs. Run it before opening a PR.
- `CI_HEAVY=1 bash scripts/ci.sh` adds the capture and multiplayer gates. It needs a real GPU, a
  Release engine build and a game install, so it is not run on hosted runners. Run it locally if
  your change touches rendering, input, or multiplayer, and say so in the PR.

## Commits and pull requests

- Use conventional prefixes, as in `git log`: `feat:`, `fix:`, `docs:`, `test:`, `build:`, `ci:`,
  `chore:`, and area prefixes such as `engine:`, `web:`, `web-runtime:`. One logical change per
  commit, with a message that says why.
- Engine changes live in the engine fork's `wasm-build` branch; the pointer here is bumped with an
  `engine:` commit. Push the submodule before the parent (see `AGENTS.md`).
- Close or update the matching entry in `docs/OPEN-ITEMS.md` in the same PR.
- Fill in the pull request template.

## Licence

This project is GPL-3.0. By submitting a contribution you agree that it is licensed under the same
terms ([`LICENSE`](LICENSE)). New source files carry `SPDX-License-Identifier: GPL-3.0-or-later` (the
fast checks enforce it). Do not paste in code you do not have the right to relicense under the GPL,
and do not paste in code from the retail game's closed components.

## Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md) (Contributor Covenant 2.1).

## Security

Report vulnerabilities privately, see [`SECURITY.md`](SECURITY.md).
