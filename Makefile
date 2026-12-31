include $(TOPDIR)/rules.mk
include $(CURDIR)/versions.mk

# 禁止 OpenWrt SDK rstrip.sh 对预构建 Go/musl 二进制执行 sstrip -z：
# sstrip -z 会截断 ELF section header table / .shstrtab，导致 Go debug/buildinfo
# 读取失败（unrecognized file format），破坏自检与升级识别。Go 二进制已在编译期通过
# -ldflags "-s -w" 去除符号表。
RSTRIP:=:

PKG_NAME:=luci-app-mynet
PKG_VERSION:=$(MYNET_LUCI_VERSION)
# opkg/apk 判「是不是升级」用的是 version-release。
# 历史旧构建曾产出 r420；新构建默认由打包脚本传入 UTC 单调序号（YYMMDDHH），
# 未传入时保底为 MYNET_PKG_RELEASE_MIN（1000），避免跨仓/浅克隆导致版本倒退。
PKG_RELEASE:=$(if $(MYNET_PKG_RELEASE),$(MYNET_PKG_RELEASE),$(MYNET_PKG_RELEASE_MIN))

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)

include $(INCLUDE_DIR)/package.mk

# 默认模块（装 luci-app-mynet 时一起补齐）：
#  - 基础：kmod-tun（TUN 设备）、curl + ca-bundle（HTTPS 访问 CTL）、
#          ip-full / nftables-json（apply 的 ip rule / nft JSON）、jsonfilter（postinst 读 gateways）
#  - 其它：libopenssl3（UTC 动态链接 openssl3，校验使用系统 sha256sum）
#  - 不强依赖非官方源主题（如 luci-theme-argon）或 bash，避免干净官方固件装不上。
define Package/luci-app-mynet
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for MyNet VPN
  DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-uci +ucode-mod-fs +curl +ca-bundle +kmod-tun +libopenssl3 +jsonfilter +ip-full +nftables-json
  PROVIDES:=mynet-agent mynet
  CONFLICTS:=mynet-agent mynet
endef

define Package/luci-app-mynet/description
  MyNet VPN management interface for OpenWrt (23.05 / 24.10 / 25.12+).
  Pure LuCI JavaScript Views backed by rpcd ucode bridge and mynetd local API.
  Compatible with mynet-agent >= $(MYNET_MIN_AGENT_VERSION) and managed GNB.
endef

# 运维配置必须声明为 conffiles，升级时保留设备侧改动。
define Package/luci-app-mynet/conffiles
/etc/mynet/conf/config.json
endef

define Build/Compile
endef

