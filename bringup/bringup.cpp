// SPDX-License-Identifier: GPL-3.0-or-later
// generals-dx8wasm bring-up harness. Drives the dx8wasm SDK the way the Generals
// engine will — through the public surface ONLY: the runtime contract
// (dx8wasm_init + input pump), the stock D3D8 API, and the compatlib (windows.h
// timing). It proves the SDK links, its headers coexist, and a lit+textured 3D
// scene plus a 2D HUD render in a real browser main loop — BEFORE the ~500k-LOC
// game tree is wired in. It touches no engine internals; the real game plugs in
// at exactly this seam (see docs/STATUS.md).
#include "d3d8/d3d8.h"              // dx8wasm D3D8 (full COM ABI)
#include "dx8wasm/contract.h"       // dx8wasm_init / dx8wasm_pump
#include "compatlib/win32.h"        // timeGetTime (Win32 shim)
#include <emscripten.h>
#include <emscripten/html5.h>
#include <cmath>
#include <cstring>

namespace {
const int CANVAS = 512;

struct M4 { float m[16]; };   // row-major
M4 identity() { M4 r{}; r.m[0] = r.m[5] = r.m[10] = r.m[15] = 1; return r; }
M4 mul(const M4& a, const M4& b) {
  M4 r{};
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) for (int k = 0; k < 4; k++)
    r.m[i * 4 + j] += a.m[i * 4 + k] * b.m[k * 4 + j];
  return r;
}
M4 rotZ(float a) { M4 r = identity(); float c = cosf(a), s = sinf(a); r.m[0] = c; r.m[1] = -s; r.m[4] = s; r.m[5] = c; return r; }
M4 scale(float s) { M4 r = identity(); r.m[0] = r.m[5] = r.m[10] = s; return r; }
D3DMATRIX to_d3d(const M4& g) { D3DMATRIX d; for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) d.m[i][j] = g.m[j * 4 + i]; return d; }

struct LV { float x, y, z, nx, ny, nz, u, v; };   // XYZ|NORMAL|TEX1
struct HV { float x, y, z, rhw; D3DCOLOR c; };     // XYZRHW|DIFFUSE

IDirect3DDevice8* dev = nullptr;
IDirect3DVertexBuffer8 *vbLit = nullptr, *vbHud = nullptr;
IDirect3DIndexBuffer8* ib = nullptr;
IDirect3DTexture8* tex = nullptr;
DWORD startMs = 0;

void frame() {
  float t = (timeGetTime() - startMs) / 1000.0f;   // compatlib timer drives animation

  dx8wasm_input in; dx8wasm_pump(&in);              // input seam (unused here, but exercised)
  (void)in;

  // Sweep the light so the lit quad's brightness pulses (normals aren't rotated).
  D3DLIGHT8 light{}; light.Type = D3DLIGHT_DIRECTIONAL; light.Diffuse = {1, 1, 1, 1};
  light.Direction = {sinf(t), 0, -cosf(t)};
  dev->SetLight(0, &light);

  dev->Clear(0, nullptr, D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0xFF101820u, 1.0f, 0);

  // Lit + textured quad, spinning about Z.
  D3DMATRIX w = to_d3d(mul(rotZ(t), scale(0.6f)));
  dev->SetTransform(D3DTS_WORLD, &w);
  dev->SetVertexShader(D3DFVF_XYZ | D3DFVF_NORMAL | D3DFVF_TEX1);
  dev->SetStreamSource(0, vbLit, sizeof(LV));
  dev->SetIndices(ib, 0);
  dev->SetTexture(0, tex);
  dev->DrawIndexedPrimitive(D3DPT_TRIANGLELIST, 0, 4, 0, 2);

  // 2D HUD bar (pre-transformed screen space) via DrawPrimitiveUP — no buffer.
  HV hud[4] = {
    {8, 8, 0, 1, 0xFF30C060u}, {(float)CANVAS - 8, 8, 0, 1, 0xFF30C060u},
    {8, 40, 0, 1, 0xFF30C060u}, {(float)CANVAS - 8, 40, 0, 1, 0xFF30C060u},
  };
  D3DMATRIX id = to_d3d(identity());
  dev->SetTransform(D3DTS_WORLD, &id);
  dev->SetVertexShader(D3DFVF_XYZRHW | D3DFVF_DIFFUSE);
  dev->DrawPrimitiveUP(D3DPT_TRIANGLESTRIP, 2, hud, sizeof(HV));

  dev->Present(nullptr, nullptr, nullptr, nullptr);
}
} // namespace

