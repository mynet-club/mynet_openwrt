#!/bin/sh
# Verifies OpenWrt Makefile packaging contracts and extracted install scripts:
# 1. Package/mynet-agent/install bundles mynet-updater into /usr/share/mynet/mynet-updater
#    and optional v2-packages into /usr/share/mynet/v2-packages
# 2. Package/mynet-agent/preinst blocks standalone-tgz ownership conflict BEFORE service stop
#    under both opkg and apk environments
# 3. Package/mynet-agent/postinst initializes receipt (opkg / apk), invokes mynet-updater
#    native-apply with --owner/--install-mode when v2-packages exist, and supports opkg->apk upgrade
# 4. Package/luci-app-mynet declares /etc/mynet/conf/config.json as conffile and its postinst
#    restarts rpcd/uhttpd only (never /etc/init.d/mynet or /etc/init.d/mynetd)
set -eu

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MAKEFILE="$REPO_DIR/Makefile"

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

extract_block() {
	awk -v start="define $1" '
		$0 == start { in_block=1; next }
		in_block && $0 == "endef" { exit }
		in_block { print }
	' "$MAKEFILE" | sed 's/\$\$/$/g'
}

# 1. Verify Makefile install rules bundle mynet-updater and conffiles
INSTALL_BLOCK="$(extract_block 'Package/mynet-agent/install')"
echo "$INSTALL_BLOCK" | grep -q './files/mynet-updater' || fail "mynet-agent/install must require ./files/mynet-updater"
echo "$INSTALL_BLOCK" | grep -q '/usr/share/mynet/mynet-updater' || fail "mynet-agent/install must deploy /usr/share/mynet/mynet-updater"
echo "$INSTALL_BLOCK" | grep -q '/usr/share/mynet/v2-packages' || fail "mynet-agent/install must support bundled v2-packages"

CONFFILES_BLOCK="$(extract_block 'Package/luci-app-mynet/conffiles')"
echo "$CONFFILES_BLOCK" | grep -qx '/etc/mynet/conf/config.json' || fail "luci-app-mynet/conffiles must preserve /etc/mynet/conf/config.json"

# 2. Verify LuCI postinst does NOT restart tunnel (/etc/init.d/mynet) or mynetd
LUCI_POSTINST="$(extract_block 'Package/luci-app-mynet/postinst')"
echo "$LUCI_POSTINST" | grep -q '/etc/init.d/rpcd restart' || fail "luci postinst must restart rpcd"
if echo "$LUCI_POSTINST" | grep -Eq '/etc/init\.d/mynet([[:space:]]|$)|/etc/init\.d/mynetd'; then
	fail "luci postinst must NOT restart tunnel or mynetd"
fi

# 3. Syntax check extracted preinst / postinst / prerm scripts with sh -n
TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

for blk in "Package/mynet-agent/preinst" "Package/mynet-agent/postinst" "Package/mynet-agent/prerm" "Package/luci-app-mynet/postinst" "Package/luci-app-mynet/prerm"; do
	OUT="$TMPDIR/$(echo "$blk" | tr '/' '_').sh"
	extract_block "$blk" > "$OUT"
	sh -n "$OUT" || fail "sh -n failed for $blk"
done

# 4. Execute preinst & postinst logic in isolated root substitution for opkg and apk
PREINST="$TMPDIR/Package_mynet-agent_preinst.sh"
POSTINST="$TMPDIR/Package_mynet-agent_postinst.sh"
PRERM="$TMPDIR/Package_mynet-agent_prerm.sh"

