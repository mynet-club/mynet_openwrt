#!/bin/bash
# Run from private SDK workspace with prev/ split IPKs and out/ candidate.
set -euo pipefail
sdk="$PWD/tools/24.10.8/x86-64"
opkg="$sdk/staging_dir/host/bin/opkg"
pkg() { "$opkg" -f "$lab/opkg.conf" -o "$root" "$@"; }
lab=$(mktemp -d)
trap 'rm -rf "$lab"' EXIT
printf 'dest root /\narch x86_64 10\narch all 1\n' >"$lab/opkg.conf"
files=("$PWD"/matrix/native/sdk-24.10_x86_64/*.ipk)
[[ ${#files[@]} == 1 && ${files[0]} == */luci-app-mynet_*_x86_64.ipk ]]
new=${files[0]}
tar xOf "$new" ./control.tar.gz | tar xOz ./control >"$lab/control"
for mode in clean split meta; do
    root="$lab/$mode"
    mkdir -p "$root"/{tmp,usr/lib/opkg/info}
    for dep in libc luci-base rpcd-mod-ucode ucode ucode-mod-uci ucode-mod-fs curl ca-bundle kmod-tun libopenssl3 jsonfilter ip-full nftables-json; do
        printf 'Package: %s\nVersion: 1\nArchitecture: x86_64\nStatus: install ok installed\n\n' "$dep" >>"$root/usr/lib/opkg/status"
        touch "$root/usr/lib/opkg/info/$dep.list"
    done
    if [[ $mode != clean ]]; then
        pkg install "$PWD"/prev/mynet-agent*.ipk "$PWD"/prev/luci*.ipk
        if [[ $mode == meta ]]; then pkg install "$PWD"/prev/mynet_*.ipk; fi
        echo '{"preserve":true}' >"$root/etc/mynet/conf/config.json"
    fi
    pkg install "$new"
    pkg list-installed | grep mynet
    [[ $(pkg list-installed | grep -c mynet) == 1 ]]
    [[ -x "$root/usr/share/mynet/mynet-updater" ]]
    for component in gnb mynet-updater mynet-agent utc-client; do
        for suffix in tgz tgz.sig; do
            part=usr/share/mynet/v2-packages/$component.$suffix
            cmp "$root/$part" "matrix/v2-shared/sdk-24.10_amd64/flat-v2/$component.$suffix"
        done
    done
    if [[ $mode != clean ]]; then grep -q preserve "$root/etc/mynet/conf/config.json"; fi
    pkg remove luci-app-mynet
    if [[ $mode != clean ]]; then grep -q preserve "$root/etc/mynet/conf/config.json"; fi
    pkg install "$new"
    if [[ $mode != clean ]]; then grep -q preserve "$root/etc/mynet/conf/config.json"; fi
    echo "PASS $mode"
done
