#!/bin/bash
# Run only in disposable private mount, PID and network namespaces on the SDK builder.
# From staging root: timeout 120 unshare -nmpf --mount-proc --propagation private bash lab stock
# Inputs: tools (SDK), out (IPKs), core (signed baseline), old (previous IPK
# contents), flat (four inventoried tools), optional build/mynet-updater.
set -euo pipefail
[[ ${1:-} == stock || ${1:-} == patched || ${1:-} == luci ]]
[[ $$ == 1 && $(ip -o link | wc -l) == 1 ]]
ip link show lo >/dev/null
ip link set lo up
mount --make-rprivate /
mount -t tmpfs tmpfs /tmp
mkdir /tmp/{up,work,runtime,home}
mount -t overlay overlay -o lowerdir=/usr,upperdir=/tmp/up,workdir=/tmp/work /usr
mount -t tmpfs tmpfs /etc
mkdir /etc/init.d
echo "DISTRIB_RELEASE='24.10.0'" >/etc/openwrt_release
stage=$PWD/tools/24.10.8/x86-64/staging_dir
mount --bind "$stage"/toolchain-*/lib/libc.so "$(readlink -f /lib/ld-musl-x86_64.so.1)"
cp -L "$stage"/toolchain-*/lib/libgcc_s.so.1 /tmp/runtime/
libs=/tmp/runtime:/opt/openwrt-sdk/openssl/3.0.16/x86_64/lib; export MYNET_HOME=/tmp/home MYNET_OPENWRT=1 MYNET_OPENWRT_OWNER=opkg MYNET_OPENWRT_SERIES=24.10
ulimit -c 0
root=/usr/lib/mynet
[[ ! -e $root ]]
if [[ $1 == luci ]]; then
    ipk=(matrix/native/sdk-24.10_x86_64/luci-app-mynet_*.ipk)
    tar xOf "${ipk[0]}" ./data.tar.gz | tar xz -C / ./usr/share/mynet
    tar xOf "${ipk[0]}" ./control.tar.gz | tar xOz ./postinst-pkg >/tmp/post
    src=/usr/share/mynet
    tar xOf "$src/v2-packages/mynet-updater.tgz" bin/mynet-updater | cmp - "$src/mynet-updater"
else
    mkdir -p /tmp/offline/{tmp,usr/lib/opkg/info}
    printf 'dest root /\narch x86_64 10\n' >/tmp/opkg.conf
    printf 'Package: libc\nVersion: 1\nArchitecture: x86_64\nStatus: install ok installed\n\n' >/tmp/offline/usr/lib/opkg/status
    touch /tmp/offline/usr/lib/opkg/info/libc.list
    "$stage/host/bin/opkg" -f /tmp/opkg.conf -o /tmp/offline install "$PWD"/out/mynet-agent_*.ipk
    cp -a /tmp/offline/usr/share/mynet /usr/share/
    tar xOf out/mynet-agent_*.ipk ./control.tar.gz | tar xOz ./postinst-pkg >/tmp/post
    tar xOf out/mynet_*.ipk ./control.tar.gz | tar xOz ./control | grep '^Depends:' >/tmp/meta
    cat /tmp/meta
    ! grep -q mynet-gnb /tmp/meta || exit 1
    src=/usr/share/mynet
    cmp "$src/mynet-updater" old/usr/share/mynet/mynet-updater
fi
touch /usr/bin/gnb_es
if "$src/managed-gnb-links" check; then exit 1; fi
rm /usr/bin/gnb_es
"$src/managed-gnb-links" check
next=$src/v2-packages/gnb.tgz
updater=$src/mynet-updater
if [[ $1 == patched ]]; then updater=$PWD/build/mynet-updater; fi
update() { "$updater" --root "$root" "$@"; }
update native-apply --from-dir "$PWD/core" --edition mynet-openwrt --install-mode openwrt --owner opkg --native-version 0.5.0 --key baseline
bin=$root/current/bin
old=$(cat "$root/active")
suite() { sha256sum "$bin"/{gnb,gnb_es,gnb_ctl,gnb_crypto}; }
suite >/tmp/base
"$src/managed-gnb-links" adopt
"$src/managed-gnb-links" adopt
for role in gnb gnb_es gnb_crypto gnb_ctl; do
    [[ $(readlink /usr/bin/$role) == "$root/bin/$role" ]]