define Package/luci-app-mynet/install
	$(call Package/mynet-agent/install,$(1))
	# Pin the view and shared module URLs together, including the menu.d targets.
	python3 "$(CURDIR)/tools/stage_luci.py" "$(1)"

	# --- Static CSS ---
	$(INSTALL_DIR) $(1)/www/luci-static/resources/mynet/css
	$(INSTALL_DATA) ./htdocs/luci-static/resources/mynet/css/mynet.css \
		$(1)/www/luci-static/resources/mynet/css/

	# --- Default config ---
	$(INSTALL_DIR) $(1)/etc/mynet/conf
	$(INSTALL_CONF) ./root/etc/mynet/conf/config.json $(1)/etc/mynet/conf/

	# init 不再随包（由 mynet install 从 agent 内嵌模板写出）

	# --- rpcd ucode 桥 → /usr/share/rpcd/ucode/ ---
	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) ./root/usr/share/rpcd/ucode/mynet.uc \
		$(1)/usr/share/rpcd/ucode/mynet.uc

	# --- Proxy IP sources (bundled default lists) ---
	$(INSTALL_DIR) $(1)/etc/mynet/conf/proxy/proxy_sources
	[ -f ./root/etc/mynet/conf/proxy/proxy_sources/interip.txt ] && \
		$(INSTALL_DATA) ./root/etc/mynet/conf/proxy/proxy_sources/interip.txt \
			$(1)/etc/mynet/conf/proxy/proxy_sources/ || true
	[ -f ./root/etc/mynet/conf/proxy/proxy_sources/chinaip.txt ] && \
		$(INSTALL_DATA) ./root/etc/mynet/conf/proxy/proxy_sources/chinaip.txt \
			$(1)/etc/mynet/conf/proxy/proxy_sources/ || true

	# --- GFW list (bundled default) ---
	$(INSTALL_DIR) $(1)/etc/dnsmasq.d
	[ -f ./root/etc/dnsmasq.d/gfwlist.conf ] && \
		$(INSTALL_DATA) ./root/etc/dnsmasq.d/gfwlist.conf \
			$(1)/etc/dnsmasq.d/ || true

	# --- Runtime scripts: tools (optional diagnostics) ---
	$(INSTALL_DIR) $(1)/etc/mynet/scripts/tools
	$(INSTALL_BIN) ./scripts/tools/check_openwrt_masq.uc $(1)/etc/mynet/scripts/tools/
	$(INSTALL_BIN) ./scripts/tools/verify_gnb_es_orphan.uc $(1)/etc/mynet/scripts/tools/
	$(INSTALL_BIN) ./scripts/tools/diagnose_network.sh $(1)/etc/mynet/scripts/tools/
	$(INSTALL_BIN) ./scripts/tools/optimize_gnb_conntrack.uc $(1)/etc/mynet/scripts/tools/

	# --- curl TLS fix helper ---
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./root/usr/sbin/mynet-fix-curl $(1)/usr/sbin/

	# --- Deploy firewall.mynet + firewall.mynet.uc 到 scripts/（平台防火墙正本；init 调它）---
	$(INSTALL_DIR) $(1)/etc/mynet/scripts
	$(INSTALL_BIN) ./scripts/runtime/firewall.mynet \
		$(1)/etc/mynet/scripts/
	$(INSTALL_BIN) ./scripts/runtime/firewall.mynet.uc \
		$(1)/etc/mynet/scripts/

	# --- Runtime directories (empty, needed at runtime) ---
	$(INSTALL_DIR) $(1)/etc/mynet/logs
	$(INSTALL_DIR) $(1)/etc/mynet/driver/gnb

	# --- LuCI navigation cache invalidation ---
	$(INSTALL_DIR) $(1)/usr/share/ucitrack $(1)/usr/libexec
	$(INSTALL_DATA) ./root/usr/share/ucitrack/luci-app-mynet.json $(1)/usr/share/ucitrack/
	$(INSTALL_BIN) ./root/usr/libexec/mynet-luci-index $(1)/usr/libexec/

	# --- rpcd ACL ---
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-mynet.json \
		$(1)/usr/share/rpcd/acl.d/

	# --- i18n translations ---
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	for pofile in $(CURDIR)/po/*/mynet.po; do \
		[ -f "$$$$pofile" ] || continue; \
		lang=$$$$(echo "$$$$pofile" | sed 's|.*/po/||;s|/.*||'); \
		python3 $(CURDIR)/tools/po2lmo.py "$$$$pofile" \
			$(1)/usr/lib/lua/luci/i18n/mynet.$$$$lang.lmo; \
	done
endef

define MyNetLuCIRefresh
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -rf /etc/mynet/scripts/_src
# 清理旧版 Lua LuCI (mynet_lua 2.1.x) 残留文件，避免重复菜单与旧登录页劫持入口（保留新包自带的 i18n/*.lmo）
rm -rf /usr/lib/lua/luci/controller/mynet.lua /usr/lib/lua/luci/controller/._mynet.lua \
       /usr/lib/lua/luci/model/mynet /usr/lib/lua/luci/model/._mynet \
       /usr/lib/lua/luci/model/cbi/mynet /usr/lib/lua/luci/model/cbi/mynet.lua \
       /usr/lib/lua/luci/view/mynet /usr/lib/lua/luci/view/._mynet \
       /usr/lib/lua/luci/i18n/._mynet*.lmo
if ! uci -q get luci.mynet_nav >/dev/null 2>&1; then
	uci -q batch <<-EOF
		set luci.mynet_nav=mynet_nav
		set luci.mynet_nav.proxy='1'
		set luci.mynet_nav.utc='1'
		set luci.mynet_nav.monitor='1'
		commit luci
	EOF
