#!/bin/sh
# Only adopt the inventoried, unowned x86_64 flat suite. Never overwrite unknown tools.
set -eu
root=/usr/lib/mynet
roles='gnb gnb_ctl gnb_crypto gnb_es'
[ "$1" = check ] || [ "$1" = adopt ] || exit 2
[ ! -e /etc/mynet/driver/gnb/bin/gnb ] || { echo "conflicting legacy driver" >&2; exit 1; }
count=0
for role in $roles; do
    path=/usr/bin/$role
    if [ -L "$path" ]; then
        [ "$(readlink "$path")" = "$root/bin/$role" ] || exit 1
    elif [ -e "$path" ]; then
        [ -f "$path" ] && [ -x "$path" ] || exit 1
        count=$((count+1))
    fi
done
if [ "$count" -gt 0 ]; then
    [ "$count" = 4 ] || exit 1
    sha256sum -c - <<'HASH'
28038f968cdfaa733f1d18671b723669171841421defeb55a46f37402daa48b1  /usr/bin/gnb_crypto
97671bf7807494bb54ffd09792221171dc881031b2cdaaf276e1293801afb9d1  /usr/bin/gnb_ctl
e6822d42f2531956353e60e9357cff29e01acdac58fe6e772a81df874c51f042  /usr/bin/gnb_es
ecf39e87d84002d8ff1689547e285a937b8cb453295bbcc99d16846c866dcd81  /usr/bin/gnb
HASH
    [ -d /usr/lib/opkg/info ] && [ -f /usr/lib/opkg/status ] || exit 1
    if grep -Eq '^/usr/bin/gnb(_ctl|_crypto|_es)?$' /usr/lib/opkg/info/*.list; then
        exit 1
    else
        [ "$?" = 1 ] || exit 1
    fi
    for p in /proc/[0-9]*/exe; do
        case "$(readlink "$p" || :)" in /usr/bin/gnb*) echo "legacy suite running" >&2; exit 1;; esac
    done
fi
[ "$1" = adopt ] || exit 0
for role in $roles; do
    [ -x "$root/bin/$role" ] && [ -x "$root/current/bin/$role" ] || exit 1
done
stage=$(mktemp -d /usr/bin/.mynet-links.XXXXXXXX)
backup=
changed=
cleanup() {
    for role in $changed; do
        if [ -n "$backup" ]; then
            cp -p "$backup/$role" "$stage/$role" && mv -f "$stage/$role" "/usr/bin/$role"
        else
            rm -f "/usr/bin/$role"
        fi
    done
    rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
if [ "$count" = 4 ]; then
    backup=$(mktemp -d /usr/lib/mynet-legacy-gnb.XXXXXXXX)
    for role in $roles; do cp -p "/usr/bin/$role" "$backup/$role"; done
    echo "Saved legacy suite in $backup"
fi
for role in $roles; do
    [ ! -L "/usr/bin/$role" ] || continue
    ln -s "$root/bin/$role" "$stage/$role"
    changed="$role $changed"
    mv -f "$stage/$role" "/usr/bin/$role"
done
changed=
