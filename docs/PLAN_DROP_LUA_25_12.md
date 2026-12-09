# MyNet OpenWrt 全面弃用 Lua + 跟进 25.12 执行方案

> 决策日期：2026-12-09
> 决策结论：**全系列（OpenWrt 23.05 / 24.10 / 25.12）全面弃用 Lua，统一为 `LuCI JS View + rpcd ucode 桥 + mynetd (exec mynet)` 单一架构，不留任何 Lua 兼容包袱。**
> 打包格式按系统代际区分：`23.05 / 24.10` 出 `.ipk`，`25.12+` 出 `.apk`；业务与前端代码 100% 单一事实源。

## 1. 目标架构（零 Lua）

```text
浏览器 (LuCI 同源)
  └─ LuCI JS View (/www/luci-static/resources/view/mynet/*.js)
       └─ POST /ubus (LuCI 会话 + rpcd ACL)
            └─ /usr/share/rpcd/ucode/mynet.uc (白名单方法表，仅调用回环)
                 └─ mynetd localapi (127.0.0.1:8096)
                      └─ exec /usr/sbin/mynet (Go 单一执行器，procd 唯一托管)
```

### 明确清零清单（不保留兼容层）
- **删除**：`mynet_agent/cmd/mynetd/executor_lua.go` 及其 `MYNET_EXECUTOR=lua` 装配分支。
- **删除**：`mynet_openwrt/luasrc/controller/mynet.lua`、`luasrc/model/mynet/*.lua`（12 个模型文件）、`luasrc/view/mynet/*.htm`（13 个模板）、`tests/*_test.lua`、`tests/render_preview.lua`。
- **删除**：`mynet_openwrt/Makefile` 中全部 Lua 依赖（`luci-lib-jsonc`、`ucode-mod-lua`、`luci-lib-base`、`luci-lib-nixio`、`luci-lib-ip`、`liblucihttp-lua`、`libubus-lua`、`luci-lua-runtime`、`luci-compat`）与 `+bash`。
- **保留不变**：procd init 脚本继续保持 shell（不改 ucode）；Go 二进制保持单套 `CGO_ENABLED=0`；UTC 保持 4 件二进制锁死（`utcd`/`utc`/`utc-edge`/`utc-core`）。

## 2. 跨仓改动清单

### 2.1 `mynet_agent`（执行器彻底去 Lua + 25.12 `.apk` 构建）
1. **补齐 Go CLI 残余能力**（原 `executor_lua.go` 未转交 `goNativeInLua` 的 4 项）：
   - `mynet apply`（无 `--active` 时的路由应用与 `--clear`）
   - `mynet metrics --json`
   - `mynet nodes --json`
   - `mynet status --json`
   - `mynet refresh-config --auto` 内部直接同步生成 `/etc/mynet/conf/route.conf`（不再回调 Lua `node.generate_route_conf`）
2. **移除 Lua 执行器**：
   - 删除 `cmd/mynetd/executor_lua.go`，`cmd/mynetd/main.go` 固定走 `execMynet`。
   - `mynet/units/openwrt_mynetd.init` 移除 `MYNET_EXECUTOR=lua`，仅保留 `procd_set_param env MYNET_HOME=__MYNET_HOME__`。
3. **补齐 LuCI 去 Lua 所需的 localapi 端点**（与 `mynet.uc` 对齐）：
   - 已有但未接桥：`POST /api/v1/wizard/login`、`POST /api/v1/wizard/logout`（已在 `mynetd/localapi/wizard.go`）。
   - 需补齐/核对：节点认领（`node claim` 走受控端点或固定 argv）、防火墙/NAT 操作（收口到 `mynet` 平台后端）、基础诊断/preflight（`/api/v1/diagnose` 或合并进 `/api/v1/node-status`）。
   - **已裁定**：Guest 离线模式与配置导入/导出**直接裁撤**，随 Lua 一并删除，不迁入 Go，不留包袱。
