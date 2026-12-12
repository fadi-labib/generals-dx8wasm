# SPDX-License-Identifier: GPL-3.0-or-later
# The integration seam: point the Generals engine's D3D8 backend at dx8wasm.
#
# NOT YET ACTIVE — skeleton for when the game tree is added (see docs/STATUS.md).
# The engine's GeneralsMD/Code/CompatLib/CMakeLists.txt exposes an INTERFACE
# target `d3d8lib` that every renderer target links; on the existing WASM port it
# resolves to the in-tree `d3d8webgl`. Here we resolve it to dx8wasm instead.
#
# Usage (once <generals-source> is present and add_subdirectory'd):
#   include(cmake/dx8-seam.cmake)
#   dx8wasm_bind_backend()          # call AFTER the engine defines d3d8lib

function(dx8wasm_bind_backend)
  if(NOT TARGET d3d8lib)
    message(FATAL_ERROR "d3d8lib not defined yet — include the engine (CompatLib) first")
  endif()
  # The engine's d3d8wrapper obtains Direct3DCreate8 from whatever provides
  # d3d8lib. dx8wasm_backend exports it and implements the full COM ABI.
  target_link_libraries(d3d8lib INTERFACE dx8wasm_backend dx8wasm_compat)

  # The engine includes <d3d8.h>. Point that at dx8wasm's independently written header so the
  # engine and the backend share ONE vtable definition (ABI-identical dispatch).
  # NOTE: if the engine instead requires the DXVK native headers, verify the
  # vtables match rather than switching — see docs/STATUS.md step 2.
  target_include_directories(d3d8lib INTERFACE ${DX8WASM_DIR}/runtime/d3d8)
endfunction()
