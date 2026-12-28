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
#   MYNET_PKG_RELEASE 可选，覆盖 Makefile PKG_RELEASE（默认 UTC YYMMDDHH 单调正整数，强制 >= 1000）
set -eu

PKG_KIND="${1:-}"
SDK_VER="${2:-}"
TARGET="${3:-}"
OUT_DIR="${4:-}"
ARG5="${5:-}"
ARG6="${6:-}"
ARG7="${7:-}"

if [ -z "$PKG_KIND" ] || [ -z "$SDK_VER" ] || [ -z "$TARGET" ] || [ -z "$OUT_DIR" ]; then
  echo "用法: $0 <luci|agent|gnb|meta|all> <23.05.6|24.10.8|25.12.6> <target-subtarget> <out_dir> [args...]" >&2
  echo "示例 target: x86-64, armsr-armv8, qualcommax-ipq60xx, bcm27xx-bcm2711, ramips-mt7621, ath79-generic" >&2
  exit 1
fi

verify_go_elf() {
  bin_path="$1"
  label="$2"
  [ -f "$bin_path" ] || { echo "✗ 缺少 ELF 校验目标 ($label): $bin_path" >&2; exit 1; }
  if command -v readelf >/dev/null 2>&1; then
    if ! readelf -S "$bin_path" >/dev/null 2>&1; then
      echo "✗ ELF section header 损坏（疑似被 sstrip 截断）($label): $bin_path" >&2
      exit 1
    fi
  fi
  if command -v go >/dev/null 2>&1; then
    if ! go version -m "$bin_path" >/dev/null 2>&1; then
      echo "✗ Go buildinfo 不可读（debug/buildinfo 校验失败）($label): $bin_path" >&2
      exit 1
    fi
  fi
}

verify_packaged_agent_elf() {
  pkg_file="$1"
  tmp_chk=$(mktemp -d "${TMPDIR:-/tmp}/mynet-elf-chk.XXXXXX")
  case "$pkg_file" in
    *.ipk)
      if tar -xzf "$pkg_file" -C "$tmp_chk" ./data.tar.gz 2>/dev/null || tar -xzf "$pkg_file" -C "$tmp_chk" data.tar.gz 2>/dev/null; then
        tar -xzf "$tmp_chk/data.tar.gz" -C "$tmp_chk" ./usr/share/mynet/mynet-updater 2>/dev/null \
          || tar -xzf "$tmp_chk/data.tar.gz" -C "$tmp_chk" usr/share/mynet/mynet-updater 2>/dev/null || true
      elif command -v ar >/dev/null 2>&1; then
        (cd "$tmp_chk" && ar x "$pkg_file" data.tar.gz >/dev/null 2>&1) || true
        if [ -f "$tmp_chk/data.tar.gz" ]; then
          tar -xzf "$tmp_chk/data.tar.gz" -C "$tmp_chk" ./usr/share/mynet/mynet-updater 2>/dev/null \
            || tar -xzf "$tmp_chk/data.tar.gz" -C "$tmp_chk" usr/share/mynet/mynet-updater 2>/dev/null || true
        fi
      fi
      ;;
    *.apk)
      tar -xzf "$pkg_file" -C "$tmp_chk" usr/share/mynet/mynet-updater 2>/dev/null \
        || tar -xzf "$pkg_file" -C "$tmp_chk" ./usr/share/mynet/mynet-updater 2>/dev/null || true
      ;;
  esac
  if [ -f "$tmp_chk/usr/share/mynet/mynet-updater" ]; then
    verify_go_elf "$tmp_chk/usr/share/mynet/mynet-updater" "packaged:$(basename "$pkg_file"):mynet-updater"
  fi
  rm -rf "$tmp_chk"
}

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
SDK_ROOT="${SDK_ROOT:-/opt/openwrt-sdk}"
SDK_DIR="$SDK_ROOT/$SDK_VER/$TARGET"

[ -d "$SDK_DIR" ] || { echo "✗ 找不到 SDK 目录: $SDK_DIR" >&2; exit 1; }

# Check the signed package metadata before staging. Signature verification
# remains the responsibility of the existing V2 verifier.
if [ "$PKG_KIND" = "agent" ] || [ "$PKG_KIND" = "all" ]; then
  python3 "$ROOT/scripts/tools/check_gnb_pin.py" "$ROOT/versions.mk" "${V2_PACKAGES_DIR:?missing V2 packages}/gnb.tgz"