4. **自托管构建机（`root@192.168.100.20`）25.12.6 SDK `.apk` 出包**：
   - 构建机 `/opt/openwrt-sdk` 已备齐 `23.05.6`、`24.10.8`、`25.12.6`（`x86-64`、`armsr-armv8` 及预编 `zlib`/`openssl`）。
   - 通过仓内 `mynet_openwrt/scripts/tools/package_sdk.sh` 直接在构建机用 `24.10.8` 出 `.ipk`、`25.12.6` 出 `.apk`（不走 GitHub Actions）。
   - 产物命名对齐 `ctl`：`mynet_agent_openwrt_<arch>_<ver>.{ipk,apk}` 与 `luci_openwrt_all_<ver>.{ipk,apk}`（产品名 `luci`，`lua` 已从 `ctl` 退役）。

### 2.2 `mynet_ctl`（发布面支持 `.apk`）
1. **`app/Domain/Release/Services/ReleaseDomainService.php`**：
   - `parseFilename()` 扩展名白名单新增 `apk`。
   - **唯一键避撞（关键）**：当前 `releases` 表唯一键为 `(product, version, platform, arch, variant, kind)`（见 `database/migrations/2026_10_13_000001_releases_unique_key_include_kind.php`）。若 `.ipk` 与 `.apk` 共用 `kind = 'installer'`，同版本双发必撞键报 500。推荐方案（零 DDL 迁移）：`ARTIFACT_KINDS` 将 `apk` 与 `ipk` 拆分独立 `kind`（如 `apk` / `ipk`，或 `installer_apk` / `installer_ipk`），或在上传时写 `variant = 'apk'`。
   - **产品模型收口**：将 `lua` 演进为 `luci`（或更新描述为 OpenWrt LuCI 插件，保留 `lua` 历史别名供旧设备下载）。
2. **测试更新**：同步更新 `tests/Unit/ReleaseFilenameTest.php` 与 `tests/Unit/ReleaseServiceTest.php`。

### 2.3 `mynet_openwrt`（纯 JS View + rpcd ucode 桥）
1. **菜单与路由（`root/usr/share/luci/menu.d/luci-app-mynet.json`）**：
   - 删除 68 条 `type: "call"`（Lua controller）路由。
   - 改为标准 LuCI JS View 声明（`type: "view"`, `path: "mynet/<page>"`），按实际活跃页面收敛为 4–5 个主入口：`Dashboard`、`Node`、`Operations`、`Plugins`（含 Proxy/UTC）、`Wizard`（未配置时由 Dashboard 引导进入，或独立菜单项）。
2. **rpcd ucode 桥与 ACL**：
   - 现有 `luasrc/usr/lib/rpcd/ucode/mynet.uc` 移至 `root/usr/share/rpcd/ucode/mynet.uc`（彻底脱离 `luasrc/` 目录）。
   - 补齐 `wizard-login` / `wizard-logout` / `node-claim` / `diagnose` / `firewall-op` 等剩余白名单方法，同步更新 `root/usr/share/rpcd/acl.d/luci-app-mynet.json`。
   - 更新三方一致性门禁 `scripts/tools/check_bridge_acl.sh`（去 `bridge.lua`，改为校验 `mynet.uc` ⇄ `acl.d` ⇄ JS client 封装）。
3. **前端 JS View（`htdocs/luci-static/resources/view/mynet/*.js`）**：
   - 抽取共享 RPC 封装 `htdocs/luci-static/resources/mynet/rpc.js`（基于 LuCI 原生 `rpc.declare({ object: 'mynet', method: ... })`）。
   - 逐页迁移：Dashboard → Wizard/Login → Node → Operations（Status/Network/Peers/Logs/Diagnose）→ Plugins（Proxy/UTC/Remote Monitor）。
   - 复用现有 `mynet.css` 与 `po/*/mynet.po`（LuCI JS 原生 `_('...')` 翻译机制，保留 `po2lmo.py` 生成 `.lmo` 装到 `/usr/lib/lua/luci/i18n/` 或 23.05+ 标准的 `/usr/lib/luci/i18n/`——需在 23.05/25.12 实测确认路径）。
