# SPDX-License-Identifier: GPL-3.0-or-later
# Wrapper toolchain: defer to emsdk's Emscripten.cmake. Kept as a stable path so
# the preset never hard-codes $EMSDK (which varies per machine / shell session).
if(NOT DEFINED ENV{EMSDK})
  message(FATAL_ERROR "EMSDK not in environment - run: source ~/emsdk/emsdk_env.sh")
endif()
include("$ENV{EMSDK}/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake")
