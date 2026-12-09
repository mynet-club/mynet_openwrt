#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
FIXTURE=$(mktemp -d)
trap 'rm -rf "$FIXTURE"' EXIT HUP INT TERM
export MYNET_HOME="$FIXTURE/home" CALLS="$FIXTURE/calls"
mkdir -p "$MYNET_HOME/scripts" "$FIXTURE/bin"
export PATH="$FIXTURE/bin:$PATH"
printf 'owned Go include\n' > "$MYNET_HOME/scripts/firewall.mynet.include"
cat > "$FIXTURE/bin/mynet" <<'EOF'
#!/bin/sh
echo "$*" >> "$CALLS"
exit "${SYNC_EXIT:-0}"
EOF
cat > "$FIXTURE/bin/ip" <<'EOF'
#!/bin/sh
[ "$*" = 'link show tun0' ]
EOF
cat > "$FIXTURE/bin/logger" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$FIXTURE/bin/nft" <<'EOF'
#!/bin/sh
echo 'unexpected direct nft writer' >> "$CALLS"
exit 99
EOF
if ! command -v ucode >/dev/null 2>&1; then
    ln -s "$ROOT/tests/ucode_shim.js" "$FIXTURE/bin/ucode"
fi
chmod +x "$FIXTURE/bin/"*
sh "$ROOT/scripts/runtime/firewall.mynet" start --interface tun0 > "$FIXTURE/output"
[ "$(cat "$CALLS")" = 'firewall sync' ]
[ "$(cat "$MYNET_HOME/scripts/firewall.mynet.include")" = 'owned Go include' ]
sh "$ROOT/scripts/runtime/firewall.mynet" stop >> "$FIXTURE/output"
[ "$(cat "$CALLS")" = 'firewall sync' ]
export SYNC_EXIT=23
set +e
sh "$ROOT/scripts/runtime/firewall.mynet" start --interface tun0 >> "$FIXTURE/output"
rc=$?
set -e
[ "$rc" = 23 ]
echo 'PASS: OpenWrt start delegates once, stop preserves configuration, sync failure propagates'
