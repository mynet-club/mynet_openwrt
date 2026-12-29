# mynet_openwrt 独立发版版本锁（单一事实源）
#
# OpenWrt 保持独立发版，不并入 mynet_desktop 协同发版链路。
# 商业版仅交付架构相关的 luci-app-mynet，V2 组件独立版本和升级。
# 旧原生分包和元包只用于历史兼容测试。
#
# 注意：PKG_VERSION 必须符合 opkg/apk 规范（勿含连字符 '-'，避免与 PKG_RELEASE 分隔符冲突）。

MYNET_LUCI_VERSION:=2.2.3
MYNET_AGENT_VERSION:=0.5.1
MYNET_AGENT_REF:=1572302b43605280b23eef8dfafe009457eb8aee
# V2 manifest version and native package versions have different syntax.
MYNET_GNB_CHECKOUT:=98ec5d73b58b91dcd6e3f369773c6385ce193d6f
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
