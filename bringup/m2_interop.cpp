// SPDX-License-Identifier: GPL-3.0-only
// M2 — the ABI-interop proof. This TU is the "engine side": it includes ONLY
// DXVK's <d3d8.h> (the exact header GeneralsX compiles against) and drives a
// device obtained from Direct3DCreate8 through DXVK's IDirect3DDevice8 vtable.
// It links against dx8wasm's backend, which *implements* Direct3DCreate8 against
// dx8wasm's own clean-room d3d8.h. If the read-back pixel is correct, the two
// headers' vtables interop slot-for-slot — i.e. dx8wasm can be Generals' D3D8
// backend with no header sharing beyond the standard COM ABI.
#include <d3d8.h>                 // DXVK native/directx — the engine's header
#include <emscripten.h>
#include <GLES3/gl3.h>
#include <cstring>

EM_JS(void, report_pixel, (int r, int g, int b, int a), { window.__gpu = { pixel: [r, g, b, a] }; });
EM_JS(void, report_error, (const char* m), { window.__gpu = { error: UTF8ToString(m) }; });

// dx8wasm exports this as extern "C"; declare it that way so the symbol matches
// regardless of DXVK's own linkage of the same name.
extern "C" IDirect3D8* Direct3DCreate8(UINT SDKVersion);

int main() {
  IDirect3D8* d3d = Direct3DCreate8(D3D_SDK_VERSION);
  if (!d3d) { report_error("Direct3DCreate8 returned null"); return 1; }

  D3DPRESENT_PARAMETERS pp;
  std::memset(&pp, 0, sizeof pp);
  pp.BackBufferWidth = 4; pp.BackBufferHeight = 4;
  pp.BackBufferFormat = D3DFMT_X8R8G8B8;
  pp.SwapEffect = D3DSWAPEFFECT_DISCARD;
  pp.Windowed = TRUE;

  IDirect3DDevice8* dev = nullptr;
  HRESULT hr = d3d->CreateDevice(0, D3DDEVTYPE_HAL, nullptr, D3DCREATE_HARDWARE_VERTEXPROCESSING, &pp, &dev);
  if (FAILED(hr) || !dev) { report_error("CreateDevice failed"); return 1; }

  // Drive real methods across the vtable through DXVK's interface type.
  dev->BeginScene();
  dev->Clear(0, nullptr, D3DCLEAR_TARGET, 0xFF3366CCu /* R=51 G=102 B=204 */, 1.0f, 0);
  dev->EndScene();
  dev->Present(nullptr, nullptr, nullptr, nullptr);

  unsigned char px[4] = {0};
  glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, px);
  report_pixel(px[0], px[1], px[2], px[3]);   // expect [51,102,204,255] if interop holds

  dev->Release();
  d3d->Release();
  return 0;
}
