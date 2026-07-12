# SPDX-License-Identifier: GPL-3.0-only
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

# When the game tree is added:
#   include(cmake/dx8-seam.cmake)   # points the engine's d3d8lib at dx8wasm_backend
#   add_subdirectory(<generals-source>)
