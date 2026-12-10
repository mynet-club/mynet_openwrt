include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-mynet
PKG_VERSION:=2.2.0
# opkg/apk 判「是不是升级」用的是 version-release。PKG_RELEASE 固定成 1 时，同一
# 产品版本下的任何重建在包管理器眼里都是「已是最新」。CI 传入本次构建的单调序号
# （git 提交计数：同提交可复现、跨提交递增）覆盖它；没传（本地手编）时退回 1。
PKG_RELEASE:=$(if $(MYNET_PKG_RELEASE),$(MYNET_PKG_RELEASE),1)

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-mynet
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for MyNet VPN
  DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-uci +ucode-mod-fs +curl +kmod-tun
  PKGARCH:=all
endef

define Package/luci-app-mynet/description
  MyNet VPN management interface for OpenWrt (23.05 / 24.10 / 25.12+).
  Pure LuCI JavaScript Views backed by rpcd ucode bridge and mynetd local API.
endef

# 运维配置必须声明为 conffiles，升级时保留设备侧改动。
define Package/luci-app-mynet/conffiles
/etc/mynet/conf/config.json
endef

define Build/Compile
endef

define Package/luci-app-mynet/install
	# --- LuCI JS Views & shared RPC module ---
	$(INSTALL_DIR) $(1)/www/luci-static/resources/mynet
	$(INSTALL_DATA) ./htdocs/luci-static/resources/mynet/rpc.js \
		$(1)/www/luci-static/resources/mynet/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/mynet
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mynet/*.js \
		$(1)/www/luci-static/resources/view/mynet/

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

	# --- LuCI menu.d (ucode-based LuCI JS view registration) ---
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-mynet.json \
		$(1)/usr/share/luci/menu.d/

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

define Package/luci-app-mynet/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -rf /etc/mynet/scripts/_src
rm -rf /tmp/luci-*
touch -c /www/luci-static/resources/view/mynet/*.js /www/luci-static/resources/mynet/*.js 2>/dev/null || true
/etc/init.d/rpcd restart 2>/dev/null || true
exit 0
endef

define Package/luci-app-mynet/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -f /etc/crontabs/root ]; then
    sed -i '/mynet-heartbeat/d' /etc/crontabs/root
    /etc/init.d/cron reload 2>/dev/null || true
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-mynet))

# ── E-5：mynet_agent OpenWrt 产物（瘦构建 mynetd，无 embed WebUI）──
define Package/mynet-agent
  SECTION:=net
  CATEGORY:=Network
  TITLE:=MyNet agent (mynetd transport-only)
  DEPENDS:=+libc
  # ⚠️ 不设 PKGARCH:=all。本包装的是编译产物 mynetd，架构相关。
endef

define Package/mynet-agent/description
  mynetd 纯通信层（心跳/WS/命令分派）+ mynet L6 执行器（唯一配置与路由写入者）。
  全平台统一走 Go mynet 执行器，零 Lua 依赖。
endef

define Package/mynet-agent/install
	$(INSTALL_DIR) $(1)/usr/sbin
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
	$(INSTALL_BIN) ./files/mynetd $(1)/usr/sbin/mynetd
	$(INSTALL_BIN) ./files/mynet $(1)/usr/sbin/mynet
endef

define Package/mynet-agent/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
modprobe tun 2>/dev/null || true
GW="$${MYNET_GATEWAYS:-wss://gw.mynet.club/v1/node/connect}"
if [ -x /usr/sbin/mynet ]; then
	/usr/sbin/mynet install --gateways "$$GW" --prefix /usr --home /etc/mynet || \
		echo "mynet install 失败，请手工执行：mynet install --home /etc/mynet --gateways $$GW" >&2
else
	echo "缺 /usr/sbin/mynet —— 服务未装配" >&2
fi
if [ -f /etc/crontabs/root ]; then
	sed -i '/mynet-heartbeat/d' /etc/crontabs/root
	/etc/init.d/cron reload 2>/dev/null || true
fi
exit 0
endef

define Package/mynet-agent/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ -x /usr/sbin/mynet ] && /usr/sbin/mynet uninstall --home /etc/mynet --keep-bin 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,mynet-agent))
