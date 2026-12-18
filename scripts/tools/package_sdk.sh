#!/bin/sh
# package_sdk.sh — 在自托管构建机（192.168.100.20, /opt/openwrt-sdk）上使用 OpenWrt SDK
# 打包 luci-app-mynet / mynet-agent / mynet-gnb / mynet（.ipk / .apk）。
#
# 用法：
#   sh scripts/tools/package_sdk.sh luci  25.12.6 x86-64 /tmp/out
#   sh scripts/tools/package_sdk.sh agent 25.12.6 x86-64 /tmp/out /path/to/mynet /path/to/mynetd
#   sh scripts/tools/package_sdk.sh gnb   25.12.6 x86-64 /tmp/out /path/to/gnb_dir
#   sh scripts/tools/package_sdk.sh meta  25.12.6 x86-64 /tmp/out
#   sh scripts/tools/package_sdk.sh all   25.12.6 x86-64 /tmp/out /path/to/mynet /path/to/mynetd /path/to/gnb_dir
#
# 环境变量：
#   agent/all require V2_PACKAGES_DIR (flat signed archives); updater is extracted from the same bundle.
#   SDK_ROOT          默认 /opt/openwrt-sdk
#   MYNET_PKG_RELEASE 可选，覆盖 Makefile PKG_RELEASE（默认 git 提交计数）
set -eu

PKG_KIND="${1:-}"
SDK_VER="${2:-}"
TARGET="${3:-}"
OUT_DIR="${4:-}"
ARG5="${5:-}"
ARG6="${6:-}"
ARG7="${7:-}"

if [ -z "$PKG_KIND" ] || [ -z "$SDK_VER" ] || [ -z "$TARGET" ] || [ -z "$OUT_DIR" ]; then
  echo "用法: $0 <luci|agent|gnb|meta|all> <23.05.6|24.10.8|25.12.6> <x86-64|armsr-armv8> <out_dir> [args...]" >&2
  exit 1
fi

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
SDK_ROOT="${SDK_ROOT:-/opt/openwrt-sdk}"
SDK_DIR="$SDK_ROOT/$SDK_VER/$TARGET"

[ -d "$SDK_DIR" ] || { echo "✗ 找不到 SDK 目录: $SDK_DIR" >&2; exit 1; }

if [ "$PKG_KIND" = "all" ]; then
  MYNET_BIN="$ARG5"
  MYNETD_BIN="$ARG6"
  GNB_DIR="$ARG7"
  [ -f "$MYNET_BIN" ]  || { echo "✗ all 打包必须提供 mynet 二进制: $MYNET_BIN" >&2; exit 1; }
  [ -f "$MYNETD_BIN" ] || { echo "✗ all 打包必须提供 mynetd 二进制: $MYNETD_BIN" >&2; exit 1; }
  [ -d "$GNB_DIR" ]    || { echo "✗ all 打包必须提供 gnb 目录: $GNB_DIR" >&2; exit 1; }
  sh "$0" luci  "$SDK_VER" "$TARGET" "$OUT_DIR"
  sh "$0" agent "$SDK_VER" "$TARGET" "$OUT_DIR" "$MYNET_BIN" "$MYNETD_BIN"
  sh "$0" gnb   "$SDK_VER" "$TARGET" "$OUT_DIR" "$GNB_DIR"
  sh "$0" meta  "$SDK_VER" "$TARGET" "$OUT_DIR"
  exit 0
fi

PKG_NAME=""
ENABLE_LUCI=""
ENABLE_AGENT=""
ENABLE_GNB=""
ENABLE_META=""
MYNET_BIN=""
MYNETD_BIN=""
GNB_DIR=""

case "$PKG_KIND" in
  luci)
    PKG_NAME="luci-app-mynet"
    ENABLE_LUCI="m"
    ;;
  agent)
    PKG_NAME="mynet-agent"
    ENABLE_AGENT="m"
    MYNET_BIN="$ARG5"
    MYNETD_BIN="$ARG6"
    [ -f "$MYNET_BIN" ]  || { echo "✗ agent 打包必须提供 mynet 二进制: $MYNET_BIN" >&2; exit 1; }
    [ -f "$MYNETD_BIN" ] || { echo "✗ agent 打包必须提供 mynetd 二进制: $MYNETD_BIN" >&2; exit 1; }
    ;;
  gnb)
    PKG_NAME="mynet-gnb"
    ENABLE_GNB="m"
    GNB_DIR="$ARG5"
    [ -d "$GNB_DIR" ] || { echo "✗ gnb 打包必须提供 gnb 目录: $GNB_DIR" >&2; exit 1; }
    for b in gnb gnb_ctl gnb_es gnb_crypto; do
      [ -f "$GNB_DIR/$b" ] || { echo "✗ gnb 目录缺二进制: $GNB_DIR/$b" >&2; exit 1; }
    done
    ;;
  meta)
    PKG_NAME="mynet"
    ENABLE_META="m"
    ;;
  *)
    echo "✗ 未知包类型: $PKG_KIND（仅支持 luci|agent|gnb|meta|all）" >&2
    exit 1
    ;;