fi
[ ! -x /etc/init.d/ucitrack ] || /etc/init.d/ucitrack reload
rm -rf /tmp/luci-*
touch -c /www/luci-static/resources/view/mynet/*.js /www/luci-static/resources/mynet/*.js 2>/dev/null || true
/etc/init.d/rpcd restart 2>/dev/null || true
[ -x /etc/init.d/uhttpd ] && /etc/init.d/uhttpd restart 2>/dev/null || true
exit 0
endef

define MyNetLuCICleanup
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -f /etc/crontabs/root ]; then
    sed -i '/mynet-heartbeat/d' /etc/crontabs/root
    /etc/init.d/cron reload 2>/dev/null || true
fi
exit 0
endef

define Package/luci-app-mynet/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ ! -x /etc/init.d/ucitrack ] || /etc/init.d/ucitrack reload
exit 0
endef



# ── E-5：mynet_agent OpenWrt 产物（瘦构建 mynetd，无 embed WebUI）──
define Package/mynet-agent
  SECTION:=net
  CATEGORY:=Network
  TITLE:=MyNet agent (mynetd transport-only)
  DEPENDS:=+libc
  VERSION:=$(MYNET_AGENT_VERSION)-r$(PKG_RELEASE)
  # ⚠️ 不设 PKGARCH:=all。本包装的是编译产物 mynetd，架构相关。
endef

define Package/mynet-agent/description
  mynetd 纯通信层（心跳/WS/命令分派）+ mynet L6 执行器（唯一配置与路由写入者）。
  全平台统一走 Go mynet 执行器，零 Lua 依赖。
  Upstream ref: mynet_agent@$(MYNET_AGENT_REF). Includes managed V2 GNB.
endef

define Package/mynet-agent/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/usr/share/mynet
	@if [ ! -f ./files/mynetd ]; then \
		echo "ERROR: 缺 ./files/mynetd —— mynet-agent 包必须带二进制，拒绝产出空壳包。" >&2; \
		echo "       补法：把目标架构的 mynetd 放到 ./files/mynetd" >&2; \
		echo "       来源：mynet_agent 的 make dist 产物（GOOS=linux）" >&2; \
		echo "       ⚠️ 注意 Go 的 mipsle 在 OpenWrt/ctl 侧叫 mipsel" >&2; \
		exit 1; \
	fi
	@if [ ! -f ./files/mynet ]; then \
		echo "ERROR: 缺 ./files/mynet —— 路由唯一写入者是 mynet apply，拒绝产出空壳包。" >&2; \
		echo "       补法：把目标架构的 mynet 放到 ./files/mynet（与 mynetd 同一 dist）" >&2; \
		exit 1; \
	fi
	@if [ ! -f ./files/mynet-updater ]; then \
		echo "ERROR: 缺 ./files/mynet-updater —— v2 升级执行器必须随包部署到 /usr/share/mynet/mynet-updater，拒绝产出空壳包。" >&2; \
		echo "       补法：把目标架构的 mynet-updater 放到 ./files/mynet-updater" >&2; \
		exit 1; \
	fi
	ln -sf ../lib/mynet/bin/mynetd $(1)/usr/sbin/mynetd
	ln -sf ../lib/mynet/bin/mynet $(1)/usr/sbin/mynet
	$(INSTALL_BIN) ./scripts/tools/managed-gnb-links.sh $(1)/usr/share/mynet/managed-gnb-links
	$(INSTALL_BIN) ./files/mynet-updater $(1)/usr/share/mynet/mynet-updater
	@python3 ./scripts/tools/check_friend_lan.py --bundle ./files/v2-packages
	@for p in mynet-agent mynet-updater gnb utc-client; do test -s ./files/v2-packages/$$$$p.tgz && test -s ./files/v2-packages/$$$$p.tgz.sig || exit 1; done
	$(INSTALL_DIR) $(1)/usr/share/mynet/v2-packages
	$(INSTALL_DATA) ./files/v2-packages/* $(1)/usr/share/mynet/v2-packages/
endef

define Package/mynet-agent/preinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
PKG_OWNER="opkg"
command -v apk >/dev/null 2>&1 && PKG_OWNER="apk"
RECEIPT="/usr/lib/mynet/receipt.json"
if [ -f "$$RECEIPT" ] && grep -q '"owner"[[:space:]]*:[[:space:]]*"standalone-tgz"' "$$RECEIPT" 2>/dev/null; then
	echo "ERROR: /usr/lib/mynet is owned by standalone-tgz; refusing $$PKG_OWNER install before stopping services or overwriting /usr/sbin" >&2
	exit 1
fi
need="$(MYNET_AGENT_REQUIRED_KB)"
if [ -n "$$need" ]; then
	avail=$$(df -Pk /usr/lib | awk 'END {print $$4}')
	if [ "$${avail:-0}" -lt "$$need" ]; then
		echo "mynet-agent: insufficient space ($$avail KiB free, $$need KiB required)" >&2
		exit 1
	fi
fi
exit 0
endef

define Package/mynet-agent/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
modprobe tun 2>/dev/null || true
PKG_OWNER="opkg"
command -v apk >/dev/null 2>&1 && PKG_OWNER="apk"
INSTALL_ROOT="/usr/lib/mynet"
RECEIPT="$$INSTALL_ROOT/receipt.json"
if [ -f "$$RECEIPT" ] && grep -q '"owner"[[:space:]]*:[[:space:]]*"standalone-tgz"' "$$RECEIPT" 2>/dev/null; then
	echo "WARNING: $$INSTALL_ROOT is owned by standalone-tgz; refusing silent overwrite by $$PKG_OWNER" >&2
	exit 1
fi
mkdir -p "$$INSTALL_ROOT/bin"
if [ ! -f "$$RECEIPT" ]; then
	printf '{"schema":2,"install_mode":"openwrt","owner":"%s"}\n' "$$PKG_OWNER" > "$$RECEIPT"
elif grep -q '"owner"[[:space:]]*:[[:space:]]*"opkg"' "$$RECEIPT" 2>/dev/null && [ "$$PKG_OWNER" = "apk" ]; then
	sed -i 's/"owner"[[:space:]]*:[[:space:]]*"opkg"/"owner":"apk"/' "$$RECEIPT" 2>/dev/null || true
fi
# A replaced split Agent runs its prerm before this postinst, removing
# both init scripts. Recover only an existing managed, configured GNB node.
restore_gnb=0
if [ -s "$$INSTALL_ROOT/active" ] && [ ! -e /etc/init.d/mynet ] && [ ! -e /etc/init.d/mynetd ] && [ -s /etc/mynet/conf/mode.json ]; then
	form=$$(jsonfilter -i /etc/mynet/conf/mode.json -e '@.mode')
	node=$$(jsonfilter -i /etc/mynet/conf/mode.json -e '@.active.node_id')
	case "$$form" in
		local|online)
			case "$$node" in
				""|.|..|*[!A-Za-z0-9_.-]*) ;;
				*) if [ -s "/etc/mynet/conf/$$form/$$node/node.conf" ]; then restore_gnb=1; fi ;;
			esac ;;
	esac
fi
V2_BUNDLE_DIR="/usr/share/mynet/v2-packages"
UPDATER="/usr/share/mynet/mynet-updater"
if [ -d "$$V2_BUNDLE_DIR" ] && ls "$$V2_BUNDLE_DIR"/*.tgz >/dev/null 2>&1; then
	if [ ! -x "$$UPDATER" ]; then
		echo "ERROR: missing $$UPDATER for v2 generation initialization" >&2
		exit 1
	fi
	/usr/share/mynet/managed-gnb-links check || exit 1
	# Seed GNB once. Reinstalling the host must preserve an independent upgrade or rollback.
	products="mynet-agent mynet-updater"
	if [ ! -f "$$INSTALL_ROOT/active" ]; then
		products="$$products gnb"
	elif [ ! -x "$$INSTALL_ROOT/current/bin/gnb" ]; then
		echo "broken active GNB generation" >&2
		exit 1
	fi
	if [ -x "$$INSTALL_ROOT/current/bin/utcd" ] || { [ ! -x /etc/init.d/utcd ] && [ ! -x /etc/init.d/utc-edge ]; }; then
		products="$$products utc-client"
	fi
	core=$$(mktemp -d /tmp/mynet-core.XXXXXXXX) || exit 1
	trap 'rm -rf "$$core"' EXIT
	for product in $$products; do
		cp "$$V2_BUNDLE_DIR/$$product.tgz" "$$core/" || exit 1
		cp "$$V2_BUNDLE_DIR/$$product.tgz.sig" "$$core/" || exit 1
	done
	V2_BUNDLE_DIR="$$core"
	MYNET_HOME=/etc/mynet MYNET_OPENWRT=1 MYNET_OPENWRT_OWNER="$$PKG_OWNER" "$$UPDATER" --root "$$INSTALL_ROOT" native-apply \
		--from-dir "$$V2_BUNDLE_DIR" \
		--edition mynet-openwrt \
		--install-mode openwrt \
		--owner "$$PKG_OWNER" \
		--native-version "$(MYNET_AGENT_VERSION)" \
		--key "openwrt-$$PKG_OWNER-$(MYNET_AGENT_VERSION)-r$(PKG_RELEASE)" || exit 1
	/usr/share/mynet/managed-gnb-links adopt || exit 1
elif [ -x "$$UPDATER" ] && [ -f "$$INSTALL_ROOT/transaction.json" ]; then
	MYNET_OPENWRT=1 "$$UPDATER" --root "$$INSTALL_ROOT" recover --boot >/dev/null 2>&1 || true
fi
GW="$${MYNET_GATEWAYS:-wss://gw.mynet.club/v1/node/connect}"
if [ -s /etc/mynet/conf/gateways.json ] && [ -z "$${MYNET_GATEWAYS:-}" ]; then
	SAVED_GW=$$(jsonfilter -i /etc/mynet/conf/gateways.json -e '@[*]') || exit 1
	GW=$$(printf '%s' "$$SAVED_GW" | tr '\n' ',')
fi
MYNET_CLI="/usr/sbin/mynet"
if [ -f "$$INSTALL_ROOT/active" ] && [ -x "$$INSTALL_ROOT/bin/mynet" ]; then
	MYNET_CLI="$$INSTALL_ROOT/bin/mynet"
fi
if [ -x "$$MYNET_CLI" ]; then
	MYNET_INSTALL_ROOT="$$INSTALL_ROOT" "$$MYNET_CLI" install --gateways "$$GW" --prefix /usr --home /etc/mynet || exit 1
else
	echo "缺 $$MYNET_CLI —— 服务未装配" >&2
	exit 1
fi
if [ "$$restore_gnb" = 1 ] && ! /etc/init.d/mynet running >/dev/null 2>&1; then
	/etc/init.d/mynet start || exit 1
	attempt=0
	until /etc/init.d/mynet running >/dev/null 2>&1; do
		attempt=$$((attempt+1))
		[ "$$attempt" -lt 15 ] || { echo "GNB failed to resume after split migration" >&2; exit 1; }
		sleep 1
	done
fi
if [ -f /etc/crontabs/root ]; then
	sed -i '/mynet-heartbeat/d' /etc/crontabs/root
	/etc/init.d/cron reload 2>/dev/null || true
fi
exit 0
endef

define Package/mynet-agent/prerm
#!/bin/sh
[ "$${PKG_UPGRADE:-0}" = 1 ] && exit 0
[ "$$1" = upgrade ] && exit 0
[ -n "$${IPKG_INSTROOT}" ] && exit 0
RECEIPT="/usr/lib/mynet/receipt.json"
if [ -f "$$RECEIPT" ] && grep -q '"owner"[[:space:]]*:[[:space:]]*"standalone-tgz"' "$$RECEIPT" 2>/dev/null; then
	echo "NOTE: /usr/lib/mynet is owned by standalone-tgz; leaving self-managed payload untouched" >&2
	exit 0
fi
[ -x /usr/sbin/mynet ] && /usr/sbin/mynet uninstall --home /etc/mynet --keep-bin 2>/dev/null || true
exit 0
endef

# The commercial installer owns both the UI and the signed bootstrap.
define Package/luci-app-mynet/preinst
$(Package/mynet-agent/preinst)
endef

define Package/luci-app-mynet/postinst
#!/bin/sh
(
$(Package/mynet-agent/postinst)
) || exit 1
$(MyNetLuCIRefresh)
endef

define Package/luci-app-mynet/prerm
#!/bin/sh
(
$(Package/mynet-agent/prerm)
) || exit 1
$(MyNetLuCICleanup)
endef

$(eval $(call BuildPackage,luci-app-mynet))
ifneq ($(CONFIG_USE_APK),y)
MYNET_CONTROL:=$(Package/luci-app-mynet/CONTROL)
define Package/luci-app-mynet/CONTROL
$(MYNET_CONTROL)
Replaces: mynet-agent, mynet
endef
endif

$(eval $(call BuildPackage,mynet-agent))

# ── mynet-gnb：GNB 数据面四件套（可独立安装/升级）──
define Package/mynet-gnb
  SECTION:=net
  CATEGORY:=Network
  TITLE:=MyNet GNB data plane suite
  DEPENDS:=+libc
  VERSION:=$(MYNET_GNB_NATIVE_VERSION)-r$(PKG_RELEASE)
  # ⚠️ 不设 PKGARCH:=all。本包装的是 musl 编译产物，架构相关。
endef

define Package/mynet-gnb/description
  MyNet GNB P2P VPN data plane binaries (gnb, gnb_ctl, gnb_es, gnb_crypto).
  Installed under /etc/mynet/driver/gnb/bin/ for independent upgrades.
  Upstream ref: mynet_gnb@$(MYNET_GNB_REF). Recommended: mynet-agent >= $(MYNET_MIN_AGENT_VERSION).
endef

# Package replacement is only safe after procd and the old hook helpers stop.
# Never stop processes from an opkg script. Offline image assembly has no node.
define MyNetGNBStopped
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ ! -f /usr/lib/mynet/active ] || exit 1
[ -r /proc/self/status ] || exit 1
for proc in /proc/[0-9]*; do
	exe=$$(readlink "$$proc/exe" 2>/dev/null) || continue
	exe=$${exe% (deleted)}
	case "$${exe%/*}" in
		/etc/mynet/driver/gnb/bin|/usr/bin|/usr/lib/mynet/bin) ;;
		*) continue ;;
	esac
	case "$${exe##*/}" in
		gnb|gnb_es|gnb_ctl|gnb_crypto)
			echo "mynet-gnb: stop the active suite before changing packages ($$exe pid=$${proc##*/})" >&2
			exit 1 ;;
	esac
