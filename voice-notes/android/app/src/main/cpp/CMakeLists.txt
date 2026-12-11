# Builds the speech-to-text engine (whisper.cpp, MIT licence) into the app as libvnwhisper.so.
# scripts/get-whisper.sh puts the whisper.cpp source in voice-notes/whisper.cpp (not stored in git).
cmake_minimum_required(VERSION 3.22.1)
project(vnwhisper C CXX)

set(WHISPER_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../whisper.cpp)
if(NOT EXISTS ${WHISPER_DIR}/CMakeLists.txt)
  message(FATAL_ERROR "whisper.cpp source is missing. Run voice-notes/scripts/get-whisper.sh first.")
endif()

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)   # must run on any phone, not just the build machine
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)   # ggml's own thread pool instead
add_subdirectory(${WHISPER_DIR} whisper_build)

add_library(vnwhisper SHARED vnwhisper.c)
target_link_libraries(vnwhisper whisper android log)
if(NOT CMAKE_BUILD_TYPE STREQUAL "Debug")
  target_compile_options(vnwhisper PRIVATE -O3)
endif()
