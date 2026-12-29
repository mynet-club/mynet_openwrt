# mynet_openwrt 独立发版版本锁（单一事实源）
#
# OpenWrt 保持独立发版，不并入 mynet_desktop 协同发版链路。
# 商业版仅交付架构相关的 luci-app-mynet，V2 组件独立版本和升级。
# 旧原生分包和元包只用于历史兼容测试。
#
# 注意：PKG_VERSION 必须符合 opkg/apk 规范（勿含连字符 '-'，避免与 PKG_RELEASE 分隔符冲突）。

MYNET_LUCI_VERSION:=2.2.3
MYNET_AGENT_VERSION:=0.5.1
# Embedded V2 component versions are independent from native package revisions.
MYNET_AGENT_V2_VERSION:=0.5.1-rc.24
MYNET_UPDATER_VERSION:=1.1.7
MYNET_UTC_VERSION:=1.3.0-rc.18
MYNET_AGENT_REF:=299922dba72a69236b624cd3457d015d4673449d
MYNET_UTC_REF:=513787e5c789ad05146720a9d6c29961645a38fa
# V2 manifest version and native package versions have different syntax.
MYNET_GNB_CHECKOUT:=2387623811c3d2da4eed0efe5975e3eb137075b9
MYNET_GNB_VERSION:=1.7.1-beta
MYNET_GNB_REF:=15a19be5b72f9a285fe587348d451ee48fc726a8
MYNET_GNB_NATIVE_VERSION:=$(if $(filter y,$(CONFIG_USE_APK)),1.7.1_beta,1.7.1~beta)
MYNET_META_VERSION:=2.2.2

# 兼容声明（用于包描述与人工/运维核对；不通过等值锁卡死单包升级）
MYNET_MIN_AGENT_VERSION:=0.5.0
MYNET_MIN_GNB_VERSION:=1.6.8

# 原生包 PKG_RELEASE 下限：历史旧链路曾按 mynet_agent 提交数生成 r420，
# 新链路默认采用 UTC 单调序号（YYMMDDHH，如 26121809）且强制 >= 1000，
# 避免浅克隆或跨仓切换导致 opkg/apk 判定版本倒退。
MYNET_PKG_RELEASE_MIN:=1000