done
exit 0
endef

define Package/mynet-gnb/preinst
$(MyNetGNBStopped)
endef

define Package/mynet-gnb/prerm
$(MyNetGNBStopped)
endef

define Package/mynet-gnb/install
	$(INSTALL_DIR) $(1)/etc/mynet/driver/gnb/bin
	@if [ ! -f ./files/gnb ] || [ ! -f ./files/gnb_ctl ] || [ ! -f ./files/gnb_es ] || [ ! -f ./files/gnb_crypto ]; then \
		echo "ERROR: 缺 ./files/{gnb,gnb_ctl,gnb_es,gnb_crypto} —— mynet-gnb 包必须带四件套二进制，拒绝产出空壳包。" >&2; \
		exit 1; \
	fi
	$(INSTALL_BIN) ./files/gnb $(1)/etc/mynet/driver/gnb/bin/gnb
	$(INSTALL_BIN) ./files/gnb_ctl $(1)/etc/mynet/driver/gnb/bin/gnb_ctl
	$(INSTALL_BIN) ./files/gnb_es $(1)/etc/mynet/driver/gnb/bin/gnb_es
	$(INSTALL_BIN) ./files/gnb_crypto $(1)/etc/mynet/driver/gnb/bin/gnb_crypto
	cd $(1)/etc/mynet/driver/gnb/bin && sha256sum gnb gnb_ctl gnb_es gnb_crypto > ../suite.sha256
