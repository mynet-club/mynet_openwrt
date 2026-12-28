#!/usr/bin/env bash
# Linux x86_64 lab. Arguments must be trusted absolute paths outside /tmp:
# SDK staging_dir, original IPK, candidate IPK, legacy bin dir, Agent init script.
# Never source an installed service or run on a router.
set -euo pipefail
if [ "$#" = 5 ]; then
  test "$#" = 5
  exec timeout 120 unshare -nmpf --mount-proc --propagation private bash "$0" "$@" "$(readlink /proc/self/ns/net)" "$(readlink /proc/self/ns/mnt)"
fi
test "$#" = 7
test "$$" = 1
test "$6" != "$(readlink /proc/self/ns/net)"
test "$7" != "$(readlink /proc/self/ns/mnt)"
test "$(ip -o link show |wc -l)" = 1
ip link show lo >/dev/null
ip link set lo up
ulimit -c 0
mount -t tmpfs tmpfs /tmp
mkdir -p /tmp/root/{tmp,etc/mynet,usr/lib/opkg/info} /tmp/{ctl,old,upper,work}
mount --bind /tmp/root/etc/mynet /etc/mynet
mount -t overlay overlay -o lowerdir=/usr/bin,upperdir=/tmp/upper,workdir=/tmp/work /usr/bin
stage=$1
mount --bind "$stage"/toolchain-*/lib/libc.so "$(readlink -f /lib/ld-musl-x86_64.so.1)"
mkdir /tmp/runtime
cp -L "$stage"/toolchain-*/lib/libgcc_s.so.1 /tmp/runtime/
export LD_LIBRARY_PATH=/tmp/runtime
old=$2
new=$3
for role in gnb gnb_es gnb_ctl gnb_crypto; do
  test ! -e /usr/bin/"$role"
  cp "$4/$role" /usr/bin/
