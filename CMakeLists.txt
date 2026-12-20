cmake_minimum_required(VERSION 3.20)
project(DBO_Viewer_3D VERSION 0.34 LANGUAGES NONE)

# The viewer is implemented in Go using go-webview2.  This CMake project
# provides standard build, test, and install entry points and invokes the Go
# toolchain directly.
set(DBO_GO_EXECUTABLE "" CACHE FILEPATH "Path to go.exe (Go 1.24 or newer)")

if(NOT DBO_GO_EXECUTABLE)
    find_program(DBO_GO_EXECUTABLE
        NAMES go go.exe
        HINTS
            "$ENV{GOROOT}/bin"
            "$ENV{LOCALAPPDATA}/Programs/Go/bin"
            "C:/Program Files/Go/bin"
    )
endif()
if(NOT DBO_GO_EXECUTABLE)
    message(FATAL_ERROR "Go toolchain not found. Configure with -DDBO_GO_EXECUTABLE=C:/path/to/go.exe")
endif()
message(STATUS "Using Go: ${DBO_GO_EXECUTABLE}")

set(DBO_BINARY "${CMAKE_BINARY_DIR}/DBO_Viewer_3D.exe")
set(DBO_SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/src")
set(DBO_GO_ENV
    "GOTOOLCHAIN=local"
    "CGO_ENABLED=0"
    "GOOS=windows"
    "GOARCH=amd64"
    "GOFLAGS=-mod=vendor"
    "GOPROXY=off"
)

# go:embed input; listed explicitly so adding/removing a web asset re-runs build.
file(GLOB_RECURSE DBO_WEB_ASSETS CONFIGURE_DEPENDS
    "${DBO_SOURCE_DIR}/web/*.js"
    "${DBO_SOURCE_DIR}/web/*.html"
    "${DBO_SOURCE_DIR}/web/*.css"
    "${DBO_SOURCE_DIR}/web/*.txt"
)
file(GLOB DBO_GO_SOURCES CONFIGURE_DEPENDS
    "${DBO_SOURCE_DIR}/*.go"
)
list(FILTER DBO_GO_SOURCES EXCLUDE REGEX "_test\\.go$")

add_custom_command(
    OUTPUT "${DBO_BINARY}"
    COMMAND "${CMAKE_COMMAND}" -E env ${DBO_GO_ENV}
            "${DBO_GO_EXECUTABLE}" build -trimpath -o "${DBO_BINARY}" .
    WORKING_DIRECTORY "${DBO_SOURCE_DIR}"
    DEPENDS ${DBO_GO_SOURCES} ${DBO_WEB_ASSETS}
            "${DBO_SOURCE_DIR}/go.mod" "${DBO_SOURCE_DIR}/go.sum"
            "${DBO_SOURCE_DIR}/vendor/modules.txt"
    COMMENT "Building DBO_Viewer_3D.exe with Go"
    VERBATIM
)
add_custom_target(dbo_viewer ALL DEPENDS "${DBO_BINARY}")

# Convenience target: resolves the pinned module versions in go.mod/go.sum.
add_custom_target(dbo_deps
    COMMAND "${CMAKE_COMMAND}" -E env "GOTOOLCHAIN=local"
            "${DBO_GO_EXECUTABLE}" mod download
    WORKING_DIRECTORY "${DBO_SOURCE_DIR}"
    COMMENT "Downloading pinned Go module dependencies"
    VERBATIM
)

include(CTest)
if(BUILD_TESTING)
    add_test(NAME go_unit_tests
        COMMAND "${CMAKE_COMMAND}" -E env "GOTOOLCHAIN=local" "CGO_ENABLED=0"
                "GOFLAGS=-mod=vendor" "GOPROXY=off"
                "${DBO_GO_EXECUTABLE}" test -count=1 ./...
        WORKING_DIRECTORY "${DBO_SOURCE_DIR}"
    )
endif()

install(PROGRAMS "${DBO_BINARY}" DESTINATION ".")
install(FILES "${CMAKE_CURRENT_SOURCE_DIR}/types.h"
              "${CMAKE_CURRENT_SOURCE_DIR}/README.md"
        DESTINATION "docs")