endef

$(eval $(call BuildPackage,mynet-gnb))

# ── mynet：聚合元包（一键装齐全套；不锁定子包等值版本，允许后续单包独立升级）──
define Package/mynet
  SECTION:=net
  CATEGORY:=Network
  TITLE:=MyNet VPN complete OpenWrt suite (meta-package)
  DEPENDS:=+mynet-agent +luci-app-mynet
  PKGARCH:=all
  VERSION:=$(MYNET_META_VERSION)-r$(PKG_RELEASE)
endef

define Package/mynet/description
  Meta-package installing mynet-agent (managed V2 GNB) and luci-app-mynet together.
  Sub-packages can still be upgraded independently after installation.
  Validated refs: agent@$(MYNET_AGENT_REF) ($(MYNET_AGENT_VERSION)), gnb@$(MYNET_GNB_REF) ($(MYNET_GNB_VERSION)), luci ($(MYNET_LUCI_VERSION)).
endef

define Package/mynet/install
	$(INSTALL_DIR) $(1)/usr/share/mynet
	printf '{\n  "bundle_version": "%s",\n  "luci_version": "%s",\n  "agent_version": "%s",\n  "agent_ref": "%s",\n  "gnb_version": "%s",\n  "gnb_ref": "%s",\n  "min_agent_version": "%s",\n  "min_gnb_version": "%s"\n}\n' \
		"$(MYNET_META_VERSION)" "$(MYNET_LUCI_VERSION)" \
		"$(MYNET_AGENT_VERSION)" "$(MYNET_AGENT_REF)" \
		"$(MYNET_GNB_VERSION)" "$(MYNET_GNB_REF)" \
		"$(MYNET_MIN_AGENT_VERSION)" "$(MYNET_MIN_GNB_VERSION)" \
		> $(1)/usr/share/mynet/openwrt-bundle.json
endef

$(eval $(call BuildPackage,mynet))
