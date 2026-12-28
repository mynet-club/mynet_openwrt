# mynet_openwrt 独立发版版本锁（单一事实源）
#
# OpenWrt 保持独立发版，不并入 mynet_desktop 协同发版链路。
# 各功能包（luci-app-mynet / mynet-agent / mynet-gnb）拥有各自独立版本号，
# 可在设备上独立安装与升级；元包 mynet 仅用于一键聚合安装。
#
# 注意：PKG_VERSION 必须符合 opkg/apk 规范（勿含连字符 '-'，避免与 PKG_RELEASE 分隔符冲突）。

MYNET_LUCI_VERSION:=2.2.2
MYNET_AGENT_VERSION:=0.5.0
MYNET_AGENT_REF:=2b97d5928a0c5e95494033e28d3f321096866534
# V2 manifest version and native package versions have different syntax.
MYNET_GNB_VERSION:=1.7.0-beta
MYNET_GNB_REF:=c3a7cc7406c556af451de9b1e70c2cd1d4bf961f
MYNET_GNB_NATIVE_VERSION:=$(if $(filter y,$(CONFIG_USE_APK)),1.7.0_beta,1.7.0~beta)
MYNET_META_VERSION:=2.2.2

# 兼容声明（用于包描述与人工/运维核对；不通过等值锁卡死单包升级）
MYNET_MIN_AGENT_VERSION:=0.5.0
MYNET_MIN_GNB_VERSION:=1.6.8

# 原生包 PKG_RELEASE 下限：历史旧链路曾按 mynet_agent 提交数生成 r420，
# 新链路默认采用 UTC 单调序号（YYMMDDHH，如 26121809）且强制 >= 1000，
# 避免浅克隆或跨仓切换导致 opkg/apk 判定版本倒退。
MYNET_PKG_RELEASE_MIN:=1000
