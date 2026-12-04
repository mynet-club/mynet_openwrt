-- mynet/bridge.lua — LuCI → 本机管理桥（O5）
--
-- 页面**唯一**的本地状态/操作入口：LuCI Lua → `ubus call mynet.<method>` →
-- rpcd ucode 桥 → 本机 mynetd localapi（127.0.0.1:8096）。
-- 页面不再各自直连 `rc.mynet` / `config.lua` / `node.lua` 做系统写入
-- （O5 禁「直接 auth/node/proxy 系统写入」）。
--
-- 方法表**冻结**，与两处必须逐项一致：
--   1. rpcd 桥 `/usr/share/rpcd/ucode/mynet.uc` 的 `methods`；
--   2. ubus ACL `.../acl.d/luci-app-mynet.json` 的读(14)/写(13)。
-- 门禁 `scripts/tools/check_bridge_acl.sh` 断言三方不漂移。
-- 映射与安全边界见 `docs/O2-BRIDGE-METHOD-MAP.md`。

local M = {}
local util = require("luci.model.mynet.util")

M.METHODS = {
    -- 读（ACL read）
    "status", "node-status", "nodes", "identity", "runtime",
    "tenants", "wizard-state", "metrics", "proxy-status", "logs",
    "remote-monitor", "peer-names", "utc-status", "utc-pairs",
    -- 写（ACL write）
    "connect", "apply", "keys", "active", "prepare",
    "switch-node", "proxy-set", "service", "route-apply",
    "remote-monitor-set", "route-manage", "utc-accel-set", "utc-pair-set",
}

local METHOD_SET = {}
for _, m in ipairs(M.METHODS) do METHOD_SET[m] = true end

-- call(method, args) -> (result_table, nil) | (nil, err)
-- result_table 形如 { success = bool, data = {...} }（localapi 原信封，桥已透传）。
-- args 为可选 table；未知方法在此**先于** ubus 拒绝（与桥同口径 fail-closed）。
function M.call(method, args)
    if not METHOD_SET[method] then
        return nil, "unknown-method: " .. tostring(method)
    end

    local cmd = "ubus call mynet " .. util.shell_escape(method)
    if args and next(args) ~= nil then
        cmd = cmd .. " " .. util.shell_escape(util.json_encode(args))
    end

    local out, code = util.exec_status(cmd)
    out = util.trim(out or "")
    if code ~= 0 then
        return nil, (out ~= "" and out) or ("bridge exit " .. tostring(code))
    end
    if out == "" then
        return nil, "empty response"
    end

    local data = util.json_decode(out)
    if data == nil then
        return nil, "bad json: " .. out:sub(1, 120)
    end
    -- connect 等成功响应没有 data；共同信封只要求布尔 success。
    if type(data) ~= "table" or type(data.success) ~= "boolean" then
        return nil, "invalid response envelope"
    end
    return data, nil
end

-- available() 桥是否可用（daemon 在位）。供页面决定「未绑定/离线」显示。
function M.available()
    local result = M.call("status")
    return result ~= nil and result.success == true
end

-- ── 读（页面状态）───────────────────────────────────────────────
function M.status()       return M.call("status") end
function M.node_status()  return M.call("node-status") end
function M.nodes()        return M.call("nodes") end
function M.identity()     return M.call("identity") end
function M.runtime()      return M.call("runtime") end
function M.tenants()      return M.call("tenants") end
function M.wizard_state() return M.call("wizard-state") end
function M.metrics()      return M.call("metrics") end
function M.proxy_status()   return M.call("proxy-status") end
-- logs：lines 需为**数字字符串**（.uc 侧用 /^[0-9]{1,4}$/ 校验，传 number 会被拒）
function M.logs(lines)      return M.call("logs", lines and { lines = tostring(lines) } or nil) end
function M.remote_monitor() return M.call("remote-monitor") end
function M.peer_names()     return M.call("peer-names") end
function M.utc_status()     return M.call("utc-status") end
function M.utc_pairs()      return M.call("utc-pairs") end

-- ── 写（页面操作）───────────────────────────────────────────────
-- fields 为 table；逐字段白名单由 .uc 侧限定（与 localapi handler 字段对齐）。
-- ⚠️ rpcd 的 arg 恒为 String：布尔要传 "true"/"false"（.uc 的 boolBody 转回真布尔）。
local function _str(v)
    if type(v) == "boolean" then return v and "true" or "false" end
    return v
end

-- 把 table 里的布尔值转成字符串（其余原样）
local function _strs(t)
    if type(t) ~= "table" then return t end
    local o = {}
    for k, v in pairs(t) do o[k] = _str(v) end
    return o
end

function M.connect()            return M.call("connect") end
function M.apply(start)         return M.call("apply", { start = _str(start) }) end
function M.keys(fields)         return M.call("keys", _strs(fields)) end
function M.active(fields)       return M.call("active", _strs(fields)) end
function M.prepare()            return M.call("prepare") end
-- route-apply：应用 OS 路由/防火墙（固定 argv: apply --auto）
function M.route_apply()        return M.call("route-apply") end
function M.switch_node(node_id) return M.call("switch-node", { node_id = node_id }) end
-- policy 经 .uc 的 jsonArg 传：这里编码成 JSON 字符串（rpcd arg 恒为 String）
function M.proxy_set(policy)    return M.call("proxy-set", { policy = util.json_encode(policy) }) end

-- service(op) op ∈ {start,stop,reload,restart}（执行器白名单，见 O2 映射表）
function M.service(op)          return M.call("service", { action = op }) end

-- remote-monitor-set(enabled)：通过 mynetd localapi 写 conf/mynetd.json 策略开关
function M.remote_monitor_set(enabled)
    return M.call("remote-monitor-set", { enabled = _str(enabled and true or false) })
end

-- route-manage(action, dest, via, dev)：通过 mynetd /api/v1/command 调 Go `mynet route add|del`
function M.route_manage(action, dest, via, dev)
    local args = { action = action, dest = dest }
    if via and via ~= "" then args.via = via end
    if dev and dev ~= "" then args.dev = dev end
    return M.call("route-manage", args)
end

-- utc-accel-set(enabled)：UTC 全局开关
function M.utc_accel_set(enabled)
    return M.call("utc-accel-set", { enabled = _str(enabled and true or false) })
end

-- utc-pair-set(peer_id, intent)：单对端 TCP 意图开关（intent ∈ {"on", "off"}）
function M.utc_pair_set(peer_id, intent)
    return M.call("utc-pair-set", { peer_id = tostring(peer_id or ""), intent = tostring(intent or "") })
end

return M
