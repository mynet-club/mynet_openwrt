# mynet_openwrt 独立发版版本锁（单一事实源）
#
# OpenWrt 保持独立发版，不并入 mynet_desktop 协同发版链路。
# 各功能包（luci-app-mynet / mynet-agent / mynet-gnb）拥有各自独立版本号，
# 可在设备上独立安装与升级；元包 mynet 仅用于一键聚合安装。
#
# 注意：PKG_VERSION 必须符合 opkg/apk 规范（勿含连字符 '-'，避免与 PKG_RELEASE 分隔符冲突）。

MYNET_LUCI_VERSION:=2.2.0
MYNET_AGENT_VERSION:=0.5.0
MYNET_AGENT_REF:=53523a4
MYNET_GNB_VERSION:=1.6.8
MYNET_GNB_REF:=675d9c2
MYNET_META_VERSION:=2.2.0

# 兼容声明（用于包描述与人工/运维核对；不通过等值锁卡死单包升级）
MYNET_MIN_AGENT_VERSION:=0.5.0
MYNET_MIN_GNB_VERSION:=1.6.8
