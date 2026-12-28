#!/bin/bash
# Offline solver and file ownership test. System packages are simulated.
set -euo pipefail
apk=$PWD/tools/25.12.6/x86-64/staging_dir/host/bin/apk
lab=$(mktemp -d)
trap 'rm -rf "$lab"' EXIT
mkdir "$lab"/{files,root}
"$apk" mkpkg --info name:base-fixture --info version:1 --info arch:x86_64 --info "provides:libc=1 luci-base=1 rpcd-mod-ucode=1 ucode=1 ucode-mod-uci=1 ucode-mod-fs=1 curl=1 ca-bundle=1 kmod-tun=1 libopenssl3=1 jsonfilter=1 ip-full=1 nftables-json=1" --files "$lab/files" --output "$lab/base.apk"
pkg() { "$apk" --root "$lab/root" --arch x86_64 --allow-untrusted --force-non-repository --no-network --no-scripts "$@"; }
pkg add --initdb "$lab/base.apk"
info() { "$apk" --root "$lab/root" --arch x86_64 --no-network info "$@"; }
new=(matrix/native/sdk-25.12_x86_64/luci-app-mynet*.apk)
pkg add "${new[0]}"
test -x "$lab/root/usr/share/mynet/mynet-updater"
pkg del luci-app-mynet
echo "PASS clean"
pkg add prev-apk/luci-app-mynet*.apk prev-apk/mynet-agent*.apk
echo '{"preserve":true}' >"$lab/root/etc/mynet/conf/config.json"
# Local APK installs leave a checksum pin in world. Resolve that name
# with the new provider in the same transaction, without a second file.
pkg add --upgrade "${new[0]}" mynet-agent
info | grep mynet
[[ $(info | grep -c mynet) == 1 ]]
grep -q preserve "$lab/root/etc/mynet/conf/config.json"
test -x "$lab/root/usr/share/mynet/mynet-updater"
info --who-owns /usr/share/mynet/mynet-updater | grep luci-app-mynet
pkg del mynet-agent luci-app-mynet
grep -q preserve "$lab/root/etc/mynet/conf/config.json"
echo "PASS migration"