done
mkdir -p /etc/mynet /tmp/node/{security,ed25519,scripts}
d=/tmp/node
LD_LIBRARY_PATH=$libs "$bin/gnb_crypto" -c -p "$d/security/1.private" -k "$d/security/1.public" >/dev/null
printf 'daemon off\nnodeid 1\nsafe-index off\nlisten 39101\nifname p1561\nctl-block /tmp/node/gnb.map\npid-file /tmp/node/gnb.pid\nipv4-only on\nunified-forwarding off\nfile-log-level 0\nmtu 1280\n' > "$d/node.conf"
printf '1|10.156.56.1|255.255.255.0\n2|10.156.56.2|255.255.255.0\n' > "$d/route.conf"
echo 'n|2|127.0.0.1|39102' > "$d/address.conf"
echo "$libs" >/tmp/libs
sha256sum /tmp/node/*.conf >/tmp/conf
echo sentinel > /tmp/home/config
sha256sum "$bin"/{mynet,mynetd,mynet-updater} /tmp/home/config >/tmp/fixed
cat >/etc/init.d/mynet <<'INIT'
#!/bin/sh
echo "$1 $(cat /usr/lib/mynet/active)" >>/tmp/events
case "$1" in
 running) test -s /tmp/pid && test "$(readlink /proc/$(cat /tmp/pid)/exe)" = "$(readlink -f /usr/lib/mynet/current/bin/gnb)" && ip link show p1561 >/dev/null;;

 stop)
    for f in /tmp/node/gnb_es.pid /tmp/pid; do
        [ -s "$f" ] || continue
        pid=$(cat "$f")
        case "$(readlink /proc/$pid/exe)" in /usr/lib/mynet/packages/gnb/releases/*/bin/gnb*) kill "$pid";; esac
        rm -f "$f"
    done
    sleep 1;;
 start) if test -f /tmp/fail; then rm /tmp/fail; exit 1; fi
    LD_LIBRARY_PATH=$(cat /tmp/libs) /usr/bin/gnb -c /tmp/node --pid-file /tmp/node/gnb.pid >>/tmp/node.log 2>&1 &
    echo $! >/tmp/pid
    if [ -f /tmp/crash ]; then
        rm /tmp/crash
        sleep 1
        kill -KILL "$!" || exit 1
        wait "$!" || :
    fi
    sleep 2
    "$0" running;;
 *) exit 1;;
esac
INIT
chmod +x /etc/init.d/mynet
trap 'cat /tmp/events; tail -4 /tmp/node.log || true' EXIT
/etc/init.d/mynet start
cp "$next" /tmp/gnb.tgz
cp "$next.sig" /tmp/gnb.tgz.sig
printf 'bad' >>/tmp/gnb.tgz
if update install --from-file /tmp/gnb.tgz --key tamper; then exit 1; fi
if grep -q '^stop' /tmp/events; then exit 1; fi
update install --from-file "$next" --key upgrade
new=$(cat "$root/active")
[[ $old != "$new" ]]
suite >/tmp/new
[[ $(comm -12 <(sort /tmp/base) <(sort /tmp/new) | wc -l) == 0 ]]
sha256sum -c /tmp/fixed
LD_LIBRARY_PATH=$libs "$bin/gnb" --help >/tmp/help 2>&1 || :
grep 'probe-v1 probe-v2' /tmp/help
update rollback --generation "$new" --key manual
sha256sum -c /tmp/base
touch /tmp/fail
if update install --from-file "$next" --key failed >/tmp/failed 2>&1; then exit 1; fi
cat /tmp/failed
grep -q ROLLED_BACK /tmp/failed
[[ $(cat "$root/active") == "$old" ]]
[[ ! -e /tmp/fail ]]
sha256sum -c /tmp/base
sha256sum -c /tmp/fixed
/etc/init.d/mynet running
touch /tmp/crash
if update install --from-file "$next" --key crash >/tmp/crashed 2>&1; then exit 1; fi
cat /tmp/crashed
grep -q ROLLED_BACK /tmp/crashed
[[ ! -e /tmp/crash && $(cat "$root/active") == "$old" ]]
sha256sum -c /tmp/base
sha256sum -c /tmp/fixed
/etc/init.d/mynet running
/etc/init.d/mynet stop
sha256sum -c /tmp/conf
# Run the actual IPK native merge block, leaving procd and gateways untouched.
touch /etc/init.d/utcd
chmod +x /etc/init.d/utcd
sed -n '/^V2_BUNDLE_DIR=/,/^GW=/{ /^GW=/!p; }' /tmp/post >/tmp/merge
grep -q native-apply /tmp/merge
PKG_OWNER=opkg INSTALL_ROOT=$root sh -e /tmp/merge
sha256sum -c /tmp/base
[[ ! -e "$bin/utcd" ]]
# Separate clean root for the flat migration. Never run the old binaries.
mount -t tmpfs tmpfs "$root"
mkdir -p "$root/bin" /usr/lib/opkg/info
touch /usr/lib/opkg/status
if [[ $1 == luci ]]; then
    PKG_OWNER=opkg INSTALL_ROOT=$root sh -e /tmp/merge
    sha256sum -c /tmp/new
    [[ ! -e "$bin/utcd" ]]
    echo PASS
    exit 0
fi
for role in gnb gnb_es gnb_ctl gnb_crypto; do
    rm "/usr/bin/$role"
    cp "flat/$role" "/usr/bin/$role"
done
echo /usr/bin/gnb >/usr/lib/opkg/info/other.list
if "$src/managed-gnb-links" check; then exit 1; fi
: >/usr/lib/opkg/info/other.list
PKG_OWNER=opkg INSTALL_ROOT=$root sh -e /tmp/merge
for role in gnb gnb_es gnb_ctl gnb_crypto; do
    cmp "flat/$role" /usr/lib/mynet-legacy-gnb.*/"$role"
    [[ $(readlink /usr/bin/$role) == "$root/bin/$role" ]]
done
sha256sum -c /tmp/new
[[ ! -e "$bin/utcd" ]]
echo PASS
