# mynet_openwrt

OpenWrt 平台适配层（自 `mynet_lua` 迁出/更名），与 **`mynet_desktop`** 对等。

## 职责边界（目标态）

| 做（目标） | 不做（目标） |
|------------|--------------|
| LuCI 菜单 / 页面壳（渲染与导航） | 完整业务：节点同步、代理、心跳、启停逻辑 |
| ipk 打包、init、rpcd/ACL | 独立第二套业务守护 |
| 注册 ubus **会话与权限**，转发到 **mynetd** | uhttpd/nginx 反代 |

```text
LuCI / mynet_openwrt 壳
        │  /ubus  (mynet.*)
        ▼
     mynetd  ←—— mynet_agent
        │
   mynet / gnb
```

## 现状 vs 目标

当前树仍大量保留 `mynet_lua` 业务（代理、node 启停、心跳 Lua 实现）——**迁移源**，不是终态。

迁移方向：

1. 控制面迁至 `mynet_agent` 的 mynetd（HTTP → OpenWrt 侧 ubus 对象）
2. Lua 只保留：菜单、视图模板、静态资源托管、rpcd ACL
3. 与 `mynet_api` 的命令通道由 mynetd 承担，与桌面一致

## 构建

见 `docs/build.md`（原 mynet_lua 文档，包名待改 `luci-app-mynet` 路径注释仍可能写着 mynet_lua）。

## 历史

- 来源：`../mynet_lua`
- 非对等仓：`mynet_client`（Node 客户端，仅参考/归档）

### P6.4 固件回归（2026-12-24）

本机 OpenWrt 24.10.1 armsr/armv8、Linux 6.6.86、QEMU/HVF。原盘只读，临时 overlay，网络隔离。编译机以本机源码构建静态 arm64 mynetd（-tags openwrt，开发版 SHA256 cff59492209dd7c4bc3b36e86a9ad421f6e7c29e038f117e78e1155d2fcaf41c）。通过原 /etc/init.d/mynetd 与 procd 验证替换、停止、重启和原版恢复；停止后 8096 释放，启动后状态接口返回 mynetd，离线网关未误报在线。新版 RSS 14080–14208 KiB。隔离用例 5 项及 5 个签名子例通过。

恢复后核对旧版二进制、GNB PID、路由、DNS 和防火墙摘要，关闭临时 VM 后核对原盘及宿主默认路由。未改 LuCI、UCI 或现网路由。尚缺 WAN 重连、真实身份切换、在线下载与应用、代理业务、整机重启和物理路由器证据。