int main() {
  dx8wasm_init_desc desc{};
  desc.abi_version = DX8WASM_ABI_VERSION; desc.backend = DX8WASM_BACKEND_WEBGL2;
  desc.canvas_selector = "#canvas"; desc.log_unimplemented = 1;
  if (dx8wasm_init(&desc) != 0) return 1;

  IDirect3D8* d3d = Direct3DCreate8(D3D_SDK_VERSION);
  if (!d3d) return 1;
  D3DPRESENT_PARAMETERS pp{}; pp.BackBufferWidth = CANVAS; pp.BackBufferHeight = CANVAS;
  pp.BackBufferFormat = D3DFMT_X8R8G8B8; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.Windowed = 1;
  pp.EnableAutoDepthStencil = 1; pp.AutoDepthStencilFormat = D3DFMT_D24S8;
  if (d3d->CreateDevice(0, D3DDEVTYPE_HAL, nullptr, D3DCREATE_HARDWARE_VERTEXPROCESSING, &pp, &dev) != D3D_OK) return 1;
  emscripten_set_canvas_element_size("#canvas", CANVAS, CANVAS);

  dev->SetRenderState(D3DRS_LIGHTING, 1);
  dev->LightEnable(0, 1);
  D3DMATERIAL8 mat{}; mat.Diffuse = {1, 1, 1, 1}; mat.Ambient = {0.15f, 0.15f, 0.15f, 1};
  dev->SetMaterial(&mat);
  dev->SetRenderState(D3DRS_AMBIENT, 0x00303030u);
  dev->SetTextureStageState(0, D3DTSS_COLOROP, D3DTOP_MODULATE);
  D3DMATRIX id = to_d3d(identity());
  dev->SetTransform(D3DTS_VIEW, &id); dev->SetTransform(D3DTS_PROJECTION, &id);

  LV lv[4] = {
    {-1, -1, 0, 0, 0, 1, 0, 0}, {1, -1, 0, 0, 0, 1, 1, 0},
    { 1,  1, 0, 0, 0, 1, 1, 1}, {-1, 1, 0, 0, 0, 1, 0, 1},
  };
  uint16_t idx[6] = {0, 1, 2, 0, 2, 3};
  dev->CreateVertexBuffer(sizeof lv, 0, D3DFVF_XYZ | D3DFVF_NORMAL | D3DFVF_TEX1, D3DPOOL_MANAGED, &vbLit);
  dev->CreateIndexBuffer(sizeof idx, 0, D3DFMT_INDEX16, D3DPOOL_MANAGED, &ib);
  BYTE* dst = nullptr;
  vbLit->Lock(0, sizeof lv, &dst, 0); std::memcpy(dst, lv, sizeof lv); vbLit->Unlock();
  ib->Lock(0, sizeof idx, &dst, 0); std::memcpy(dst, idx, sizeof idx); ib->Unlock();

  // 4x4 checker texture.
  dev->CreateTexture(4, 4, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_MANAGED, &tex);
  D3DLOCKED_RECT lr{}; tex->LockRect(0, &lr, nullptr, 0);
  D3DCOLOR* px = (D3DCOLOR*)lr.pBits;
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++)
    px[y * 4 + x] = ((x ^ y) & 1) ? 0xFFE0A040u : 0xFF3060C0u;
  tex->UnlockRect(0);

  startMs = timeGetTime();
  emscripten_set_main_loop(frame, 0, 1);
  return 0;
}