run_case() {
	mode="$1" # opkg | apk
	case_dir="$TMPDIR/case_$mode"
	mkdir -p "$case_dir/usr/lib/mynet/bin" "$case_dir/usr/sbin" "$case_dir/usr/share/mynet/v2-packages" "$case_dir/etc/mynet/conf" "$case_dir/fakebin"
	echo '{"keep":"user-config"}' > "$case_dir/etc/mynet/conf/config.json"
	for product in mynet-agent mynet-updater gnb utc-client; do
		touch "$case_dir/usr/share/mynet/v2-packages/$product.tgz" "$case_dir/usr/share/mynet/v2-packages/$product.tgz.sig"
	done

	if [ "$mode" = "apk" ]; then
		printf '#!/bin/sh\nexit 0\n' > "$case_dir/fakebin/apk"
		chmod +x "$case_dir/fakebin/apk"
	fi

	printf '#!/bin/sh\nexit 0\n' > "$case_dir/usr/share/mynet/managed-gnb-links"
	chmod +x "$case_dir/usr/share/mynet/managed-gnb-links"
	mkdir -p "$case_dir/usr/lib/mynet/current/bin"
	cp "$case_dir/usr/share/mynet/managed-gnb-links" "$case_dir/usr/lib/mynet/current/bin/gnb"
	# Mock mynet-updater and mynet CLI to record exact invocations
	cat > "$case_dir/usr/share/mynet/mynet-updater" <<EOF
#!/bin/sh
echo "UPDATER_CALLED owner=\$MYNET_OPENWRT_OWNER args=\$*" >> "$case_dir/calls.log"
echo "gen-v2-init" > "$case_dir/usr/lib/mynet/active"
cat > "$case_dir/usr/lib/mynet/bin/mynet" <<'INNER'
#!/bin/sh
echo "V2_MYNET_CLI_CALLED root=\$MYNET_INSTALL_ROOT args=\$*" >> "$case_dir/calls.log"
INNER
chmod +x "$case_dir/usr/lib/mynet/bin/mynet"
EOF
	chmod +x "$case_dir/usr/share/mynet/mynet-updater"

	cat > "$case_dir/usr/sbin/mynet" <<EOF
#!/bin/sh
echo "NATIVE_MYNET_CLI_CALLED args=\$*" >> "$case_dir/calls.log"
EOF
	chmod +x "$case_dir/usr/sbin/mynet"

	# Rewrite absolute paths to case_dir for sandboxed execution
	sed -e 's/$(MYNET_AGENT_REQUIRED_KB)/1/g' -e "s|/usr/lib/mynet|$case_dir/usr/lib/mynet|g" \
	    -e "s|/usr/share/mynet|$case_dir/usr/share/mynet|g" \
	    -e "s|/usr/sbin/mynet|$case_dir/usr/sbin/mynet|g" \
	    -e "s|/etc/mynet|$case_dir/etc/mynet|g" \
	    -e "s|/etc/crontabs/root|$case_dir/etc/crontabs_root|g" \
	    -e "s|\$(MYNET_AGENT_VERSION)|0.5.0-rc.14|g" \
	    -e "s|\$(PKG_RELEASE)|1|g" "$PREINST" > "$case_dir/preinst.sh"

	sed -e 's/$(MYNET_AGENT_REQUIRED_KB)/1/g' -e "s|/usr/lib/mynet|$case_dir/usr/lib/mynet|g" \
	    -e "s|/usr/share/mynet|$case_dir/usr/share/mynet|g" \
	    -e "s|/usr/sbin/mynet|$case_dir/usr/sbin/mynet|g" \
	    -e "s|/etc/mynet|$case_dir/etc/mynet|g" \
	    -e "s|/etc/crontabs/root|$case_dir/etc/crontabs_root|g" \
	    -e "s|\$(MYNET_AGENT_VERSION)|0.5.0-rc.14|g" \
	    -e "s|\$(PKG_RELEASE)|1|g" "$POSTINST" > "$case_dir/postinst.sh"

	sed -e 's/$(MYNET_AGENT_REQUIRED_KB)/1/g' -e "s|/usr/lib/mynet|$case_dir/usr/lib/mynet|g" \
	    -e "s|/usr/sbin/mynet|$case_dir/usr/sbin/mynet|g" \
	    -e "s|/etc/mynet|$case_dir/etc/mynet|g" "$PRERM" > "$case_dir/prerm.sh"

	# Case A: standalone-tgz conflict MUST fail in preinst BEFORE any service stop
	printf '{"schema":2,"install_mode":"openwrt","owner":"standalone-tgz"}\n' > "$case_dir/usr/lib/mynet/receipt.json"
	if PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/preinst.sh" 2>/dev/null; then
		fail "[$mode] preinst must block standalone-tgz conflict"
	fi
	[ ! -f "$case_dir/calls.log" ] || fail "[$mode] preinst conflict must not invoke any service/CLI command"

	# Case B: prerm must leave standalone-tgz untouched
	PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/prerm.sh" 2>/dev/null || fail "[$mode] prerm should exit 0 without touching standalone-tgz"
	[ ! -f "$case_dir/calls.log" ] || fail "[$mode] prerm must not uninstall standalone-tgz payload"

	# Case C: clean first install initializes receipt, calls mynet-updater native-apply with correct owner, and invokes v2 CLI
	rm -f "$case_dir/usr/lib/mynet/receipt.json"
	printf '%s\n' '#!/bin/sh' 'echo "overlay 1024 1024 0 100% /"' > "$case_dir/fakebin/df"
	chmod +x "$case_dir/fakebin/df"
	if PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/preinst.sh" 2>"$case_dir/space.log"; then
		fail "[$mode] preinst must block insufficient space"
	fi
	grep -q "insufficient space" "$case_dir/space.log" || fail "[$mode] unexpected preinst error"
	[ ! -f "$case_dir/calls.log" ] || fail "[$mode] low space must not stop service"
	rm "$case_dir/fakebin/df"
	PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/preinst.sh" || fail "[$mode] clean preinst failed"
	PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/postinst.sh" || fail "[$mode] clean postinst failed"

	grep -q "\"owner\":\"$mode\"" "$case_dir/usr/lib/mynet/receipt.json" || fail "[$mode] receipt owner mismatch"
	grep -q "UPDATER_CALLED owner=$mode .*native-apply.*--owner $mode" "$case_dir/calls.log" || fail "[$mode] postinst did not invoke mynet-updater native-apply with --owner $mode"
	grep -q "V2_MYNET_CLI_CALLED root=$case_dir/usr/lib/mynet args=install" "$case_dir/calls.log" || fail "[$mode] postinst did not invoke v2 CLI after generation init"
	grep -q '"keep":"user-config"' "$case_dir/etc/mynet/conf/config.json" || fail "[$mode] user config.json was altered"

	# Case D: repeat upgrade succeeds idempotently and preserves user config
	echo '["wss://example.test/one","wss://example.test/two"]' > "$case_dir/etc/mynet/conf/gateways.json"
	cat > "$case_dir/fakebin/jsonfilter" <<'FILTER'
#!/bin/sh
echo wss://example.test/one
echo wss://example.test/two
FILTER
	chmod +x "$case_dir/fakebin/jsonfilter"
	PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/preinst.sh" || fail "[$mode] repeat upgrade preinst failed"
	PATH="$case_dir/fakebin:/usr/bin:/bin" IPKG_INSTROOT="" sh "$case_dir/postinst.sh" || fail "[$mode] repeat upgrade postinst failed"
	grep -q '"keep":"user-config"' "$case_dir/etc/mynet/conf/config.json" || fail "[$mode] repeat upgrade altered user config.json"
	grep -q -- '--gateways wss://example.test/one,wss://example.test/two' "$case_dir/calls.log" || fail "[$mode] repeat upgrade lost gateways"
}

run_case opkg
run_case apk

echo "PASS: OpenWrt v2 packaging lifecycle verified for opkg and apk"