esac

REL="${MYNET_PKG_RELEASE:-$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)}"
STAGE="$SDK_DIR/package/mynet-openwrt"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -a "$ROOT/Makefile" "$ROOT/versions.mk" "$ROOT/htdocs" "$ROOT/root" "$ROOT/scripts" "$ROOT/po" "$ROOT/tools" "$STAGE/"

if [ "$PKG_KIND" = "agent" ]; then
  mkdir -p "$STAGE/files"
  : "${V2_PACKAGES_DIR:?agent requires signed OpenWrt V2_PACKAGES_DIR}"
  mkdir -p "$STAGE/files/v2-packages"
  for product in mynet-agent mynet-updater gnb; do
    archive="$V2_PACKAGES_DIR/$product.tgz"
    [ -s "$archive" ] && [ -s "$archive.sig" ] || { echo "missing signed $product.tgz" >&2; exit 1; }
    cp "$archive" "$archive.sig" "$STAGE/files/v2-packages/"
  done
  tar -xOf "$V2_PACKAGES_DIR/mynet-updater.tgz" bin/mynet-updater > "$STAGE/files/mynet-updater"
  [ -s "$STAGE/files/mynet-updater" ] || exit 1
  chmod 755 "$STAGE/files/mynet-updater"
  # Package manager writes the archives, then native-apply stages a generation.
  unpacked=0
  for archive in "$STAGE"/files/v2-packages/*.tgz; do
    bytes=$(gzip -dc "$archive" | wc -c)
    unpacked=$((unpacked + bytes))
  done
  # Include the second copy installed as the stable bootstrap.
  staged=$(du --apparent-size -sk "$STAGE/files" | cut -f1)
  bootstrap=$(wc -c < "$STAGE/files/mynet-updater")
  need_kb=$((staged + (unpacked + bootstrap + 1023) / 1024 + 2048))
  printf '\nMYNET_AGENT_REQUIRED_KB:=%s\n' "$need_kb" >> "$STAGE/versions.mk"
  cp -a "$MYNET_BIN"  "$STAGE/files/mynet"
  cp -a "$MYNETD_BIN" "$STAGE/files/mynetd"
  chmod 755 "$STAGE/files/mynet" "$STAGE/files/mynetd"
elif [ "$PKG_KIND" = "gnb" ]; then
  mkdir -p "$STAGE/files"
  for b in gnb gnb_ctl gnb_es gnb_crypto; do
    cp -a "$GNB_DIR/$b" "$STAGE/files/$b"
    chmod 755 "$STAGE/files/$b"
  done
fi

# 清理同包旧产物，防捞到历史版本（meta 包名 mynet 需避免误删 mynet-agent / mynet-gnb）
if [ "$PKG_KIND" = "meta" ]; then
  find "$SDK_DIR/bin" -type f \( -name "mynet-[0-9]*.ipk" -o -name "mynet-[0-9]*.apk" \) -delete 2>/dev/null || true
else
  find "$SDK_DIR/bin" -type f \( -name "${PKG_NAME}*.ipk" -o -name "${PKG_NAME}*.apk" \) -delete 2>/dev/null || true
fi

echo "▸ SDK=$SDK_VER/$TARGET PKG=$PKG_NAME MYNET_PKG_RELEASE=$REL"
(
  cd "$SDK_DIR"
  make -C "package/mynet-openwrt" \
    TOPDIR="$SDK_DIR" \
    MYNET_PKG_RELEASE="$REL" \
    "CONFIG_PACKAGE_luci-app-mynet=$ENABLE_LUCI" \
    "CONFIG_PACKAGE_mynet-agent=$ENABLE_AGENT" \
    "CONFIG_PACKAGE_mynet-gnb=$ENABLE_GNB" \
    "CONFIG_PACKAGE_mynet=$ENABLE_META" \
    V=s \
    compile
)

mkdir -p "$OUT_DIR"
if [ "$PKG_KIND" = "meta" ]; then
  FOUND=$(find "$SDK_DIR/bin" -type f \( -name "mynet-[0-9]*.ipk" -o -name "mynet-[0-9]*.apk" \) | sort)
else
  FOUND=$(find "$SDK_DIR/bin" -type f \( -name "${PKG_NAME}*.ipk" -o -name "${PKG_NAME}*.apk" \) | sort)
fi
if [ -z "$FOUND" ]; then
  echo "✗ 构建完成但未在 $SDK_DIR/bin 找到 ${PKG_NAME}*.{ipk,apk}" >&2
  exit 1
fi

for f in $FOUND; do
  cp -a "$f" "$OUT_DIR/"
  echo "✓ 产出: $OUT_DIR/$(basename "$f")"
done
