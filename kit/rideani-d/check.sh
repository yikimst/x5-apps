#!/bin/sh
# mgu-deploy "check": node22 loads the JPEG decoder (library posters); offline on purpose.
set -eu
d=$(cd "$(dirname "$0")" && pwd)
exec /var/opt/jap-node22/current/bin/node -e "require('$d/vendor/jpeg-js/decoder.js')"