done
sha256sum /usr/bin/gnb{,_es,_ctl,_crypto} > /tmp/legacy
# Only import the two GNB functions. Replace procd/uci with local test doubles.
sed -n '/^start_gnb_instance() {/,/^}/p; /^stop_gnb_instance() {/,/^}/p' "$5" >/tmp/service
source /tmp/service
MYNET_HOME=/etc/mynet
get_node_id_from_conf() { echo 1; }
gnb_confdir() { echo /tmp/node; }
legacy_gnb_rundir() { echo /tmp/legacy-node; }
log() { echo "$*"; }
procd_kill() { :; }
converge_stale_gnb() { :; }
procd_open_instance() { :; }
procd_close_instance() { :; }
procd_set_param() { echo "$*" >> /tmp/procd; }
ln -s /bin/true /tmp/mynet
export PATH=/tmp:/usr/bin:/bin:/usr/sbin:/sbin
tar xOf "$new" ./control.tar.gz |tar xzf - -C /tmp/ctl
cd /tmp
printf 'dest root /\narch x86_64 10\n' > opkg.conf
printf 'Package: libc\nVersion: 1\nArchitecture: x86_64\nStatus: install ok installed\n\n' > root/usr/lib/opkg/status
touch root/usr/lib/opkg/info/libc.list
pkg() { "$stage/host/bin/opkg" -f /tmp/opkg.conf -o /tmp/root "$@"; }
bin=/etc/mynet/driver/gnb/bin
d=/tmp/node
mkdir -p "$d"/{security,ed25519,scripts}
gnb_crypto -c -p "$d/security/1.private" -k "$d/security/1.public" >/dev/null
printf 'daemon off\nnodeid 1\nsafe-index off\nlisten 39101\nifname p1561\nctl-block /tmp/node/gnb.map\npid-file /tmp/node/gnb.pid\nipv4-only on\nunified-forwarding off\nfile-log-level 0\nmtu 1280\n' > "$d/node.conf"
printf '1|10.156.56.1|255.255.255.0\n2|10.156.56.2|255.255.255.0\n' > "$d/route.conf"
echo 'n|2|127.0.0.1|39102' > "$d/address.conf"
printf '#!/bin/sh\ncommand -v gnb_es >/tmp/loop\n' > "$d/scripts/if_loop_linux.sh"
chmod 755 "$d/scripts/"*
run_node() {
  rm -f "$d/gnb_es.pid" loop
  strace -f -e trace=execve -o trace "$bin/gnb" -c "$d" --pid-file "$d/gnb.pid" > log 2>&1 &
  trace=$!
  for i in {1..40}; do [ -s loop ] && [ -s "$d/gnb_es.pid" ] && break; sleep .1; done
  grep -E 'execve\(".*(if_up_linux|if_loop_linux|gnb_es)' trace|cut -c1-138
  test -s "$d/gnb_es.pid" || { tail -8 log; exit 1; }
  es=$(cat "$d/gnb_es.pid")
  node=$(cat "$d/gnb.pid")
  echo "node=$(readlink /proc/$node/exe) es=$(readlink /proc/$es/exe) loop=$(cat loop)"
  test "$(readlink /proc/$es/exe)" = "$1/gnb_es"
  test "$(cat loop)" = "$1/gnb_es"
  test "$(readlink /proc/$node/exe)" = "$bin/gnb"
}
stop_node() {
  kill "$es" "$node"
  wait "$trace" || :
  test ! -e /proc/$node/exe && test ! -e /proc/$es/exe
}
# Reproduce the MyNet-generated hook on upgraded legacy nodes, including
# its absolute ES path. The original IPK should launch the legacy helper.
cat > "$d/scripts/if_up_linux.sh" <<'HOOK'
#!/bin/sh
# rendered by mynet — start the GNB environment service (LAN discovery)
ES="/usr/bin/gnb_es"
CTL="/tmp/node/gnb.map"
PID="/tmp/node/gnb_es.pid"
[ -x "$ES" ] || exit 0
if [ -f "$PID" ] && kill -0 "$(cat "$PID")" 2>/dev/null; then exit 0; fi
"$ES" -s -L -b "$CTL" >/dev/null 2>&1 &
echo $! > "$PID"
HOOK
chmod 755 "$d/scripts/if_up_linux.sh"
cp "$d/scripts/if_up_linux.sh" before
pkg install "$old"
run_node /usr/bin
stop_gnb_instance
test ! -e /proc/$es/exe && test ! -e /proc/$node/exe
wait "$trace" || :
sh ctl/preinst
pkg install "$new"
(cd "$bin"; sha256sum -c ../suite.sha256)
start_gnb_instance
sed 's|^ES="/usr/bin/gnb_es"$|ES="${GNB_BIN_DIR:-/usr/bin}/gnb_es"|' before > expected
cmp expected "$d/scripts/if_up_linux.sh"
sha256sum "$d"/*.conf "$d"/scripts/* > orig
grep -F -- "--binary $bin/gnb " procd
grep -F "PATH=$bin:" procd
run_node "$bin"
for hook in preinst prerm-pkg;do
  if sh "ctl/$hook"; then exit 1; fi
done
stop_node
run_node "$bin"
# Change only the hook after startup, and request a hot reload.
echo '/usr/bin/gnb_es --help' >> "$d/scripts/if_up_linux.sh"
kill -HUP "$node"
for i in {1..80}; do test -e /proc/$node/exe || break; sleep .1;done
tail -4 log
test ! -e /proc/$node/exe
kill "$es" 2>/dev/null || :
wait "$trace" || :
grep 'legacy tool path' log
sed -i '$d' "$d/scripts/if_up_linux.sh"
run_node "$bin"
kill "$es"
sleep 1
/usr/bin/gnb_es -s -L -b "$d/gnb.map" >/dev/null 2>&1 &
late=$!
for i in {1..80}; do test -e /proc/$node/exe || break; sleep .1;done
grep 'GNB suite conflict' log
test ! -e /proc/$node/exe
kill "$late" 2>/dev/null || :
wait "$late" || :
wait "$trace" || :
run_node "$bin"
mv "$bin/gnb_crypto" saved
cp /usr/bin/gnb_crypto "$bin/"
for i in {1..80}; do test -e /proc/$node/exe || break; sleep .1;done
grep 'suite changed while running' log
test ! -e /proc/$node/exe
kill "$es" 2>/dev/null || :
wait "$trace" || :
mv saved "$bin/gnb_crypto"

for tool in gnb gnb_ctl gnb_es gnb_crypto; do
  mv "$bin/$tool" saved
  if start_gnb_instance; then exit 1; fi
  check=gnb_crypto
  if test "$tool" = gnb_crypto; then check=gnb_ctl;fi
  if "$bin/$check" -h >err 2>&1; then exit 1; fi
  grep 'incomplete' err
  cp "/usr/bin/$tool" "$bin/$tool"
  if start_gnb_instance; then exit 1; fi
  if "$bin/$check" -h >err 2>&1; then exit 1; fi
  grep 'mixed build' err
  mv saved "$bin/$tool"
done
cp before "$d/scripts/if_up_linux.sh"
if "$bin/gnb" -c "$d" >err 2>&1; then exit 1;fi
grep 'legacy tool path' err
cp expected "$d/scripts/if_up_linux.sh"
sh ctl/prerm-pkg
pkg remove mynet-gnb
test ! -e "$bin/gnb"
bin=/usr/bin
sha256sum -c legacy
start_gnb_instance
grep -F -- "--binary $bin/gnb " procd
run_node /usr/bin
stop_node
sha256sum -c orig
echo PASS