fi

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
    # Legacy suites lack markers. Once a cohort is present all roles must agree.
    python3 - "$GNB_DIR" <<'PYTHON'
import pathlib, re, sys
root = pathlib.Path(sys.argv[1])
roles = ("gnb", "gnb_ctl", "gnb_es", "gnb_crypto")
markers = [re.findall(rb"MYNET-GNB/([0-9a-f-]{36})/([a-z_]+)\x00",
                      (root / role).read_bytes()) for role in roles]
if any(markers):
    if (any(len(m) != 1 or m[0][1] != role.encode() for m, role in zip(markers, roles))
            or len({m[0][0] for m in markers}) != 1):
        sys.exit("mynet-gnb: mixed build or wrong CLI role")
PYTHON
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

# 单调 PKG_RELEASE：默认使用 UTC YYMMDDHH + 10分钟槽位（9 位正整数，严格大于历史 r420 与 r26121811，
# 小于 2^31-1 且支持同小时多次发行显式覆盖或分槽，不依赖 git 提交深度）
REL="${MYNET_PKG_RELEASE:-$(date -u +%y%m%d%H)$(($(date -u +%-M) / 10))}"
case "$REL" in
  ''|*[!0-9]*)
    echo "✗ MYNET_PKG_RELEASE 必须为正整数，当前: $REL" >&2
    exit 1
    ;;
esac
if [ "${ALLOW_LOW_PKG_RELEASE:-0}" != "1" ] && [ "$REL" -lt 1000 ]; then
  echo "✗ MYNET_PKG_RELEASE=$REL 小于单调下限 1000（历史旧包曾为 r420），拒绝构建以防 opkg/apk 判定降级" >&2
  exit 1
fi

STAGE="$SDK_DIR/package/mynet-openwrt"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -a "$ROOT/Makefile" "$ROOT/versions.mk" "$ROOT/htdocs" "$ROOT/root" "$ROOT/scripts" "$ROOT/po" "$ROOT/tools" "$STAGE/"

if [ "$PKG_KIND" = "agent" ]; then
  mkdir -p "$STAGE/files"
  : "${V2_PACKAGES_DIR:?agent requires signed OpenWrt V2_PACKAGES_DIR}"
  mkdir -p "$STAGE/files/v2-packages"
  for product in mynet-agent mynet-updater gnb utc-client; do
    archive="$V2_PACKAGES_DIR/$product.tgz"
    [ -s "$archive" ] && [ -s "$archive.sig" ] || { echo "missing signed $product.tgz" >&2; exit 1; }
    cp "$archive" "$archive.sig" "$STAGE/files/v2-packages/"
  done
  tar -xOf "$V2_PACKAGES_DIR/mynet-updater.tgz" bin/mynet-updater > "$STAGE/files/mynet-updater"
  [ -s "$STAGE/files/mynet-updater" ] || exit 1
  chmod 755 "$STAGE/files/mynet-updater"
  # 打包前校验 Go 二进制 ELF 与 buildinfo 完整
  verify_go_elf "$MYNET_BIN" "input:mynet"
  verify_go_elf "$MYNETD_BIN" "input:mynetd"
  verify_go_elf "$STAGE/files/mynet-updater" "input:mynet-updater"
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
  find "$SDK_DIR/bin" -type f \( -name "mynet_[0-9]*.ipk" -o -name "mynet-[0-9]*.ipk" -o -name "mynet-[0-9]*.apk" -o -name "mynet_[0-9]*.apk" \) -delete 2>/dev/null || true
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
  FOUND=$(find "$SDK_DIR/bin" -type f \( -name "mynet_[0-9]*.ipk" -o -name "mynet-[0-9]*.ipk" -o -name "mynet-[0-9]*.apk" -o -name "mynet_[0-9]*.apk" \) | sort)
else
  FOUND=$(find "$SDK_DIR/bin" -type f \( -name "${PKG_NAME}*.ipk" -o -name "${PKG_NAME}*.apk" \) | sort)
fi
if [ -z "$FOUND" ]; then
  echo "✗ 构建完成但未在 $SDK_DIR/bin 找到 ${PKG_NAME}*.{ipk,apk}" >&2
  exit 1
fi

for f in $FOUND; do
  if [ "$PKG_KIND" = "agent" ]; then
    verify_packaged_agent_elf "$f"
  fi
  cp -a "$f" "$OUT_DIR/"
  echo "✓ 产出: $OUT_DIR/$(basename "$f")"
done
