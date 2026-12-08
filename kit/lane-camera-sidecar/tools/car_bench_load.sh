#!/usr/bin/env bash
# Per-core CPU load on the car during the live bench. Start this first, then run car_live_bench.sh in another shell.
# It waits for the --bench-live process, samples 10 s after a 5 s warm-up, and prints the load per core and the
# processes on cores 2 and 3 (where the sidecar workers are pinned).
# Usage: bash car_bench_load.sh     (env: KEY, CAR)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
KEY="${KEY:-$HERE/../../../../MGU-SSH-windows/MGU-SSH/data/enrollments/5UXCR4C03L9C37394/id_rsa}"
CAR="${CAR:-root@169.254.169.47}"

[ -f "$KEY" ] || { echo "missing key: $KEY"; exit 1; }
TMPKEY="$(mktemp)"
trap 'rm -f "$TMPKEY"' EXIT
cp "$KEY" "$TMPKEY"
chmod 600 "$TMPKEY"

echo "== waiting for the bench on $CAR (start car_live_bench.sh now)"
ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -i "$TMPKEY" "$CAR" 'sh -s' <<'REMOTE'
i=0
until grep -l "bench-li[v]e" /proc/[0-9]*/cmdline >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -gt 600 ] && { echo "no bench within 10 minutes"; exit 1; }
    sleep 1
done
sleep 5
snap() {
    for p in $(ls /proc | grep -E '^[0-9]+$'); do
        s=$(cat /proc/$p/stat 2>/dev/null) || continue
        echo "$p $(echo "$s" | awk '{print $39, $14+$15, $2}')"
    done
}
snap > /tmp/load_a
sleep 10
snap > /tmp/load_b
awk 'NR==FNR{t[$1]=$3; next} ($1 in t){d=$3-t[$1]; if (d>0) printf "cpu%s %5.1f%% pid%s %s\n", $2, d/10, $1, $4}' /tmp/load_a /tmp/load_b > /tmp/load_out
echo "== per core (10 s, during the bench)"
awk '{s[$1]+=$2+0} END{for (c in s) print c, s[c] "%"}' /tmp/load_out | sort
echo "== cpu2 and cpu3, top processes"
grep -E '^cpu[23] ' /tmp/load_out | sort -k1,1 -k2,2nr | head -30
rm -f /tmp/load_a /tmp/load_b /tmp/load_out
REMOTE
