# MyNet OpenWrt Runtime

本目录是 MyNet 在 OpenWrt 上的运行时脚本源码（OpenWrt 23.05 / 24.10 / 25.12+，零 Lua）。

## 目录结构

```
scripts/runtime/
├── firewall.mynet      # 4 行 POSIX sh 薄壳入口（兼容 `sh firewall.mynet ...` 调用）
└── firewall.mynet.uc   # 防火墙/zone/NAT 管理正本（OpenWrt 原生 ucode：uci + fs）
```

## 部署后的系统路径

```
/etc/mynet/scripts/firewall.mynet       ← 薄壳入口（Makefile 安装）
/etc/mynet/scripts/firewall.mynet.uc    ← ucode 正本（Makefile 安装）
/etc/init.d/{mynet,mynetd}              ← 由 `mynet install` 从 agent 的内嵌模板写出，不在本仓
```

## 职责边界（O1-③）

| 能力 | 归属 | 说明 |
|---|---|---|
| **路由 / 防火墙产物生成与加载**（读 bundle → 装 OS 路由、`firewall.mynet.include`） | **Go**（跨平台，非 OpenWrt 专有） | `mynet apply --auto` / `mynet firewall sync` |
| **出口/分流策略** | **Go** | `ProxyPolicy` + `planProxy` |
| **UCI/fw4 细节**（zone/forwarding/masq/repair、fw4 reload） | **本目录 `firewall.mynet.uc`** | OpenWrt 专属，原生 `uci`/`fs` 模块操作 |
| **服务启停** | **procd**（`/etc/init.d/mynet`） | init 保持 `#!/bin/sh /etc/rc.common` 薄壳，由 `mynet install` 写出 |

### firewall.mynet 子命令

```
firewall.mynet install | uninstall | start | stop | restart | status
firewall.mynet repair --interface <dev>     # 仅对齐已有 MyNet 设备绑定并 reload，保留 NAT 设置
firewall.mynet nat outbound|inbound 0|1     # 出站 NAT(zone masq) / 入站 NAT(mynet→lan 转发)
```

> `commit` 子命令已禁用（避免误提交无关 UCI pending），统一改用 `repair --interface <dev>`。
