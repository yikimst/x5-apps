#!/bin/sh
# mgu-deploy "check": jap-node22 (the daemon's Node) loads the native addon (N-API) from this package; offline on purpose.
set -eu
d=$(cd "$(dirname "$0")" && pwd)
exec /var/opt/jap-node22/current/bin/node -e "require('$d/native/build/lane_native.node')"
