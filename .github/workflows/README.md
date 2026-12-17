# 本仓不产出 ipk（出包 SSOT 在 mynet_agent）

**OpenWrt Agent 和 LuCI 的构建与发布只有一个来源**：`mynet_agent/.github/workflows/build_openwrt.yml`
（官方 SDK 24.10.8 编 `.ipk` + SDK 25.12.6 编 `.apk`，产出 `luci-app-mynet` + `mynet-agent`，矩阵 x86/64 · armsr/armv8）。

桌面版标签不会触发这条独立流水线；支持 `v*` 与 `openwrt-v*` 标签。Agent 正式标签走 Stable，RC 和 Beta 标签走 Beta，开发快照走 Dev。
CTL 中对应的产品为 `mynet-cli` 和 `luci`（通用架构 all），同一版本下 `.ipk`（`kind=installer`）与 `.apk`（`kind=apk`）共存。
GNB 独立交付（`mynet_gnb/.github/workflows/build_openwrt.yml`，覆盖 23.05 / 24.10 / 25.12 全架构）。新设备还需要对应架构的原生 GNB 包，已有完整 GNB 四件套的设备可复用。

## 为什么这里删掉了 `release.yml`

原先本仓有一个**手搓 BSD-ar ipk** 的 workflow（`softprops/action-gh-release`）。它：
- 把 `scripts/runtime/rc.mynet` 装成 `/etc/init.d/mynet` —— 与「init 单一来源 = `mynet install` 写内嵌模板」冲突（O1）；
- 装 `mynet-heartbeat` cron 脚本 —— 属 O0 §F13 已下架的独立心跳；
- **不装** rpcd ucode 桥 `mynet.uc` —— 产出的包缺 O2 管理桥；
- 且该仓无 tag，此 workflow **从未实际跑过**。

两套出包路径 = 漂移（O6 禁：空包、私有仓浮动 HEAD、复制树）。故退役，出包一律走 SDK 路径。

## 本仓的职责

LuCI 壳（`luasrc/`、`htdocs/`）+ rpcd 桥（`luasrc/usr/lib/rpcd/ucode/mynet.uc`）+ 包定义（`Makefile`）。
`Makefile` 供 SDK 的 `package/<pkg>/compile` 调用；文件清单与安装语义以其为准。
