#!/bin/sh
# Builds build/lane_native.node, the car's native addon, the way rideani-anidec does (x5-apps README "필독: 배포 방식"):
# built in Docker with the car's
# toolchain image (renderd/docker: Ubuntu 18.04, gcc 7.5, glibc 2.27), the one the sidecar's `make target` uses; its
# libstdc++ is linked in statically (the unit has libstdc++ 6.0.24). It is then checked against the unit's limits
# (tools/check_unit_abi.py --shared), tested, and copied to build/lane_native.node, which goes into Git (the Store
# sends only the files in component.json; it builds nothing on the car).
# Usage: sh build.sh   (needs docker and curl; Node 22 is downloaded once into ~/.cache)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
kit=$(cd "$here/.." && pwd)
command -v docker >/dev/null 2>&1 || { echo "build.sh: docker is needed (the car's glibc 2.27 toolchain)" >&2; exit 1; }
# Node 22 for this build: the N-API headers (the addon) and the node that runs the tests. The Node 22 linux
# build is downloaded once into ~/.cache (outside the repo), so this PC's own node (any version) is not used.
cache=${XDG_CACHE_HOME:-$HOME/.cache}/lane-camera-control-node22
nodedir=$cache/node-v22.24.0-linux-x64
if [ ! -x "$nodedir/bin/node" ]; then
  echo "[0] downloading Node 22.24.0 (headers and tests) into $cache"
  mkdir -p "$cache"
  curl -fsSL -o "$cache/node.tar.xz" https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz
  tar -xJf "$cache/node.tar.xz" -C "$cache"
fi
PATH="$nodedir/bin:$PATH"
export PATH
napi=${NAPI_INC:-$nodedir/include/node}
napi=$(cd "$napi" && pwd)
test -f "$napi/node_api.h" || { echo "build.sh: no node_api.h in $napi" >&2; exit 1; }
echo "[0/4] remove the previous build outputs (native/build, build/lane_native.node)"
make -C "$here/native" clean
rm -f "$here/build/lane_native.node"
echo "[1/4] car addon (Docker: make car-target)"
rm -f "$here/native/build/lane_native_car.node"
make -C "$here/native" car-target NAPI_INC="$napi"
addon="$here/native/build/lane_native_car.node"
test -f "$addon" || { echo "build.sh: no $addon" >&2; exit 1; }
echo "[2/4] unit limits (glibc 2.27, GLIBCXX 3.4.24, CXXABI 1.3.11)"
python3 "$here/native/tools/check_unit_abi.py" --shared "$addon"
echo "[3/4] tests"
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -C "$here" log -1 --format=%ct 2>/dev/null || echo 0)}
export SOURCE_DATE_EPOCH   # the tool kit: one timestamp
# 0.1.56: the tests print their FAIL lines to stdout; a failing test's output is shown and the build stops with its name
for t in sim_gong_rule sim_warn_cases sim_detection_off sim_dev_log sim_settings sim_settings_store sim_lane_camera_control sim_daemon sim_sleep sim_sleep_watch sim_status sim_backpressure sim_integration sim_signals_adapter sim_manifest; do
  log=$(mktemp)
  if ! node "$here/test/$t.js" >"$log" 2>&1; then
    cat "$log"
    rm -f "$log"
    echo "build.sh: test $t FAILED, build stopped (no lane_native.node was copied)" >&2
    exit 1
  fi
  rm -f "$log"
  echo "  ok $t"
done
echo "[4/4] copy to build/ (tracked by Git)"
mkdir -p "$here/build"
cp "$addon" "$here/build/lane_native.node"
echo "built $here/build/lane_native.node: commit it with the code (the version is in component.json)"
