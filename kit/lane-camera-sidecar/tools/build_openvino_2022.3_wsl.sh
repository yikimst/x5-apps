#!/usr/bin/env bash
# build_openvino_2022.3_wsl.sh
# OpenVINO 2022.3.0 CPU runtime for the car sidecar. Same toolchain as `make target`:
# run from the WSL that builds the sidecar (Ubuntu 22.04 + Docker). The build itself runs inside the
# cluster-render-build image (Ubuntu 18.04, gcc 7.5, glibc 2.27), so the result runs on the car.
#
# Usage (WSL, in this tools/ folder):
#   bash build_openvino_2022.3_wsl.sh [SOURCE_DIR] [OUT_DIR]
# Defaults:
#   SOURCE_DIR  /mnt/c/Projects/idrive7/openvino        (2022.3.0 tree with submodules)
#   OUT_DIR     <sidecar>/build/openvino/openvino_2022.3.0   (install prefix on the host)
# Needs the image first: run `make target` once in kit/lane-camera-sidecar (it builds cluster-render-build).
set -euo pipefail

# ---------------------------------------------------------------- inside the Ubuntu 18.04 container
if [ -f /.dockerenv ] && [ "${OV_INNER:-}" = "1" ]; then
    SRC=/src
    PREFIX=/dist
    BUILD=/tmp/ov-build
    JOBS="$(nproc)"
    ARCH_FLAGS="${ARCH_FLAGS:--march=silvermont}"
    die() { echo "ERROR: $*" >&2; exit 1; }

    . /etc/os-release
    [ "${VERSION_ID:-}" = "18.04" ] || die "need Ubuntu 18.04 in the container (found ${VERSION_ID:-unknown})"
    GLIBC="$(ldd --version | head -1 | grep -oE '[0-9]+\.[0-9]+$')"
    [ "$GLIBC" = "2.27" ] || die "glibc $GLIBC, need 2.27"
    gcc --version | head -1 | grep -q ' 7\.' || die "gcc 7.x expected"

    [ -f "$SRC/CMakeLists.txt" ] || die "OpenVINO source not mounted at $SRC"
    [ -f "$SRC/thirdparty/xbyak/xbyak/xbyak.h" ] || die "submodules missing: git submodule update --init --recursive"

    # Tools come from the derived image (Dockerfile.openvino): git, python3, cmake 3.22, libtbb-dev.
    command -v git >/dev/null && command -v cmake >/dev/null || die "tools missing: rebuild the image"
    cmake --version | head -1
    gcc --version | head -1 | grep -q ' 7\.' || die "gcc 7.x expected"

    # tag check
    TAG="$(git -c safe.directory='*' -C "$SRC" describe --tags 2>/dev/null || true)"
    echo "source: $SRC ($TAG)"
    case "$TAG" in 2022.3.*) ;; *) die "expected a 2022.3.x tag, found '$TAG'";; esac

    # CMake writes generated files (version.txt, ...) into the source tree, and /src is mounted read-only.
    # Build from a copy in the container so the Windows folder is not touched.
    rm -rf /tmp/ov-src && cp -a "$SRC" /tmp/ov-src
    rm -rf "$BUILD" && mkdir -p "$BUILD" && cd "$BUILD"
    cmake /tmp/ov-src \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_INSTALL_PREFIX="$PREFIX" \
        -DCMAKE_C_FLAGS="$ARCH_FLAGS" \
        -DCMAKE_CXX_FLAGS="$ARCH_FLAGS" \
        -DENABLE_PYTHON=OFF \
        -DENABLE_TESTS=OFF \
        -DENABLE_SAMPLES=OFF \
        -DENABLE_OV_CORE_UNIT_TESTS=OFF \
        -DENABLE_OV_ONNX_FRONTEND=OFF \
        -DENABLE_OV_PADDLE_FRONTEND=OFF \
        -DENABLE_OV_TF_FRONTEND=OFF \
        -DENABLE_INTEL_GPU=OFF \
        -DENABLE_INTEL_GNA=OFF \
        -DENABLE_INTEL_MYRIAD=OFF \
        -DENABLE_REQUIREMENTS_INSTALL=OFF \
        -DENABLE_CPPLINT=OFF \
        -DENABLE_NCC_STYLE=OFF \
        -DENABLE_CLANG_FORMAT=OFF \
        -DENABLE_SYSTEM_TBB=ON \
        -DENABLE_TBBBIND_2_5=OFF \
        -DTHREADING=TBB
    cmake --build . -j"$JOBS"
    cmake --install .

    # Car limits: GLIBC <= 2.27, GLIBCXX <= 3.4.24.
    MAXC=""; MAXX=""
    while IFS= read -r lib; do
        for v in $(objdump -T "$lib" 2>/dev/null | grep -oE 'GLIBC_[0-9.]+' | sort -u); do
            ver="${v#GLIBC_}"; MAXC="$(printf '%s\n%s\n' "$ver" "$MAXC" | sort -V | tail -1)"
        done
        for v in $(objdump -T "$lib" 2>/dev/null | grep -oE 'GLIBCXX_[0-9.]+' | sort -u); do
            ver="${v#GLIBCXX_}"; MAXX="$(printf '%s\n%s\n' "$ver" "$MAXX" | sort -V | tail -1)"
        done
    done < <(find "$PREFIX" -name '*.so*' -type f)
    echo "max GLIBC_: $MAXC (car limit 2.27)"
    echo "max GLIBCXX_: $MAXX (car limit 3.4.24)"
    [ "$(printf '%s\n%s\n' "$MAXC" "2.27" | sort -V | tail -1)" = "2.27" ] || die "GLIBC above 2.27"
    [ "$(printf '%s\n%s\n' "$MAXX" "3.4.24" | sort -V | tail -1)" = "3.4.24" ] || die "GLIBCXX above 3.4.24"
    echo "OK: installed to $PREFIX (inside the container)"
    exit 0
fi

# ---------------------------------------------------------------- host (WSL) wrapper
HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
CR="$SIDECAR/../renderd"
SRC="${1:-/mnt/c/Projects/idrive7/openvino}"
OUT="${2:-$SIDECAR/build/openvino/openvino_2022.3.0}"
ARCH_FLAGS="${ARCH_FLAGS:--march=silvermont}"

die() { echo "ERROR: $*" >&2; exit 1; }
command -v docker >/dev/null || die "docker not found in WSL"
[ -f "$SRC/CMakeLists.txt" ] || die "OpenVINO source not found at $SRC"
[ -f "$CR/docker/Dockerfile" ] || die "renderd Dockerfile not found at $CR/docker (the same path make target uses)"

# Same image tag as the sidecar Makefile.
IMAGE="cluster-render-build:$(cksum < "$CR/docker/Dockerfile" | cut -d' ' -f1)"
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE missing: run 'make target' once in $SIDECAR"

# Derived image with the build tools (apt and pip run once here, not on every build).
OVIMG="cluster-ov-build:2022.3"
docker build --platform linux/amd64 --build-arg BASE="$IMAGE" -t "$OVIMG" -f "$HERE/Dockerfile.openvino" "$HERE"

mkdir -p "$OUT"
docker run --rm --platform linux/amd64 \
    -e OV_INNER=1 -e ARCH_FLAGS="$ARCH_FLAGS" \
    -v "$SRC":/src:ro \
    -v "$OUT":/dist \
    -v "$HERE/build_openvino_2022.3_wsl.sh":/work/build.sh:ro \
    "$OVIMG" bash /work/build.sh
echo "done: $OUT"