4. **`Makefile` 瘦身**：
   - `DEPENDS:=+luci-base +rpcd-mod-ucode +curl +kmod-tun`（零 Lua、零 `bash`）。
   - 核验 `postinst` / `prerm` 在 `opkg`（ipk）与 `apk`（25.12）双包管理器下的行为（特别是 `apk` 升级时不误停服务、保留 `conffiles`）。

### 2.4 `mynet_utc` 与 `mynet_gnb`（25.12 顺手修补）
- **`mynet_utc/packaging/openwrt/install.sh`**：离线安装分支 `apk add "$pkg"` 改为 `apk add --allow-untrusted "$pkg"`；在 25.12.6 真机执行 `scripts/p3_openwrt_gate.sh` 实测 OpenSSL 3.0.x → 3.5.7 符号兼容。
- **`mynet_gnb`（构建机 `192.168.100.20`）**：`/opt/openwrt-sdk/zlib` 已预编好，直接通过 `. /opt/openwrt-sdk/env.sh 25.12.6 <target>` 链接本地预编 `zlib`，无需从远端 feed 拆 `.ipk`。

## 3. 分阶段实施与验收门

### Phase 0：真机前置验证（已完成 `.184` 核验）
- **`.184`（QWRT/23.05）实测结果（2026-12-09）**：
  - `rpcd - 2022-09-12-e80d0b2d-1`、`rpcd-mod-rrdns - 20170710`、`ucode: not found`（无 `rpcd-mod-ucode`）。
  - **结论**：`.184` 虽标称 QWRT/23.05，实际 `rpcd` 为 2022 年老分支（非标准 OpenWrt 23.05 ucode 底座），无法运行新 `luci-app-mynet`（JS + ucode）。
  - **止损处置**：绝不为了 QWRT 魔改底座保留 Lua 包袱。`.184` 上的 **`mynet-agent`（纯 Go，零 Lua/ucode 依赖）照常升级**，维持 GNB 隧道/心跳/云端管控；LuCI 侧直接划入止损线（卸掉 LuCI 纯 headless 托管，或冻结在历史末版 `lua` `.ipk`）。
- **待补**：25.12.6 真机/VM 上验证 `mynet_utc` 动态链接与 `mynet_gnb` 25.12 产物。

### Phase 1：执行器零 Lua + `ctl` `.apk` + `mynet-agent` 25.12 上线（3–4 人日）
- **动作**：完成 §2.1（除 Guest 外）、§2.2、§2.4。
- **验收门（真机）**：
  - 25.12.6 无 Lua 环境下 `apk add --allow-untrusted` 装/升/卸 `mynet-agent` 全通，`mynetd` 命令面全绿，GNB 隧道与 UTC P3 门禁通过。
  - `.178` / `.182`（24.10）升级 `.ipk` 后 `mynetd` 走 `exec mynet` 无回归。

### Phase 2：LuCI 全面 JS + ucode 重写并清零 Lua（8–10 人日）
- **动作**：完成 §2.3，整仓删除 `luasrc/` 与 Lua 单测/依赖。
- **验收门（真机）**：
  - 25.12.6（`which lua` 为空）、24.10（`.182`）、23.05（官方 23.05 或 `.184`）三代设备浏览器实测全功能通过，控制台零报错，会话态 ACL 正/负测试通过。

### Phase 3：收尾与止损（1 天）
- 新设备默认 25.12 `.apk`；`.178` / `.182` 安排窗口 `sysupgrade` 至 25.12；若 `.184` QWRT 不支持 `rpcd-mod-ucode` 则明确冻结在旧 `.ipk`。
