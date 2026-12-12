# Third-party code and licenses

This repository is licensed GPL-3.0-or-later (see `LICENSE`). This file lists the third-party work it
contains, links against, or is built from. It is an inventory of what is actually present, not of
what was planned; update it in the same change that adds or removes a dependency.

## Contained in this repository

### coi-serviceworker — MIT

`web/coi-serviceworker.js` is adapted from <https://github.com/gzuidhof/coi-serviceworker>.

```
MIT License

Copyright (c) 2021 Guido Zuidhof

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Built from (separate repositories, not vendored here)

| Component | Where | License |
|---|---|---|
| Game engine | `engine/GeneralsX` submodule: <https://github.com/fadi-labib/GeneralsX> (`wasm-build`), a fork of <https://github.com/fbraz3/GeneralsX>, derived from Electronic Arts' source release of Command & Conquer Generals Zero Hour via TheSuperHackers | GPL-3.0 with EA's additional terms; see `engine/GeneralsX/LICENSE.md` |
| D3D8 to WebGL2 layer | <https://github.com/fadi-labib/dx8wasm> (sibling checkout) | GPL-3.0-or-later; its own `THIRD_PARTY_LICENSES.md` lists what it links |
| Engine dependencies fetched by the engine build (SDL3, FreeType, zlib, GLM, GameSpy SDK, DXVK headers, FFmpeg, OpenAL via Emscripten) | resolved by `engine/GeneralsX/cmake/` and the Emscripten ports | see the engine repository and each project |

The published site ships the engine as WebAssembly together with this repository's page scripts. It
ships no game data: players import their own copy of Zero Hour.

## Development-only dependencies (not shipped to players)

| Package | Used by | License |
|---|---|---|
| `playwright` | `web-runtime/` test harnesses | Apache-2.0 |
| `@modelcontextprotocol/sdk` | `tools/mcp-general/` | MIT |
| `@anthropic-ai/sdk` | `tools/mcp-general/` | MIT |
| `@opentelemetry/api`, `@opentelemetry/sdk-trace-base` | `tools/mcp-general/` | Apache-2.0 |
