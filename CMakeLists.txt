# SPDX-License-Identifier: GPL-3.0-or-later
# generals-dx8wasm — Emscripten build. Today it builds the bring-up harness
# against the dx8wasm SDK (sibling repo). When the Generals game tree is wired in
# (see docs/STATUS.md), the same dx8wasm libraries link at the CompatLib d3d8lib
# seam and this file grows to build the engine.
cmake_minimum_required(VERSION 3.20)
project(generals_dx8wasm CXX)
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Emscripten only. Use: cmake --preset emscripten")
endif()
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Path to the dx8wasm SDK checkout (sibling by default; override with -DDX8WASM_DIR=).
set(DX8WASM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../dx8wasm" CACHE PATH "dx8wasm SDK root")
if(NOT EXISTS "${DX8WASM_DIR}/runtime/d3d8/d3d8.h")
  message(FATAL_ERROR "dx8wasm not found at ${DX8WASM_DIR}. Set -DDX8WASM_DIR=/path/to/dx8wasm")
endif()

set(WEBGL_LINK -sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sFULL_ES3=1 -sEXIT_RUNTIME=0 -g0)
set(SDL3 "--use-port=sdl3")

# --- dx8wasm SDK libraries (built from the SDK's sources) --------------------
add_library(dx8wasm_platform STATIC ${DX8WASM_DIR}/runtime/platform/platform_sdl3.cpp)
target_include_directories(dx8wasm_platform PUBLIC ${DX8WASM_DIR}/runtime ${DX8WASM_DIR}/runtime/include)
target_compile_options(dx8wasm_platform PRIVATE ${SDL3})

add_library(dx8wasm_backend STATIC
  ${DX8WASM_DIR}/runtime/d3d8webgl/d3d8.cpp ${DX8WASM_DIR}/runtime/d3d8webgl/device.cpp
  ${DX8WASM_DIR}/runtime/graphics-ff/ff_shader.cpp ${DX8WASM_DIR}/runtime/coverage/coverage.cpp
  # device.cpp emits dx8wasm_tel_* gauges; without this the bring-up targets fail to link.
  # Keep in step with the engine's list in engine/GeneralsX/cmake/dx8.cmake.
  ${DX8WASM_DIR}/runtime/telemetry/telemetry.cpp
  ${DX8WASM_DIR}/runtime/runtime.cpp)
target_include_directories(dx8wasm_backend PUBLIC
  ${DX8WASM_DIR}/runtime ${DX8WASM_DIR}/runtime/d3d8 ${DX8WASM_DIR}/runtime/include)
target_link_libraries(dx8wasm_backend PUBLIC dx8wasm_platform)
target_compile_options(dx8wasm_backend PRIVATE ${SDL3})

add_library(dx8wasm_compat STATIC
  ${DX8WASM_DIR}/runtime/compatlib/win32_time.cpp ${DX8WASM_DIR}/runtime/compatlib/win32_file.cpp
  ${DX8WASM_DIR}/runtime/compatlib/win32_mem.cpp ${DX8WASM_DIR}/runtime/compatlib/win32_sys.cpp
  ${DX8WASM_DIR}/runtime/compatlib/win32_registry.cpp ${DX8WASM_DIR}/runtime/compatlib/d3dx8math.cpp)
target_include_directories(dx8wasm_compat PUBLIC ${DX8WASM_DIR}/runtime ${DX8WASM_DIR}/runtime/d3d8)

# --- bring-up harness --------------------------------------------------------
add_executable(bringup bringup/bringup.cpp)
target_link_libraries(bringup PRIVATE dx8wasm_backend dx8wasm_compat)
target_link_options(bringup PRIVATE ${WEBGL_LINK} ${SDL3})
set_target_properties(bringup PROPERTIES SUFFIX ".js")

# --- M2: ABI-interop proof (engine-side TU uses DXVK's d3d8.h) ----------------
# DXVK's d3d8.h, the exact header GeneralsX compiles against: the engine build fetches it (the
# DXVK 2.6 native tarball, include/dxvk/d3d8.h), so build the engine first, or point -DDXVK_NATIVE=
# at another copy. (The engine's references/fbraz3-dxvk submodule that this used to default to was
# removed upstream in the 2026-11 merge.) Both layouts are accepted: d3d8.h at the root or in directx/.
set(_dxvk_default "${CMAKE_CURRENT_SOURCE_DIR}/build/wasm-engine/_deps/dxvk-src/include/dxvk")
if(NOT EXISTS "${_dxvk_default}/d3d8.h" AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/build/wasm-engine-release/_deps/dxvk-src/include/dxvk/d3d8.h")
  set(_dxvk_default "${CMAKE_CURRENT_SOURCE_DIR}/build/wasm-engine-release/_deps/dxvk-src/include/dxvk")
endif()
set(DXVK_NATIVE "${_dxvk_default}" CACHE PATH "DXVK d3d8.h directory")
if(EXISTS "${DXVK_NATIVE}/d3d8.h" OR EXISTS "${DXVK_NATIVE}/directx/d3d8.h")
  add_executable(m2_interop bringup/m2_interop.cpp)
  target_include_directories(m2_interop PRIVATE ${DXVK_NATIVE} ${DXVK_NATIVE}/windows ${DXVK_NATIVE}/directx)
  target_link_libraries(m2_interop PRIVATE dx8wasm_backend)   # provides Direct3DCreate8 (dx8wasm impl)
  target_link_options(m2_interop PRIVATE ${WEBGL_LINK} ${SDL3})
  set_target_properties(m2_interop PROPERTIES SUFFIX ".js")
else()
  message(STATUS "DXVK native headers not at ${DXVK_NATIVE}; skipping m2_interop")
endif()

# When the game tree is added:
#   include(cmake/dx8-seam.cmake)   # points the engine's d3d8lib at dx8wasm_backend
#   add_subdirectory(<generals-source>)
