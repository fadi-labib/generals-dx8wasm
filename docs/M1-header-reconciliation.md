# M1 — D3D8 header reconciliation (decision)

## Findings (from the real tree)

- The engine does `#include <d3d8.h>` (`dx8wrapper.h:49`), resolved from the
  **include path**, not CompatLib. CompatLib ships only `windows.h` (Win32 types),
  **not** `d3d8.h`.
- `cmake/dx8.cmake` points that `<d3d8.h>` at **DXVK's `include/native/directx`**
  (`DXVK_INCLUDE_DIR = .../include/native`). So the engine's D3D8 *declarations*
  come from DXVK's `d3d8.h` (+ `d3d8types.h`, `d3d8caps.h`), built on CompatLib's
  `windows.h`.
- DXVK's `d3d8.h` declares the interfaces with the classic COM macros
  (`STDMETHOD`/`STDMETHOD_`/`THIS_`/`PURE`), which expand to the same pure-virtual
  functions. **Its method order is the canonical D3D8 order** — verified identical
  to dx8wasm's `runtime/d3d8/d3d8.h` (QueryInterface, AddRef, Release,
  RegisterSoftwareDevice, GetAdapterCount, … CreateDevice; device: …Clear,
  SetTransform, …, DrawIndexedPrimitive, DrawPrimitiveUP, …).

## Decision

**The DXVK `native/directx` d3d8.h is the single shared header.** The engine keeps
using it unchanged (zero risk — it already builds against it). **dx8wasm supplies
only the *implementation*** — `Direct3DCreate8` + the COM objects. dx8wasm's own
independently written `d3d8.h` stays for its standalone smokes.

Because both sides then agree on one vtable, a device pointer from dx8wasm's
`Direct3DCreate8` is callable through the engine's `IDirect3DDevice8*` — classic
COM ABI interop. Two mechanisms, settled empirically in M2:

- **(b1) ABI interop** — keep dx8wasm's device compiled against *its own* d3d8.h;
  rely on the identical vtable layout. Cheapest. Try first.
- **(b2) Recompile against DXVK's header** — dx8wasm's `device.cpp` includes
  DXVK's `d3d8.h` so the compiler *guarantees* the signature match. Fallback if
  any ABI mismatch surfaces.

### Why (b1) should hold
Method **order** matches (both canonical). Param types are all pointer/DWORD/enum
= 32-bit on wasm32 → identical slot signatures. **Caveat (benign):** dx8wasm's
interfaces declare a `virtual ~IDirect3DDevice8() = default;` **last**, adding two
Itanium-ABI destructor slots *after* all 94 methods; DXVK's interface has none.
Since they're at the end, method slots 0..N are unshifted, so `Clear`/`Draw`/etc.
still dispatch correctly; the engine never `delete`s a device (it `Release()`s),
so the extra slots are never hit. (Cleanup option: drop the virtual dtors from
dx8wasm's interfaces — COM interfaces shouldn't have them.)

## Next (M2)
Prove it: a minimal harness that includes DXVK's `d3d8.h` (local copy at
`../Generals-Mac-iOS-iPad/references/fadi-labib-dxvk/include/native`) + CompatLib
`windows.h`, takes a DXVK-typed `IDirect3DDevice8*`, and drives a dx8wasm-created
device through it (Clear/Present) — the smallest proof of vtable interop, before
the full `dx8wrapper.cpp`. Then scale to `dx8wrapper.cpp`.
