#!/bin/sh
# package_sdk.sh — 在自托管构建机（192.168.100.20, /opt/openwrt-sdk）上使用 OpenWrt SDK
# 打包 luci-app-mynet（.ipk / .apk）与 mynet-agent（.ipk / .apk）。
#
# 用法：
#   sh scripts/tools/package_sdk.sh luci  24.10.8 x86-64 /tmp/out
#   sh scripts/tools/package_sdk.sh luci  25.12.6 x86-64 /tmp/out
#   sh scripts/tools/package_sdk.sh agent 25.12.6 x86-64 /tmp/out /path/to/mynet /path/to/mynetd
#
# 环境变量：
#   SDK_ROOT          默认 /opt/openwrt-sdk
#   MYNET_PKG_RELEASE 可选，覆盖 Makefile PKG_RELEASE（默认 git 提交计数）
set -eu

PKG_KIND="${1:-}"
SDK_VER="${2:-}"
TARGET="${3:-}"
OUT_DIR="${4:-}"
MYNET_BIN="${5:-}"
MYNETD_BIN="${6:-}"

if [ -z "$PKG_KIND" ] || [ -z "$SDK_VER" ] || [ -z "$TARGET" ] || [ -z "$OUT_DIR" ]; then
  echo "用法: $0 <luci|agent> <23.05.6|24.10.8|25.12.6> <x86-64|armsr-armv8> <out_dir> [mynet_bin mynetd_bin]" >&2
  exit 1
fi

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
SDK_ROOT="${SDK_ROOT:-/opt/openwrt-sdk}"
SDK_DIR="$SDK_ROOT/$SDK_VER/$TARGET"

[ -d "$SDK_DIR" ] || { echo "✗ 找不到 SDK 目录: $SDK_DIR" >&2; exit 1; }

PKG_NAME="luci-app-mynet"
ENABLE_LUCI=""
ENABLE_AGENT=""
case "$PKG_KIND" in
  luci)
    PKG_NAME="luci-app-mynet"
    ENABLE_LUCI="m"
    ;;
  agent)
    PKG_NAME="mynet-agent"
    ENABLE_AGENT="m"
    [ -f "$MYNET_BIN" ]  || { echo "✗ agent 打包必须提供 mynet 二进制: $MYNET_BIN" >&2; exit 1; }
    [ -f "$MYNETD_BIN" ] || { echo "✗ agent 打包必须提供 mynetd 二进制: $MYNETD_BIN" >&2; exit 1; }
    ;;
  *) echo "✗ 未知包类型: $PKG_KIND（仅支持 luci|agent）" >&2; exit 1 ;;
esac

REL="${MYNET_PKG_RELEASE:-$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)}"
STAGE="$SDK_DIR/package/mynet-openwrt"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -a "$ROOT/Makefile" "$ROOT/htdocs" "$ROOT/root" "$ROOT/scripts" "$ROOT/po" "$ROOT/tools" "$STAGE/"

if [ "$PKG_KIND" = "agent" ]; then
  mkdir -p "$STAGE/files"
  cp -a "$MYNET_BIN"  "$STAGE/files/mynet"
  cp -a "$MYNETD_BIN" "$STAGE/files/mynetd"
  chmod 755 "$STAGE/files/mynet" "$STAGE/files/mynetd"
fi

# 清理同包旧产物，防捞到历史版本（24.10 在 bin/packages，25.12 在 bin/targets/.../packages）
find "$SDK_DIR/bin" -type f \( -name "${PKG_NAME}*.ipk" -o -name "${PKG_NAME}*.apk" \) -delete 2>/dev/null || true

echo "▸ SDK=$SDK_VER/$TARGET PKG=$PKG_NAME MYNET_PKG_RELEASE=$REL"
(
  cd "$SDK_DIR"
  # 直接编译目标包（不触发 package/kernel/linux 全量 kmod 重打包）
  make -C "package/mynet-openwrt" \
    TOPDIR="$SDK_DIR" \
    MYNET_PKG_RELEASE="$REL" \
    "CONFIG_PACKAGE_luci-app-mynet=$ENABLE_LUCI" \
    "CONFIG_PACKAGE_mynet-agent=$ENABLE_AGENT" \
    V=s \
    compile
)

mkdir -p "$OUT_DIR"
FOUND=$(find "$SDK_DIR/bin" -type f \( -name "${PKG_NAME}*.ipk" -o -name "${PKG_NAME}*.apk" \) | sort)
if [ -z "$FOUND" ]; then
  echo "✗ 构建完成但未在 $SDK_DIR/bin 找到 ${PKG_NAME}*.{ipk,apk}" >&2
  exit 1
fi

for f in $FOUND; do
  cp -a "$f" "$OUT_DIR/"
  echo "✓ 产出: $OUT_DIR/$(basename "$f")"
done
