-- luci/controller/mynet.lua  — LuCI 路由与 Action 控制器
-- 注册所有 URL 入口，处理页面渲染和 AJAX 接口。
-- 对应 Go 项目 cmd/ 下各命令的 Web 版等价实现。

module("luci.controller.mynet", package.seeall)

local http   = require("luci.http")
local tmpl   = require("luci.template")
local disp   = require("luci.dispatcher")
local cred_m = require("luci.model.mynet.credential")
local auth_m = require("luci.model.mynet.auth")
local cfg_m  = require("luci.model.mynet.config")
local zone_m = require("luci.model.mynet.zone")
local node_m = require("luci.model.mynet.node")
local util   = require("luci.model.mynet.util")
local sys_m  = require("luci.model.mynet.system")

-- ─────────────────────────────────────────────────────────────
-- 路由注册
-- ─────────────────────────────────────────────────────────────

function index()
    entry({"admin", "services", "mynet"},
        alias("admin", "services", "mynet", "index"),
        _("MyNet"), 60
    ).dependent = false

    -- 控制台
    entry({"admin", "services", "mynet", "index"},
        call("action_index"),
        _("Dashboard"), 10
    ).dependent = false

    -- 认证
    entry({"admin", "services", "mynet", "login"},
        call("action_login"),
        nil
    ).dependent = false

    entry({"admin", "services", "mynet", "logout"},
        post("action_logout"),
        nil
    ).dependent = false

    -- 区域（已从菜单移除，保留路由以兼容旧链接和 wizard）
    entry({"admin", "services", "mynet", "zones"},
        call("action_zones"),
        nil
    ).dependent = false
    entry({"admin", "services", "mynet", "zones", "select"},
        post("action_zones_select"),
        nil
    ).dependent = false

    -- 节点（单菜单，内含 Config / Node List 标签页）
    entry({"admin", "services", "mynet", "node"},
        call("action_node"),
        _("Node"), 30
    ).dependent = false

    -- 兼容旧子路径
    entry({"admin", "services", "mynet", "node", "config"},
        call("action_node"),
        nil
    ).dependent = false

    -- 状态（从菜单移除，保留路由兼容）
    entry({"admin", "services", "mynet", "status"},
        call("action_status"),
        nil
    ).dependent = false

    -- 日志（已合并到 Operations tab=log，保留路由兼容）
    entry({"admin", "services", "mynet", "log"},
        call("action_log"),
        nil
    ).dependent = false

    -- 向导
    entry({"admin", "services", "mynet", "wizard"},
        call("action_wizard"),
        nil
    ).dependent = false

    entry({"admin", "services", "mynet", "wizard", "select_node"},
        post("action_wizard_select_node"),
        nil
    ).dependent = false

    -- 设置
    entry({"admin", "services", "mynet", "settings"},
        call("action_settings"),
        _("Settings"), 50
    )
    entry({"admin", "services", "mynet", "settings", "save"},
        post("action_settings_save"),
        nil
    )

    -- 诊断（已合并到 Operations tab=diagnose，保留路由兼容）
    entry({"admin", "services", "mynet", "diagnose"},
        call("action_diagnose"),
        nil
    ).dependent = false
    entry({"admin", "services", "mynet", "api", "diagnose"},
        call("api_diagnose"), nil
    ).dependent = false

    -- 运维管理（合并 Service + Network + GNB Monitor）
    entry({"admin", "services", "mynet", "service"},
        call("action_service"),
        _("Operations"), 45
    ).dependent = false
    entry({"admin", "services", "mynet", "service", "op"},
        post("action_service_op"),
        nil
    ).dependent = false

    -- 网络管理（已合并到 Service 页，保留路由）
    entry({"admin", "services", "mynet", "network"},
        call("action_network"),
        nil
    ).dependent = false

    -- AJAX / JSON API
    entry({"admin", "services", "mynet", "api", "status"},        call("api_get_status")         ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_info"},      call("api_get_node_info")       ).dependent = false
    entry({"admin", "services", "mynet", "api", "nodes"},          call("api_get_nodes")           ).dependent = false
    entry({"admin", "services", "mynet", "api", "zones"},          call("api_get_zones")           ).dependent = false
    entry({"admin", "services", "mynet", "api", "vpn_start"},      post("api_vpn_start")           ).dependent = false
    entry({"admin", "services", "mynet", "api", "vpn_stop"},       post("api_vpn_stop")            ).dependent = false
    entry({"admin", "services", "mynet", "api", "vpn_restart"},    post("api_vpn_restart")         ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_config"},    post("api_node_refresh_config") ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_save_key"},  post("api_node_save_key")       ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_switch"},    post("api_node_switch")         ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_gen_key"},   post("api_node_gen_key")        ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_save_conf"}, post("api_node_save_config")    ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_import"},    post("api_node_import_config")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "node_claim_token"}, post("api_node_claim_token")  ).dependent = false
    -- 服务控制 / 路由 / 策略 API
    entry({"admin", "services", "mynet", "api", "remote_monitor_toggle"}, post("api_remote_monitor_toggle")).dependent = false
    entry({"admin", "services", "mynet", "api", "os_route_add"},   post("api_os_route_add")         ).dependent = false
    entry({"admin", "services", "mynet", "api", "os_route_del"},   post("api_os_route_del")         ).dependent = false
    -- UTC 加速配置与对端连接选择
    entry({"admin", "services", "mynet", "api", "utc_status"},       call("api_utc_status")          ).dependent = false
    entry({"admin", "services", "mynet", "api", "utc_accel_toggle"}, post("api_utc_accel_toggle")    ).dependent = false
    entry({"admin", "services", "mynet", "api", "utc_pair_toggle"},  post("api_utc_pair_toggle")     ).dependent = false

    -- GNB Monitor（已合并到 Node 页，保留路由）
    entry({"admin", "services", "mynet", "gnb"},
        call("action_gnb_monitor"),
        nil
    ).dependent = false
    entry({"admin", "services", "mynet", "api", "gnb_nodes"}, call("api_gnb_monitor_data")).dependent = false
    -- Pre-flight 校验 + 服务状态
    entry({"admin", "services", "mynet", "api", "preflight"},   call("api_preflight")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "svc_state"},   call("api_svc_state")  ).dependent = false
    -- Dashboard 统计
    entry({"admin", "services", "mynet", "api", "dashboard_stats"}, call("api_dashboard_stats") ).dependent = false
    -- Service detail（日志 + 进程信息）
    entry({"admin", "services", "mynet", "api", "service_detail"},  call("api_service_detail")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "logs_tail"},       call("api_logs_tail")       ).dependent = false
    -- 配置校验
    entry({"admin", "services", "mynet", "api", "validate_config"},  call("api_validate_config")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "auto_repair"},      post("api_auto_repair")      ).dependent = false
    -- 防火墙管理
    entry({"admin", "services", "mynet", "api", "fw_setup"},      post("api_fw_setup")     ).dependent = false
    entry({"admin", "services", "mynet", "api", "fw_teardown"},   post("api_fw_teardown")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "fw_apply_masq"}, post("api_fw_apply_masq")).dependent = false

    -- 插件（Proxy/远程监控等，需登录）
    entry({"admin", "services", "mynet", "plugin"},
        call("action_plugin"),
        _("Plugins"), 56
    ).dependent = false
    entry({"admin", "services", "mynet", "proxy"},
        call("action_proxy"),
        nil
    ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_status"},   call("api_proxy_status")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_start"},    post("api_proxy_start")    ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_stop"},     post("api_proxy_stop")     ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_reload"},   post("api_proxy_reload")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_diagnose"}, call("api_proxy_diagnose") ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_config"},   call("api_proxy_config")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_enable"},   post("api_proxy_enable")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_disable"},  post("api_proxy_disable")  ).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_net_detect"}, call("api_proxy_net_detect")).dependent = false
    entry({"admin", "services", "mynet", "api", "proxy_net_check"},  call("api_proxy_net_check") ).dependent = false

    -- GNB 离线（Guest）模式（不在菜单显示，Dashboard 入口访问）
    entry({"admin", "services", "mynet", "guest"},
        call("action_guest"),
        nil
    ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_init"},     post("api_guest_init")     ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_nodes"},    call("api_guest_nodes")    ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_add"},      post("api_guest_add_node") ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_delete"},   post("api_guest_delete")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_export"},   call("api_guest_export")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_use"},      post("api_guest_use")      ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_reset"},    post("api_guest_reset")    ).dependent = false
    entry({"admin", "services", "mynet", "api", "guest_import"},   post("api_guest_import")   ).dependent = false
    entry({"admin", "services", "mynet", "api", "set_mode"},       post("api_set_mode")       ).dependent = false
end

-- ─────────────────────────────────────────────────────────────
-- 私有辅助函数
-- ─────────────────────────────────────────────────────────────

-- ── API Rate Limiting（简单滑动窗口） ──
-- LuCI CGI 每次请求是独立进程，使用文件做持久化。
-- 文件路径: /tmp/mynet_rate/{ip_hash}.json
-- 限制: 登录 10 次/分钟, 普通 API 60 次/分钟
local _RATE_DIR = "/tmp/mynet_rate"

local function _rate_ip_hash(ip)
    -- 简单 hash 避免直接用 IP 做文件名
    local h = 0
    for i = 1, #ip do h = (h * 31 + ip:byte(i)) % 2147483647 end
    return string.format("%x", h)
end

local function check_rate_limit(max_per_min, category)
    local ip = http.getenv("REMOTE_ADDR") or "unknown"
    local key = _rate_ip_hash(ip) .. "_" .. (category or "api")
    util.ensure_dir(_RATE_DIR)
    local fpath = _RATE_DIR .. "/" .. key
    local now = os.time()

    -- 读取现有记录
    local data = util.load_json_file(fpath)
    if not data or type(data.ts) ~= "table" then
        data = { ts = {} }
    end

    -- 清理超过 60 秒的时间戳
    local fresh = {}
    for _, t in ipairs(data.ts) do
        if now - t < 60 then fresh[#fresh + 1] = t end
    end

    if #fresh >= max_per_min then
        return false  -- 超限
    end

    fresh[#fresh + 1] = now
    data.ts = fresh
    util.save_json_file(fpath, data)
    return true
end

-- 确保已登录；未登录则重定向 login，返回 nil
-- 优先级: token有效 → refresh_token → 存储凭证重登录 → 重定向login
local function require_auth()
    -- Guest 模式无需 MyNet 认证，返回伪凭证让页面正常渲染
    if cfg_m.get_mode() == "guest" then
        return { guest = true, user_email = "Guest" }
    end
    local c, err = auth_m.ensure_valid()
    if c then return c end
    http.redirect(disp.build_url("admin/services/mynet/login"))
    return nil
end

-- 宽松认证：未登录时以"本地模式"继续渲染（不重定向登录）
local function auth_or_local()
    if cfg_m.get_mode() == "guest" then
        return { guest = true, local_mode = true, user_email = "Guest" }
    end
    local c, err = auth_m.ensure_valid()
    if c then return c end
    return { guest = true, local_mode = true, user_email = "" }
end

-- 输出 JSON 响应
local function json_ok(data)
    http.prepare_content("application/json")
    http.write(util.json_encode(data) or "{}")
end

local function json_err(msg, code)
    http.status(code or 400, "Error")
    http.prepare_content("application/json")
    http.write(util.json_encode({ success = false, message = msg }) or "{}")
end

local function require_post()
    if http.getenv("REQUEST_METHOD") ~= "POST" then
        http.header("Allow", "POST")
        json_err("POST required", 405)
        return false
    end
    local expected = disp.context and disp.context.authtoken
    if type(expected) ~= "string" or expected == "" or http.formvalue("token") ~= expected then
        json_err("invalid CSRF token", 403)
        return false
    end
    return true
end

-- 获取当前区域上下文（模板公共数据）
-- zone.json 优先；缺失时由 v2 权威（mode.json + profile.json）推导
local function zone_ctx()
    local z = cfg_m.get_effective_zone and cfg_m.get_effective_zone(cfg_m.get_node_id()) or nil
    return z or cfg_m.load_current_zone() or { zone_id = "0", zone_name = "" }
end

-- get_mynetd_status → 委托给 system_m
local function get_mynetd_status()
    return sys_m.get_mynetd_status()
end

-- 查询 gnb peer 状态（运行 gnb_ctl -s），返回 nodes 列表和原始输出
-- 文件不存在时返回 nil, nil
local function gnb_ctl_query(node_id)
    local ctl     = util.gnb_ctl_bin()
    local mapfile = util.GNB_CONF_DIR .. "/" .. util.int_str(node_id) .. "/gnb.map"
    if not ctl or not util.file_exists(mapfile) then return nil, nil, "GNB monitor unavailable" end
    local out, code = util.exec_status(util.shell_escape(ctl) .. " -s -b "
        .. util.shell_escape(mapfile) .. " 2>&1")
    if code ~= 0 then return nil, nil, "GNB monitor query failed" end
    return sys_m.parse_gnb_nodes(out or ""), out
end

-- 服务启动错误 → 用户友好的提示 + 操作引导
local function _svc_error_hint(detail, op)
    if not detail or detail == "" then
        return op .. " failed — check service logs on the Operations page"
    end
    if detail:find("private_key") or detail:find("%.private") then
        return "Private key missing — go to Node page → Keys tab to import or generate a key pair"
    end
    if detail:find("node%.conf") then
        return "node.conf not found — go to Node page → Config tab to sync or create config"
    end
    if detail:find("route%.conf") then
        return "route.conf missing — go to Node page → Config tab and click Refresh All"
    end
    if detail:find("gnb_ctl") or detail:find("gnb not found") or detail:find("GNB binary") then
        return "GNB not installed — go to Settings page to install GNB"
    end
    if detail:find("kmod%-tun") or detail:find("/dev/net/tun") then
        return "kmod-tun not loaded — go to Node page → Dependencies and click Auto-Install"
    end
    if detail:find("failed to start") or detail:find("exited immediately") then
        return "GNB process crashed on startup — check Operations → Diagnose for details"
    end
    -- 通用 fallback
    return op .. " failed — " .. (detail:sub(1, 120))
end

-- API 认证 + 频率限制（JSON API 入口统一使用）
-- 返回 credential 或 nil（已输出 JSON 错误）
local function require_api_auth(max_per_min)
    if not check_rate_limit(max_per_min or 60, "api") then
        http.status(429, "Too Many Requests")
        http.prepare_content("application/json")
        http.write(util.json_encode({ success = false, message = "rate limit exceeded" }) or "{}")
        return nil
    end
    -- Guest 模式跳过 MyNet 认证
    if cfg_m.get_mode() == "guest" then
        return { guest = true }
    end
    local c, err = auth_m.ensure_valid()
    if not c then
        json_err("not authenticated", 401)
        return nil
    end
    return c
end

-- 本地操作仅做频率限制，不检查 MyNet 认证
-- 用于：服务启停、诊断、防火墙、系统依赖等纯本地操作
local function require_local_api(max_per_min)
    if not check_rate_limit(max_per_min or 60, "api") then
        http.status(429, "Too Many Requests")
        http.prepare_content("application/json")
        http.write(util.json_encode({ success = false, message = "rate limit exceeded" }) or "{}")
        return nil
    end
    return true
end

-- 解析并校验 node_id 参数（JSON API 入口统一使用）
-- 返回 node_id (number) 或 nil（已输出 JSON 错误）
-- optional: 为 true 时允许空值，返回 nil 且不报错
local function parse_node_id(optional)
    local raw = http.formvalue("node_id") or ""
    if raw == "" then
        if optional then return nil end
        json_err("node_id required"); return nil
    end
    if not util.validate_node_id(raw) then json_err("invalid node_id"); return nil end
    local nid = tonumber(raw)
    if not nid then json_err("node_id required"); return nil end
    return nid
end

-- 收集 proxy 表单参数（api_proxy_start/enable/config 共用）
local function _proxy_params()
    return {
        mode        = http.formvalue("mode") or http.formvalue("proxy_mode"),
        region      = http.formvalue("region") or http.formvalue("node_region"),
        dns_mode    = http.formvalue("dns_mode"),
        dns_server  = http.formvalue("dns_server"),
        proxy_peers = http.formvalue("proxy_peers"),
    }
end

-- ─────────────────────────────────────────────────────────────
-- 页面 Actions
-- ─────────────────────────────────────────────────────────────

-- ─────────────────────────────────────────────────────────────
-- Dashboard
-- ─────────────────────────────────────────────────────────────
function action_index()
    local c = auth_or_local()

    local is_guest      = c.guest == true
    local is_local      = c.local_mode == true
    local zone          = zone_ctx()
    local vpn_status    = node_m.get_vpn_service_status()
    local vpn_iface     = node_m.get_vpn_interface_status()
    local node_id       = cfg_m.get_node_id()
    local enable_out    = util.trim(util.exec("/etc/init.d/mynet enabled 2>/dev/null && echo enabled || echo disabled") or "")
    local router_info   = sys_m.collect_router_info(node_id)

    -- GNB 详细信息（路径、版本、启动时间）
    local gnb_bin_path  = cfg_m.get_gnb_bin()
    local gnb_version   = ""
    if util.file_exists(gnb_bin_path) then
        -- 版本缓存到 /tmp（TTL 1小时），避免每次 dashboard 都启动 GNB 进程
        local _vcache = "/tmp/mynet_gnb_ver.cache"
        local _vc = util.trim(util.read_file(_vcache) or "")
        local _vts, _vstr = _vc:match("^(%d+) (.+)$")
        if _vstr and (os.time() - (tonumber(_vts) or 0)) < 3600 then
            gnb_version = _vstr
        else
            gnb_version = util.trim(util.exec(gnb_bin_path .. " 2>&1 | head -1") or "")
            if gnb_version ~= "" then
                util.write_file(_vcache, tostring(os.time()) .. " " .. gnb_version)
            end
        end
    end
    local gnb_uptime = ""
    if node_id and router_info and router_info.gnb_pid then
        -- BusyBox 兼容：通过 /proc 计算进程运行时间
        local pid = tostring(router_info.gnb_pid)
        local uptime_raw = util.read_file("/proc/uptime") or ""
        local stat_raw = util.read_file("/proc/" .. pid .. "/stat") or ""
        local sys_uptime = tonumber(uptime_raw:match("^(%S+)"))
        -- /proc/PID/stat 第22字段 = starttime (ticks since boot)
        local starttime
        local after_comm = stat_raw:match("^%d+ %b() (.+)$")
        if after_comm then
            local idx = 0
            for f in after_comm:gmatch("%S+") do
                idx = idx + 1
                if idx == 20 then starttime = tonumber(f); break end  -- field 22 minus pid,comm
            end
        end
        if sys_uptime and starttime then
            local secs = math.floor(sys_uptime - starttime / 100)
            if secs >= 0 then
                local d = math.floor(secs / 86400)
                local h = math.floor((secs % 86400) / 3600)
                local m = math.floor((secs % 3600) / 60)
                local s = secs % 60
                if d > 0 then
                    gnb_uptime = string.format("%dd %02d:%02d:%02d", d, h, m, s)
                else
                    gnb_uptime = string.format("%02d:%02d:%02d", h, m, s)
                end
            end
        end
    end

    -- 节点详细信息 → 改为异步 API（api_get_node_info），页面加载后由 JS 拉取
    -- 不在此处做同步 HTTPS 请求，避免阻塞页面渲染

    -- 防火墙信息 + 依赖 + 健康检查
    local fw_info = (router_info and router_info.firewall) and router_info.firewall or sys_m.collect_firewall_info()
    local deps = sys_m.check_deps(node_id)
    local health_issues = sys_m.run_health_check(node_id, vpn_status, fw_info, deps)

    tmpl.render("mynet/index", {
        user_email    = c.user_email,
        is_guest      = is_guest,
        is_local      = is_local,
        zone          = zone,
        node_id       = node_id,
        vpn_status    = vpn_status,
        vpn_iface     = vpn_iface,
        vpn_type      = cfg_m.get_vpn_type(),
        enable_status = enable_out,
        router_info   = router_info,
        gnb_bin_path  = gnb_bin_path,
        gnb_version   = gnb_version,
        gnb_uptime    = gnb_uptime,
        node_info     = nil,
        node_err      = nil,
        health_issues = health_issues,
    })
end

-- 登录页（GET 显示，POST 处理）
function action_login()
    if http.getenv("REQUEST_METHOD") == "POST" and not require_post() then return end
    -- 已登录（非 guest 模式）且是 GET → 跳转控制台
    local c = cred_m.load()
    local is_guest = cfg_m.get_mode() == "guest"
    if c and cred_m.is_valid(c) and not is_guest and http.getenv("REQUEST_METHOD") ~= "POST" then
        http.redirect(disp.build_url("admin/services/mynet/index"))
        return
    end

    local err_msg  = nil
    local prefill  = ""

    if http.getenv("REQUEST_METHOD") == "POST" then
        -- 登录频率限制: 10 次/分钟
        if not check_rate_limit(10, "login") then
            err_msg = "Too many login attempts. Please wait a moment."
            tmpl.render("mynet/login", { login_error = err_msg, prefill_email = prefill })
            return
        end

        local email    = util.trim(http.formvalue("email")    or "")
        local password = util.trim(http.formvalue("password") or "")
        prefill = email

        -- 记录登录前的 user_id，用于检测帐号切换
        local old_cred = cred_m.load()
        local old_user_id = old_cred and old_cred.user_id or "0"

        local new_cred, login_err = auth_m.login(email, password)
        if login_err then
            err_msg = login_err
        else
            -- 设置运行模式为 mynet（在线模式）
            cfg_m.set_mode("mynet")

            -- 帐号切换检测：登录前的 user_id 与新帐号不同 → 重置配置
            local new_user_id = new_cred.user_id or "0"
            if old_user_id ~= "0" and old_user_id ~= new_user_id then
                util.log_info("action_login: account changed ("
                    .. old_user_id .. " → " .. new_user_id .. "), resetting config")
                cfg_m.save_current_zone(0, "")
                cfg_m.save_node_id(0)
                http.redirect(disp.build_url("admin/services/mynet/wizard"))
                return
            end

            -- 同帐号或首次登录：已有完整配置 → 直接进 Dashboard
            if cfg_m.is_mynet_configured() then
                http.redirect(disp.build_url("admin/services/mynet/index"))
                return
            end

            -- 未配置 → 进入向导
            http.redirect(disp.build_url("admin/services/mynet/wizard"))
            return
        end
    end

    tmpl.render("mynet/login", {
        login_error   = err_msg,
        prefill_email = prefill,
    })
end

-- 登出
function action_logout()
    if not require_post() then return end
    auth_m.logout()
    http.redirect(disp.build_url("admin/services/mynet/wizard") .. "?tab=landing")
end

-- 区域列表（已移除菜单，重定向到 node 页）
function action_zones()
    local c = require_auth()
    if not c then return end
    http.redirect(disp.build_url("admin/services/mynet/node"))
end

-- 选择区域（POST）
-- O5：向导内选区通过 URL 参数传递给 wizard?tab=node（不写 zone.json）；
-- 非向导切区直接经桥调用 bridge.active({ tenant = zone_id })。
function action_zones_select()
    if not require_post() then return end
    local c = require_auth()
    if not c then return end

    local zone_id     = util.trim(http.formvalue("zone_id") or "")
    local redirect_to = http.formvalue("redirect_to") or ""

    if zone_id == "" or not zone_id:match("^[%w_%-]+$") then
        http.redirect(disp.build_url("admin/services/mynet/zones"))
        return
    end

    if redirect_to ~= "" and redirect_to:match("^/cgi%-bin/luci/") then
        if redirect_to:find("/wizard", 1, true) then
            local sep = redirect_to:find("?", 1, true) and "&" or "?"
            http.redirect(redirect_to .. sep .. "zone_id=" .. zone_id)
            return
        end
    end

    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if mod_ok and bridge then
        bridge.active({ tenant = zone_id })
    end

    if redirect_to ~= "" and redirect_to:match("^/cgi%-bin/luci/") then
        http.redirect(redirect_to)
        return
    end
    http.redirect(disp.build_url("admin/services/mynet/node") .. "?tab=peers")
end

-- 节点配置页（主菜单 Node）
function action_node()
    local c = auth_or_local()
    if not c then return end

    local is_guest   = c.guest == true
    local zone = zone_ctx()

    local node_id    = cfg_m.get_node_id()

    -- 节点未配置且非手动配置模式 → 跳转向导
    local tab_param = http.formvalue("tab")
    if (not node_id or util.int_str(node_id) == "0") and tab_param ~= "config" then
        http.redirect(disp.build_url("admin/services/mynet/wizard"))
        return
    end
    local node_info      = nil
    local node_err       = nil
    local local_cfgs     = {}
    local priv_key       = nil
    local peer_keys      = {}
    local peer_count     = 0
    local active_count   = 0
    local gnb_nodes      = {}
    local node_names     = node_m.load_node_names(node_id)
    local self_node_name = nil
    local endpoint_tree  = { self_node = nil, endpoints = {}, total_subnets = 0 }

    -- 当前节点详情
    if node_id and util.int_str(node_id) ~= "0" then
        local nid_str = util.int_str(node_id)
        if not is_guest then
            node_info, node_err = node_m.get_single_node(node_id)
            -- v2 免密运行态下路由器不常驻用户 JWT；401 不算故障，不弹红字报错
            if node_err and (tostring(node_err):find("401") or tostring(node_err):lower():find("unauthenticated")) then
                node_err = nil
            end
        end
        self_node_name = (type(node_info) == "table" and (node_info.node_name or node_info.name)) or node_names[nid_str]
        if self_node_name == "" then self_node_name = nil end
        local_cfgs           = node_m.read_local_configs(node_id)
        priv_key             = node_m.get_private_key(node_id)
        peer_keys            = node_m.get_peer_keys(node_id)
        peer_count           = #peer_keys

        -- 获取活跃对端数量与树形端节点/子网视图
        gnb_nodes = gnb_ctl_query(node_id) or {}
        for _, n in ipairs(gnb_nodes) do
            if not n.is_local and (n.conn_status == "Direct" or n.conn_status == "InDirect") then
                active_count = active_count + 1
            end
        end
        endpoint_tree = node_m.get_endpoint_tree(node_id, gnb_nodes, node_names)
    end

    -- 获取 VPN 接口信息
    local router_info = sys_m.collect_router_info(node_id)

    -- UTC 加速与对端连接态（经桥读取 mynetd localapi）
    local utc_status = nil
    local utc_pairs  = nil
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if b_ok and bridge then
        local us = bridge.utc_status()
        if type(us) == "table" and us.success and type(us.data) == "table" then
            utc_status = us.data
        end
        local up = bridge.utc_pairs()
        if type(up) == "table" and up.success and type(up.data) == "table" then
            utc_pairs = up.data.pairs or {}
        end
    end

    -- Tab 切换（对齐 PC 端：peers=对端节点 / tree=节点与子网树 / utc=UTC 加速 / config=配置与密钥；兼容 list=peers）
    local node_tab = http.formvalue("tab") or "peers"
    if node_tab == "list" then node_tab = "peers" end
    local local_peers = nil
    if node_id and util.int_str(node_id) ~= "0" then
        local_peers = node_m.get_local_peers(node_id)
    end

    tmpl.render("mynet/node", {
        zone           = zone,
        node_id        = node_id,
        self_node_name = self_node_name,
        node_names     = node_names,
        node_info      = node_info,
        node_err       = node_err,
        local_cfgs     = local_cfgs,
        priv_key       = priv_key,
        peer_keys      = peer_keys,
        peer_count     = peer_count,
        active_count   = active_count,
        vpn_status     = node_m.get_vpn_service_status(),
        user_email     = c.user_email,
        is_guest       = is_guest,
        router_info    = router_info,
        node_tab       = node_tab,
        local_peers    = local_peers,
        endpoint_tree  = endpoint_tree,
        utc_status     = utc_status,
        utc_pairs      = utc_pairs,
    })
end

-- 状态页（已移除，重定向到 Dashboard）
function action_status()
    http.redirect(disp.build_url("admin/services/mynet/index"))
end

-- 设置页（简化：只有 use_system_gnb 开关）
function action_settings()
    local c = auth_or_local()
    if not c then return end

    local is_guest = c.guest == true
    local gnb = cfg_m.load_gnb_config()
    local system_gnb_exists = util.file_exists(gnb.system_gnb_path)
    local bundled_gnb_path  = gnb.gnb_bin_path
    local bundled_gnb_exists = util.file_exists(bundled_gnb_path)
    -- v2：驱动二进制统一 <prefix>/bin（OpenWrt=/usr/bin）。旧内置位不存在时，
    -- 展示实际解析到的二进制，避免「未找到 + 使用中」自相矛盾。
    local effective_bin = cfg_m.get_gnb_bin()
    if not bundled_gnb_exists and effective_bin and util.file_exists(effective_bin) then
        bundled_gnb_path   = effective_bin
        bundled_gnb_exists = true
    end

    -- 获取各 GNB 二进制版本
    local bundled_gnb_version = ""
    if bundled_gnb_exists then
        bundled_gnb_version = util.trim(util.exec(bundled_gnb_path .. " 2>&1 | head -1") or "")
    end
    local system_gnb_version = ""
    if system_gnb_exists then
        system_gnb_version = util.trim(util.exec(gnb.system_gnb_path .. " 2>&1 | head -1") or "")
    end

    tmpl.render("mynet/settings", {
        user_email           = c.user_email,
        is_guest             = is_guest,
        app_version          = util.APP_VERSION,
        mynet_home           = util.MYNET_HOME,
        use_system_gnb       = gnb.use_system_gnb,
        system_gnb_path      = gnb.system_gnb_path,
        gnb_bin_path         = bundled_gnb_path,
        system_gnb_exists    = system_gnb_exists,
        bundled_gnb_exists   = bundled_gnb_exists,
        bundled_gnb_version  = bundled_gnb_version,
        system_gnb_version   = system_gnb_version,
    })
end

-- 保存设置（POST）— 简化版
function action_settings_save()
    if not require_post() then return end
    local c = auth_or_local()
    if not c then return end

    local use_system_gnb = http.formvalue("use_system_gnb") == "1"
    local gnb = cfg_m.load_gnb_config()
    cfg_m.save_gnb_config(
        gnb.gnb_root,
        gnb.gnb_bin_path,
        gnb.system_gnb_path,
        use_system_gnb
    )
    http.redirect(disp.build_url("admin/services/mynet/settings"))
end

-- 诊断页
function action_diagnose()
    local lines = http.formvalue("lines") or ""
    http.redirect(disp.build_url("admin/services/mynet/service") .. "?tab=diagnose")
end

-- 向导页（首次配置引导）
function action_wizard()
    local node_id = cfg_m.get_node_id()
    local has_node = node_id and util.int_str(node_id) ~= "0"

    local c = cred_m.load()
    local has_cred = c and cred_m.is_valid(c)

    -- 凭证无效时尝试自动恢复（refresh + 重登录）
    if not has_cred then
        local refreshed = auth_m.ensure_valid()
        if refreshed then
            c = refreshed
            has_cred = true
        end
    end

    -- 显式请求 landing 页 → 直接显示，无论任何状态
    local req_tab = http.formvalue("tab")
    if req_tab == "landing" then
        local gnb_bin = cfg_m.get_gnb_bin()
        tmpl.render("mynet/wizard", {
            active_tab    = "landing",
            gnb_installed = util.file_exists(gnb_bin),
        })
        return
    end

    -- 未登录（无用户 JWT）：若设备已通过 v2 认领/配置完成，展示「已绑定运行态」而非弹回空白首页
    if not has_cred then
        if cfg_m.is_mynet_configured() and cfg_m.get_mode() ~= "guest" then
            local gw_info = nil
            local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
            if b_ok and bridge then
                local st = bridge.status()
                if type(st) == "table" and type(st.data) == "table" then
                    gw_info = st.data.gateway
                end
            end
            tmpl.render("mynet/wizard", {
                active_tab = "bound",
                node_id    = node_id,
                zone       = zone_ctx(),
                gw_info    = gw_info,
            })
            return
        end
        local gnb_bin = cfg_m.get_gnb_bin()
        tmpl.render("mynet/wizard", {
            active_tab    = "landing",
            gnb_installed = util.file_exists(gnb_bin),
        })
        return
    end

    -- 已登录但 Guest 模式 → 跳 Guest 管理页
    if cfg_m.get_mode() == "guest" then
        http.redirect(disp.build_url("admin/services/mynet/guest"))
        return
    end

    -- 已有完整配置 + 非显式请求向导 → 跳过向导，进入节点页
    if cfg_m.is_mynet_configured() and (not req_tab or req_tab == "") then
        http.redirect(disp.build_url("admin/services/mynet/node"))
        return
    end

    local zone    = cfg_m.get_effective_zone(node_id)
    local req_zid = util.trim(http.formvalue("zone_id") or "")
    if req_zid ~= "" and req_zid:match("^[%w_%-]+$") then
        zone = { zone_id = req_zid, tenant_id = req_zid, zone_name = req_zid }
    end
    local has_zone = zone and tostring(zone.zone_id) ~= "0"

    -- 加载 zones（永远需要）
    local zones, zone_err = zone_m.get_zones()
    if has_zone and zones then
        local matched = zone_m.find_zone(zones, zone.zone_id)
        if matched then
            zone.zone_name = matched.zone_name or matched.name or zone.zone_name
        end
    end

    -- 单 zone 自动选中（仅内存态，不写 zone.json）
    if not has_zone and zones and #zones == 1 and not zone_err then
        local z = zones[1]
        local zid = util.int_str(z.zone_id or z.id or 0)
        local zname = z.zone_name or z.name or ""
        if zid ~= "0" then
            zone = { zone_id = zid, tenant_id = zid, zone_name = zname }
            has_zone = true
        end
    end

    -- 加载 nodes（仅当 zone 已选择时）
    local nodes_data, node_err
    if has_zone then
        local pg = tonumber(http.formvalue("page")) or 1
        nodes_data, node_err = node_m.get_nodes(pg, 20)
    end

    -- 自动跳到第一个未完成步骤（用户未显式指定 tab 时）
    local has_node_now = (node_id ~= nil and node_id ~= "0")
    local active_tab = req_tab
    if not active_tab or active_tab == "" then
        if not has_zone then
            active_tab = "zone"
        elseif not has_node_now then
            active_tab = "node"
        else
            active_tab = "account"
        end
    end

    tmpl.render("mynet/wizard", {
        active_tab      = active_tab,
        user_email      = c.user_email,
        zone            = zone or { zone_id = "0", zone_name = "" },
        zones           = zones or {},
        zone_fetch_error = zone_err,
        node_id         = node_id,
        nodes_data      = nodes_data or {},
        node_fetch_error = node_err,
        all_done        = has_zone,
    })
end

-- 向导：选择节点并写入配置（POST，O5 唯一走 v2 桥）
function action_wizard_select_node()
    if not require_post() then return end
    local c, err = auth_m.ensure_valid()
    if not c then
        http.redirect(disp.build_url("admin/services/mynet/login"))
        return
    end

    local node_id_str = http.formvalue("node_id") or ""
    local redirect_to = http.formvalue("redirect_to") or ""
    local node_id_num = tonumber(node_id_str)
    if not node_id_num then
        http.redirect(disp.build_url("admin/services/mynet/wizard") .. "?tab=node")
        return
    end

    local req_tenant = util.trim(http.formvalue("zone_id") or "")
    local z = zone_ctx()
    local tenant = (req_tenant ~= "" and req_tenant ~= "0") and req_tenant or (z and tostring(z.zone_id or "") or "")
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if tenant ~= "" and tenant ~= "0" and mod_ok and bridge then
        local res = bridge.active({ tenant = tenant, node = util.int_str(node_id_num), setup_only = true })
        if res and res.success then
            bridge.switch_node(util.int_str(node_id_num))
        else
            http.redirect(disp.build_url("admin/services/mynet/wizard") .. "?tab=node&zone_id=" .. tenant)
            return
        end
    else
        http.redirect(disp.build_url("admin/services/mynet/wizard") .. "?tab=zone")
        return
    end

    -- 支持自定义跳转（仅限本站路径）
    if redirect_to ~= "" and redirect_to:match("^/cgi%-bin/luci/") then
        http.redirect(redirect_to)
        return
    end
    http.redirect(disp.build_url("admin/services/mynet/index"))
end

-- ─────────────────────────────────────────────────────────────
-- 服务管理 Actions
-- ─────────────────────────────────────────────────────────────

-- 检查 /etc/init.d/mynet 是否已启用自启
local function mynet_initd_enabled()
    local out, code = util.exec_status("ls /etc/rc.d/S*mynet 2>/dev/null")
    return code == 0 and (out or "") ~= ""
end

-- 读取 mynet 防火墙 NAT 状态
local function read_nat_state()
    local fw_dump = util.exec("uci show firewall 2>/dev/null") or ""
    local nat_out, nat_in = false, false

    -- 出站NAT: mynet zone 的 masq 标志
    local zone_sec = fw_dump:match("(firewall%.@zone%[%d+%])%.name='mynet'")
    if zone_sec then
        local masq_pat = zone_sec:gsub("([%[%]])", "%%%1") .. "%.masq='(%d)'"
        nat_out = (fw_dump:match(masq_pat) == "1")
    end

    -- 入站NAT: 检查 mynet→lan 转发规则
    local fwd_map = {}
    for sec, key, val in fw_dump:gmatch("(firewall%.@forwarding%[%d+%])%.(%w+)='([^']+)'") do
        fwd_map[sec] = fwd_map[sec] or {}
        fwd_map[sec][key] = val
    end
    for _, f in pairs(fwd_map) do
        if f.src == "mynet" and f.dest == "lan" then
            nat_in = true
            break
        end
    end

    return nat_out, nat_in
end

function action_service()
    local active_tab = http.formvalue("tab") or "status"
    if active_tab == "peers" then
        http.redirect(disp.build_url("admin/services/mynet/node") .. "?tab=peers")
        return
    end
    local c = auth_or_local()
    local is_guest = c.guest == true
    local enable_out = util.trim(util.exec("/etc/init.d/mynet enabled 2>/dev/null && echo enabled || echo disabled") or "")
    local tun_iface = cfg_m.get_vpn_interface()
    local valid_tabs = { status=true, network=true, log=true, diagnose=true }
    -- 兼容旧 tab 名
    if active_tab == "route" or active_tab == "firewall" then active_tab = "network" end
    if not valid_tabs[active_tab] then active_tab = "status" end

    -- mynetd 核心状态（status 标签展示）
    local mynetd_st, mynetd_pid = sys_m.get_mynetd_status()
    local gw_info = nil
    local remote_monitor_enabled = cfg_m.get_remote_monitor_policy()
    if active_tab == "status" then
        local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
        if b_ok and bridge then
            local st = bridge.status()
            if type(st) == "table" and type(st.data) == "table" then
                gw_info = st.data.gateway
                if mynetd_st ~= "running" then mynetd_st = "running" end
            end
            local rm = bridge.remote_monitor()
            if type(rm) == "table" and rm.success and type(rm.data) == "table" and type(rm.data.enabled) == "boolean" then
                remote_monitor_enabled = rm.data.enabled
            end
        end
    end

    -- 网络相关数据（network 标签按需加载：结构化系统路由 + route.conf + NAT + 防火墙）
    local route_conf, ip_route, os_routes, nat_outbound, nat_inbound, fw_info
    if active_tab == "network" then
        local cur_nid = cfg_m.get_node_id()
        local node_names = node_m.load_node_names(cur_nid)
        local ip_to_node = {}
        if cur_nid and util.int_str(cur_nid) ~= "0" then
            local ep_tree = node_m.get_endpoint_tree(cur_nid, nil, node_names)
            local cur_nid_str = util.int_str(cur_nid)
            if ep_tree and ep_tree.self_node and ep_tree.self_node.virtual_ip then
                ip_to_node[ep_tree.self_node.virtual_ip] = {
                    node_id   = cur_nid_str,
                    node_name = node_names[cur_nid_str] or "",
                }
            end
            for _, ep in ipairs((ep_tree and ep_tree.endpoints) or {}) do
                if ep.virtual_ip and ep.virtual_ip ~= "" then
                    ip_to_node[ep.virtual_ip] = {
                        node_id   = ep.node_id,
                        node_name = ep.node_name or node_names[tostring(ep.node_id)] or "",
                    }
                end
            end
        end
        route_conf = util.trim(util.read_file(util.CONF_DIR .. "/route.conf") or "")
        ip_route   = util.trim(util.exec("ip route show 2>/dev/null") or "")
        os_routes  = node_m.parse_system_routes(ip_route, tun_iface, ip_to_node)
        nat_outbound, nat_inbound = read_nat_state()
        fw_info = sys_m.collect_firewall_info()
    end

    -- Log 数据（log 标签按需加载）
    local log_content, log_path, log_lines
    if active_tab == "log" then
        log_lines   = tonumber(http.formvalue("lines")) or 200
        if log_lines > 1000 then log_lines = 1000 end
        log_path    = util.MYNET_HOME .. "/logs/luci.log"
        log_content = util.trim(util.exec("tail -" .. tostring(log_lines) .. " " .. log_path .. " 2>/dev/null") or "")
    end

    -- Diagnose 数据
    local diag_node_id
    if active_tab == "diagnose" then
        diag_node_id = cfg_m.get_node_id()
    end

    tmpl.render("mynet/service", {
        active_tab             = active_tab,
        vpn_status             = node_m.get_vpn_service_status(),
        vpn_iface              = node_m.get_vpn_interface_status(),
        tun_iface              = tun_iface,
        enable_status          = enable_out,
        user_email             = c.user_email,
        is_guest               = is_guest,
        mynetd_status          = mynetd_st,
        mynetd_pid             = mynetd_pid,
        gw_info                = gw_info,
        remote_monitor_enabled = remote_monitor_enabled,
        -- 网络数据
        route_conf             = route_conf,
        ip_route               = ip_route,
        os_routes              = os_routes,
        nat_outbound           = nat_outbound,
        nat_inbound            = nat_inbound,
        fw_info                = fw_info,
        -- Log 数据
        log_content            = log_content,
        log_path               = log_path,
        log_lines              = log_lines,
        -- Diagnose 数据
        diag_node_id           = diag_node_id,
    })
end

-- 服务操作（POST）
function action_service_op()
    if not require_post() then return end
    local c = auth_or_local()
    if not c then return end

    local service = http.formvalue("service") or "mynet"
    local op      = http.formvalue("op")      or ""
    local tab     = http.formvalue("tab")     or "status"
    local ok_msg, err_msg

    if service == "mynet" then
        local valid_ops = { start=true, stop=true, restart=true, enable=true, disable=true }
        if not valid_ops[op] then
            err_msg = "invalid operation: " .. (op or "nil")
        else
            -- 联动：启动/重启前自动确保防火墙 zone 存在
            if op == "start" or op == "restart" then
                local fw_ok, fw_msg = sys_m.ensure_firewall_zone()
                if not fw_ok then
                    -- 不阻断启动，仅记录警告
                    ok_msg = "⚠ 防火墙自动配置失败: " .. (fw_msg or "") .. "\n"
                end
            end
            if op == "start" or op == "stop" or op == "restart" then
                -- O5：启停改走桥（service）；桥不可用回落 init.d。
                local b_res
                local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
                if mod_ok and bridge then b_res = bridge.service(op) end
                if b_res then
                    if b_res.success then
                        ok_msg = (ok_msg or "") .. "mynet " .. op .. ": ok (bridge)"
                    else
                        err_msg = (b_res.detail or b_res.message or b_res.error or (op .. " failed"))
                    end
                else
                    local res, code = util.exec_status("/etc/init.d/mynet " .. op .. " 2>&1")
                    local detail = util.trim(res or "") ~= "" and util.trim(res) or "ok"
                    ok_msg = (ok_msg or "") .. "mynet " .. op .. ": " .. detail
                    if code ~= 0 then err_msg = ok_msg; ok_msg = nil end
                end
            else
                -- enable/disable（autostart）是 procd 平台操作，仍走 init.d
                local out, code = util.exec_status("/etc/init.d/mynet " .. op .. " 2>&1")
                if code == 0 then ok_msg = (ok_msg or "") .. "mynet " .. op .. " ok"
                else err_msg = util.trim(out or "") .. " (exit " .. tostring(code) .. ")" end
            end
        end
    -- 网络操作（从原 network_op 合并）
    elseif service == "network" then
        if op == "reload_route" then
            -- O5/O1-③：应用 OS 路由/防火墙**唯一路径** = 桥 → Go `apply --auto`
            -- （跨平台能力归 Go）。桥/daemon 不可用即明确报错，不再回落 Lua 脚本。
            local b_res
            local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
            if mod_ok and bridge then b_res = bridge.route_apply() end
            if b_res then
                if b_res.success then
                    ok_msg = "route apply: ok (bridge)"
                else
                    err_msg = (b_res.detail or b_res.message or b_res.error or "route apply failed")
                end
            else
                err_msg = "mynetd/桥 不可用，无法应用路由（请检查服务）"
            end
        elseif op == "fw_repair" or op == "reload_fw" or op == "reload_fw_commit" or op == "fw_apply_masq" then
            local fw_ok, fw_msg = sys_m.repair_firewall()
            if fw_ok then
                ok_msg = "防火墙已重载/修复: " .. (fw_msg or "")
            else
                err_msg = "防火墙修复失败: " .. (fw_msg or "")
            end
        elseif op == "initd_enable" or op == "initd_disable" then
            local action = op == "initd_enable" and "enable" or "disable"
            local out, code = util.exec_status("/etc/init.d/mynet " .. action .. " 2>&1")
            if code == 0 then ok_msg = "autostart " .. action .. "d"
            else err_msg = util.trim(out or "") .. " (exit " .. tostring(code) .. ")" end
        elseif op == "set_nat" then
            -- O5：UCI/fw4 细节收进平台脚本 firewall.mynet；LuCI 只调它（不再内联 uci/nft）。
            -- nat_type 必须白名单（会拼进 shell）。
            local nat_type = http.formvalue("nat_type") or ""
            local val = (http.formvalue("value") == "1") and "1" or "0"
            if nat_type ~= "outbound" and nat_type ~= "inbound" then
                err_msg = "未知的 NAT 类型"
            else
                local out, code = util.exec_status("MYNET_HOME=" .. util.MYNET_HOME .. " sh " .. util.FIREWALL_SCRIPT .. " nat " .. nat_type .. " " .. val .. " 2>&1")
                ok_msg = (nat_type == "outbound" and "出站NAT " or "入站NAT ") .. (val == "1" and "已启用" or "已禁用")
                if code ~= 0 then
                    err_msg = ok_msg .. (util.trim(out or "") ~= "" and ("：" .. util.trim(out)) or "")
                    ok_msg = nil
                end
            end
        elseif op == "fw_setup" then
            local fw_ok, fw_msg = sys_m.ensure_firewall_zone()
            if fw_ok then
                ok_msg = "防火墙配置完成: " .. (fw_msg or "")
            else
                err_msg = "防火墙配置失败: " .. (fw_msg or "")
            end
        elseif op == "fw_teardown" then
            local fw_ok, fw_msg = sys_m.remove_firewall_zone()
            if fw_ok then
                ok_msg = "防火墙已清除: " .. (fw_msg or "")
            else
                err_msg = "防火墙清除失败: " .. (fw_msg or "")
            end
        else
            err_msg = "invalid network operation"
        end
    else
        err_msg = "invalid service"
    end

    -- AJAX 请求返回 JSON
    if http.formvalue("_ajax") == "1" then
        if err_msg then
            json_err(err_msg)
        else
            json_ok({ success = true, message = ok_msg or "ok" })
        end
        return
    end

    -- 按需加载网络数据
    local route_conf, ip_route, nat_outbound, nat_inbound, fw_info
    if tab == "network" or tab == "route" or tab == "firewall" then
        tab = "network"  -- 兼容旧 tab 名
        route_conf      = util.trim(util.read_file(util.CONF_DIR .. "/route.conf") or "")
        ip_route        = util.trim(util.exec("ip route show 2>/dev/null") or "")
        nat_outbound, nat_inbound = read_nat_state()
        fw_info = sys_m.collect_firewall_info()
    end

    tmpl.render("mynet/service", {
        active_tab         = tab,
        vpn_status         = node_m.get_vpn_service_status(),
        vpn_iface          = node_m.get_vpn_interface_status(),
        enable_status      = util.trim(util.exec("/etc/init.d/mynet enabled 2>/dev/null && echo enabled || echo disabled") or ""),
        op_result          = { ok = (err_msg == nil), msg = err_msg or ok_msg or "" },
        user_email         = c.user_email,
        is_guest           = (c.guest == true),
        -- 网络数据
        route_conf          = route_conf,
        ip_route            = ip_route,
        nat_outbound        = nat_outbound,
        nat_inbound         = nat_inbound,
        fw_info             = fw_info,
    })
end

-- 网络管理页（重定向到 Operations 页）
function action_network()
    local c = auth_or_local()
    if not c then return end
    local tab = http.formvalue("tab") or "route"
    http.redirect(disp.build_url("admin/services/mynet/service") .. "?tab=" .. tab)
end

-- 日志页（从 Operations 提取为独立页面）
function action_log()
    local lines = http.formvalue("lines") or ""
    local qs = "tab=log"
    if lines ~= "" then qs = qs .. "&lines=" .. lines end
    http.redirect(disp.build_url("admin/services/mynet/service") .. "?" .. qs)
end

-- ─────────────────────────────────────────────────────────────
-- AJAX / JSON API Actions
-- ─────────────────────────────────────────────────────────────

function api_get_status()
    if not require_local_api() then return end

    local node_id = cfg_m.get_node_id()
    -- 状态优先检测 gnb 进程（直接启动模式），其次回落到 init.d 服务
    local gnb_running = node_id and node_id ~= "0" and node_m.gnb_is_running(node_id)
    local vpn_status
    if gnb_running then
        vpn_status = "running"
    else
        vpn_status = node_m.get_vpn_service_status()
    end

    -- O5：概览页额外从**桥**取一份「实际」daemon/transport 状态
    -- （LuCI → ubus mynet.status → 本机 mynetd localapi）。
    -- 附加字段，独立 pcall：桥/ daemon 不在时不影响上面旧字段。
    local bridge
    local ok, res = pcall(function()
        return require("luci.model.mynet.bridge").status()
    end)
    if ok and type(res) == "table" and res.data then
        bridge = res.data
    end

    json_ok({
        success    = true,
        vpn_status = vpn_status,
        vpn_iface  = node_m.get_vpn_interface_status(),
        zone       = cfg_m.load_current_zone(),
        node_id    = node_id,
        bridge     = bridge,
    })
end

-- 异步拉取节点详情（Name / Virtual IP），带 5 分钟文件缓存
-- 仅在线模式（非 guest）才调用远程 API
function api_get_node_info()
    if not require_local_api() then return end

    -- guest/local 模式不走远程 API
    local c = auth_or_local()
    if c.guest then
        json_ok({ success = false, message = "guest mode" }); return
    end

    local node_id = cfg_m.get_node_id()
    if not node_id or node_id == "0" then
        json_ok({ success = false, message = "node_id not configured" }); return
    end

    local cache_file = "/tmp/mynet_node_info_" .. node_id .. ".cache"
    local cached_raw = util.read_file(cache_file) or ""
    local ts_str, json_str = cached_raw:match("^(%d+)\n(.+)$")
    if json_str and (os.time() - (tonumber(ts_str) or 0)) < 300 then
        -- 缓存未过期，直接返回
        http.prepare_content("application/json")
        http.write(json_str)
        return
    end

    -- 缓存过期或不存在，调用远程 API
    local info, err = node_m.get_single_node(node_id)
    if err or not info then
        json_ok({ success = false, message = err or "fetch failed" }); return
    end

    local resp = { success = true, data = info }
    local resp_json = util.json_encode(resp)
    util.write_file(cache_file, tostring(os.time()) .. "\n" .. resp_json)
    http.prepare_content("application/json")
    http.write(resp_json)
end

function api_get_nodes()
    if not require_api_auth() then return end

    local page     = tonumber(http.formvalue("page"))     or 1
    local per_page = tonumber(http.formvalue("per_page")) or 20
    local data, err = node_m.get_nodes(page, per_page)
    if err then json_err(err); return end

    json_ok({ success = true, data = data })
end

function api_get_zones()
    if not require_api_auth() then return end

    local zones, err = zone_m.get_zones()
    if err then json_err(err); return end
    json_ok({ success = true, data = zones })
end

-- O5（D1/D2/D3）：VPN 启停改走桥（LuCI → ubus mynet.service → mynetd → 执行器 → /etc/init.d/mynet）。
-- 桥不可用（模块/daemon 不在）时**回落**旧直调路径 —— 两者最终都走同一个 procd init，行为等价。
-- 返回 (ok, code, detail)。
local function vpn_lifecycle(action)
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if mod_ok and bridge then
        local res = bridge.service(action)
        if res then
            if res.success then
                local out = (type(res.data) == "table" and res.data.stdout) or ""
                return true, 0, util.trim(out)
            end
            local detail = res.detail or res.message or res.error or ""
            return false, res.status or 1, util.trim(tostring(detail))
        end
    end
    local out, code
    if action == "start" then
        out, code = node_m.start_vpn()
    elseif action == "stop" then
        out, code = node_m.stop_vpn()
    else
        out, code = node_m.restart_vpn()
    end
    return code == 0, code, util.trim(out or "")
end

function api_vpn_start()
    if not require_post() then return end
    if not require_local_api() then return end

    local ok, code, detail = vpn_lifecycle("start")
    if ok then
        json_ok({ success = true, message = "VPN started" })
    else
        json_ok({ success = false, message = _svc_error_hint(detail, "start"), detail = detail, code = code })
    end
end

function api_vpn_stop()
    if not require_post() then return end
    if not require_local_api() then return end

    local ok, code, detail = vpn_lifecycle("stop")
    if ok then
        json_ok({ success = true, message = "VPN stopped" })
    else
        json_ok({ success = false, message = "Stop failed (code=" .. tostring(code) .. ")", detail = detail, code = code })
    end
end

function api_vpn_restart()
    if not require_post() then return end
    if not require_local_api() then return end

    local ok, code, detail = vpn_lifecycle("restart")
    if ok then
        json_ok({ success = true, message = "VPN restarted" })
    else
        json_ok({ success = false, message = _svc_error_hint(detail, "restart"), detail = detail, code = code })
    end
end

function api_node_refresh_config()
    if not require_post() then return end
    if not require_api_auth() then return end

    local node_id = parse_node_id()
    if not node_id then return end
    local config_type = http.formvalue("type") or "all"

    if config_type == "all" then
        -- O5：刷新全部配置唯一走桥（keys ensure/sync + pull）；桥不可用即 fail-closed，不再回落 Lua 双写。
        local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
        if mod_ok and bridge then
            local res = bridge.prepare()
            if res then
                if res.success then
                    json_ok({ success = true, method = "bridge" })
                else
                    json_ok({ success = false, method = "bridge",
                              errors = { res.detail or res.message or res.error or "refresh failed" } })
                end
                return
            end
        end
        json_ok({ success = false, method = "bridge",
                  errors = { "mynetd 本地桥不可用，无法刷新全部配置（请检查 mynetd 服务）" } })
    else
        local res = node_m.refresh_single_config(node_id, config_type)
        json_ok({ success = res.ok, file = res.file, error = res.error })
    end
end

-- 保存私钥 API（POST: node_id, key_hex）
function api_node_save_key()
    if not require_post() then return end
    if not require_api_auth() then return end

    local node_id = parse_node_id()
    if not node_id then return end
    local key_hex = util.trim(http.formvalue("key_hex") or "")
    if not util.validate_hex(key_hex, 128) then json_err("key_hex must be 128 hex chars"); return end

    -- 1. 写入私钥
    local ok, err = node_m.save_private_key(node_id, key_hex)
    if not ok then json_err(err or "save private key failed"); return end

    -- 2. 从服务器下载并写入公钥
    local pub_hex, pub_err = node_m.fetch_server_public_key(node_id)
    if not pub_hex then
        -- 公钥拉取失败不阻断，返回警告信息
        json_ok({ success = true,
                  message = "private key saved; could not fetch public key from server: " .. (pub_err or "unknown"),
                  pub_warn = true })
        return
    end

    json_ok({ success = true,
              message = "private key saved; public key fetched from server",
              pub_hex = pub_hex })
end

-- 切换节点 API（POST: node_id）

-- O5：从桥的 identity 取当前 tenant（active/切换需要它；Go 的 mode.json 是权威）
local function _bridge_tenant()
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not mod_ok or not bridge then return nil end
    local res = bridge.identity()
    if res and res.data and res.data.tenant_id and res.data.tenant_id ~= "" then
        return res.data.tenant_id
    end
    return nil
end

function api_node_switch()
    if not require_post() then return end
    if not require_api_auth() then return end

    local node_id = parse_node_id()
    if not node_id then return end

    -- O5：切节点唯一走桥（active setup_only + switch-node）；桥不可用即 fail-closed。
    local tenant = _bridge_tenant()
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not mod_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法切换节点", 503); return
    end
    if not tenant then
        json_err("无法从 mynetd 读取当前网络区，请先通过向导绑定", 400); return
    end
    local res, berr = bridge.active({ tenant = tenant, node = util.int_str(node_id), setup_only = true })
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    if res.success then
        bridge.switch_node(util.int_str(node_id))
        json_ok({ success = true, message = "node switched to " .. util.int_str(node_id),
                  redirect = disp.build_url("admin/services/mynet/node"), method = "bridge" })
    else
        json_ok({ success = false, method = "bridge",
                  message = (res.detail or res.message or res.error or "switch failed") })
    end
end

-- 生成 GNB 密钥对 API（POST: node_id）
-- O5：唯一走桥（bridge.keys generate + bridge.prepare 同步公钥与配置），不再由 Lua 调 gnb_crypto 或直写私钥。
function api_node_gen_key()
    if not require_post() then return end
    if not require_api_auth() then return end

    local node_id = parse_node_id()
    if not node_id then return end

    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法生成密钥对", 503); return
    end

    local nid_str = util.int_str(node_id)
    local res, berr = bridge.keys({ generate = true, node_id = nid_str })
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    if not res.success then
        json_err(res.detail or res.message or res.error or "keygen failed", 500); return
    end
    local pub_hex = (type(res.data) == "table" and (res.data.public_hex or res.data.pub_hex)) or ""

    local prep, perr = bridge.prepare()
    if not prep or not prep.success then
        local msg = (prep and (prep.detail or prep.message or prep.error)) or tostring(perr or "sync failed")
        json_err("private key generated locally via bridge, but upload/sync failed: " .. tostring(msg), 502); return
    end

    json_ok({
        success = true,
        message = "key pair generated and uploaded",
        pub_hex = pub_hex,
        method  = "bridge",
    })
end

-- 保存节点配置文件（address.conf / route.conf / node.conf）
-- O5：在线模式（Go mode.json form=online）配置由 mynetd 统一维护，禁止 Lua 手改；仅 Guest/离线模式允许。
function api_node_save_config()
    if not require_post() then return end
    if not require_local_api() then return end

    local mi = util.load_mode_info and util.load_mode_info() or nil
    if mi and mi.form == "online" then
        json_err("在线模式配置由 mynetd 统一维护，请使用「刷新全部配置」同步，禁止直接手改", 409); return
    end

    local config_type = http.formvalue("config_type") or ""
    local content     = http.formvalue("content") or ""

    local valid_types = { address = true, route = true, node = true }
    if not valid_types[config_type] then
        json_err("invalid config_type: must be address, route, or node"); return
    end

    local node_id = cfg_m.get_node_id()
    local has_node = node_id and util.int_str(node_id) ~= "0"

    -- node.conf 特殊处理：从内容中提取 nodeid，支持无节点时的初始化
    if config_type == "node" then
        local extracted_nid = content:match("^%s*nodeid%s+(%d+)")
                           or content:match("\n%s*nodeid%s+(%d+)")
        if not extracted_nid or extracted_nid == "" then
            json_err("node.conf must contain a 'nodeid' line"); return
        end
        local extracted_num = tonumber(extracted_nid)
        if not extracted_num or extracted_num <= 0 then
            json_err("invalid nodeid value"); return
        end

        if not has_node then
            -- 首次设置：写入 node.conf，并自动同步 mynet.conf / UCI 接口
            local nid_str = util.int_str(extracted_num)
            local ok, werr, target = node_m.write_local_config(extracted_num, "node", content)
            if not ok then
                json_err("write failed: " .. (werr or "unknown")); return
            end
            json_ok({ success = true, message = "node.conf saved, node set to #" .. nid_str,
                       path = target, node_id_set = nid_str })
            return
        else
            -- 已有节点：检查 nodeid 一致性
            local cur_nid_str = util.int_str(node_id)
            local ext_nid_str = util.int_str(extracted_num)
            local warning = nil
            if cur_nid_str ~= ext_nid_str then
                warning = "node.conf nodeid (" .. ext_nid_str .. ") does not match current node (" .. cur_nid_str .. ")"
            end
            local ok, werr, target = node_m.write_local_config(node_id, "node", content)
            if not ok then
                json_err("write failed: " .. (werr or "unknown")); return
            end
            local resp = { success = true, message = "node.conf saved", path = target }
            if warning then resp.warning = warning end
            json_ok(resp)
            return
        end
    end

    -- address.conf / route.conf 需要已有节点
    if not has_node then
        json_err("no node configured – save node.conf first"); return
    end

    -- route.conf 验证：第一条记录的 nodeid 应与当前节点一致
    local warning = nil
    if config_type == "route" then
        local cur_nid_str = util.int_str(node_id)
        for line in content:gmatch("[^\n]+") do
            local stripped = line:gsub("#.*$", ""):match("^%s*(.-)%s*$")
            if stripped ~= "" then
                local first_field = stripped:match("^([^|]+)")
                if first_field then
                    first_field = first_field:match("^%s*(.-)%s*$")
                    if first_field ~= cur_nid_str then
                        warning = "route.conf first record node (" .. first_field .. ") does not match current node (" .. cur_nid_str .. ")"
                    end
                end
                break
            end
        end
    end

    local ok, werr, target_path = node_m.write_local_config(node_id, config_type, content)
    if not ok then
        json_err("write failed: " .. (werr or "unknown")); return
    end

    local resp = { success = true, message = config_type .. ".conf saved", path = target_path }
    if warning then resp.warning = warning end
    json_ok(resp)
end

local function write_import_upload(raw, prefix)
    local path, code = util.exec_status("mktemp " .. util.shell_escape("/tmp/" .. prefix .. "XXXXXX"))
    path = util.trim(path or "")
    if code ~= 0 or not path:match("^/tmp/" .. prefix .. "[%w]+$") then
        return nil, "cannot create upload file"
    end
    local ok, err = util.write_file_secure(path, raw)
    if not ok then os.remove(path); return nil, err or "cannot write upload file" end
    return path
end

-- 导入配置包（两阶段：step=preview 或 step=apply）
function api_node_import_config()
    if not require_post() then return end
    if not require_local_api() then return end

    local step = http.formvalue("step") or "preview"

    if step == "preview" then
        -- 接收 base64 编码的压缩包
        local b64_data = http.formvalue("file_data") or ""
        local filename = http.formvalue("filename") or ""
        if b64_data == "" then
            json_err("no file data"); return
        end
        -- 限制大小（base64 最大 ~1MB）
        if #b64_data > 1048576 then
            json_err("file too large (max 1MB)"); return
        end
        -- 验证文件后缀
        local ext = filename:lower()
        if not (ext:match("%.tar%.gz$") or ext:match("%.tgz$")
             or ext:match("%.gz$") or ext:match("%.zip$")) then
            json_err("unsupported format (need .tar.gz/.tgz/.gz/.zip)"); return
        end

        local nixio = require("nixio")
        local raw = nixio.bin.b64decode(b64_data)
        if not raw or #raw == 0 then
            json_err("base64 decode failed"); return
        end

        local tmp_file, upload_err = write_import_upload(raw, "mynet_node_upload_")
        if not tmp_file then json_err(upload_err, 500); return end
        local preview, err = node_m.import_preview(tmp_file, filename)
        os.remove(tmp_file)
        if not preview then json_err(err or "preview failed"); return end
        preview.success = true
        json_ok(preview)

    elseif step == "apply" then
        local tmp_dir  = http.formvalue("tmp_dir") or ""
        local node_id  = http.formvalue("node_id") or ""
        if not tmp_dir:match("^/tmp/mynet_node_import_[%w]+$") then
            json_err("invalid tmp_dir"); return
        end
        if not node_id:match("^%d+$") then
            json_err("invalid node_id"); return
        end

        local ok, err = node_m.import_apply(tmp_dir, node_id)
        if not ok then
            json_err(err or "import failed"); return
        end
        json_ok({ success = true, node_id = node_id, warning = err,
                   message = "Config imported for node #" .. node_id })
    else
        json_err("invalid step: must be 'preview' or 'apply'")
    end
end

-- ─────────────────────────────────────────────────────────────
-- Pre-flight 校验 + 服务状态 API
-- ─────────────────────────────────────────────────────────────

function api_preflight()
    if not require_local_api() then return end
    local node_id = parse_node_id(true) or cfg_m.get_node_id()
    if not node_id then json_err("node_id required"); return end
    local result = node_m.preflight_check(node_id)
    json_ok({ success = true, data = result })
end

function api_svc_state()
    if not require_local_api() then return end
    local s = node_m.get_svc_state()
    json_ok({ success = true, data = s })
end

-- ─────────────────────────────────────────────────────────────
-- Dashboard 统计 API（Phase 4.1）
-- ─────────────────────────────────────────────────────────────

function api_dashboard_stats()
    if not require_local_api() then return end

    local node_id = cfg_m.get_node_id()
    local metrics = sys_m.collect_metrics(node_id)
    local svc     = node_m.get_svc_state()

    -- 快速 gnb peer 查询
    local peer_nodes = {}
    if node_id and util.int_str(node_id) ~= "0" then
        peer_nodes = gnb_ctl_query(node_id) or {}
    end

    json_ok({
        success   = true,
        metrics   = metrics,
        svc_state = svc,
        peers     = #peer_nodes,
        node_id   = node_id,
    })
end

-- ─────────────────────────────────────────────────────────────
-- Service Detail API（Phase 4.2 — 日志 + 进程信息）
-- ─────────────────────────────────────────────────────────────

function api_service_detail()
    if not require_local_api() then return end

    local node_id = cfg_m.get_node_id()
    local svc     = node_m.get_svc_state()
    local preflight = nil
    if node_id then
        preflight = node_m.preflight_check(node_id)
    end

    -- gnb 进程信息
    local gnb_info = {}
    if node_id and node_m.gnb_is_running(node_id) then
        local pidfile = util.GNB_CONF_DIR .. "/" .. util.int_str(node_id) .. "/gnb.pid"
        local pid_str = util.trim(util.read_file(pidfile) or "")
        gnb_info.pid = pid_str
        -- 进程运行时长
        local ps_out = util.trim(util.exec("ps -o etime= -p " .. pid_str .. " 2>/dev/null") or "")
        gnb_info.elapsed = ps_out
        -- RSS 内存
        local rss = util.trim(util.exec("ps -o rss= -p " .. pid_str .. " 2>/dev/null") or "0")
        gnb_info.rss_kb = tonumber(rss) or 0
    end

    json_ok({
        success   = true,
        svc_state = svc,
        preflight = preflight,
        gnb_info  = gnb_info,
        mynetd    = { status = (select(1, sys_m.get_mynetd_status())), pid = (select(2, sys_m.get_mynetd_status())) },
    })
end

-- 日志尾部 API
function api_logs_tail()
    if not require_local_api() then return end
    local lines = tonumber(http.formvalue("lines")) or 100
    if lines > 500 then lines = 500 end

    -- O5/E13：日志改走桥（mynetd `/logs`：内存事件环 + 文件尾，已脱敏）。
    -- 先试试桥；不可用再回落 Lua 的 luci.log（旧路径，逐步退役）。
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if mod_ok and bridge then
        local res = bridge.logs(lines)
        if res and res.success and res.data then
            local buf = {}
            for _, e in ipairs(res.data.events or {}) do
                local lv = (e.level or "")
                local line = string.format("%s %-5s %s %s", e.time or "", lv:upper(),
                    e.comp and ("[" .. e.comp .. "]") or "", e.msg or "")
                if e.attrs and e.attrs ~= "" then line = line .. " " .. e.attrs end
                buf[#buf + 1] = line
            end
            for _, f in ipairs(res.data.files or {}) do
                buf[#buf + 1] = "--- " .. (f.name or "?") .. " ---"
                local t = util.trim(f.text or "")
                if t ~= "" then buf[#buf + 1] = t end
            end
            json_ok({ success = true, log = table.concat(buf, "\n"), path = "mynetd:/api/v1/logs" })
            return
        end
    end

    local log_path = util.MYNET_HOME .. "/logs/luci.log"
    local content = util.trim(util.exec("tail -" .. tostring(lines) .. " " .. log_path .. " 2>/dev/null") or "")
    json_ok({ success = true, log = content, path = log_path })
end

-- ─────────────────────────────────────────────────────────────
-- 配置校验 API（Phase 6）
-- ─────────────────────────────────────────────────────────────

function api_validate_config()
    if not require_local_api() then return end
    local validator = require("luci.model.mynet.validator")
    local result = validator.validate_config()
    json_ok({ success = true, data = result })
end

function api_auto_repair()
    if not require_post() then return end
    if not require_local_api() then return end
    local validator = require("luci.model.mynet.validator")
    local issues = validator.validate_config()
    local repair = validator.auto_repair(issues)
    -- 重新校验修复后的状态
    local after = validator.validate_config()
    json_ok({ success = true, repair = repair, after = after })
end

-- 诊断 API：检查文件完整性、运行测试、GNB 启动状态
function api_diagnose()
    if not require_local_api() then return end

    local checks = {}
    local node_id = cfg_m.get_node_id()
    local all_ok = true

    local function add(name, ok, detail)
        checks[#checks + 1] = { name = name, ok = ok, detail = detail or "" }
        if not ok then all_ok = false end
    end

    -- 1. node_id 已配置
    local has_nid = node_id and util.int_str(node_id) ~= "0"
    add("node_id", has_nid,
        has_nid and ("Node #" .. util.int_str(node_id)) or "not configured in mynet.conf")

    -- 2. GNB 二进制存在
    local gnb_bin = cfg_m.get_gnb_bin()
    local gnb_exists = util.file_exists(gnb_bin)
    add("gnb_binary", gnb_exists,
        gnb_exists and gnb_bin or ("not found: " .. gnb_bin))

    -- 3. gnb_ctl 存在（v2 起归 <prefix>/bin，不再固定 driver/gnb/bin）
    local gnb_ctl = util.gnb_ctl_bin()
    local ctl_exists = gnb_ctl ~= nil
    add("gnb_ctl", ctl_exists,
        ctl_exists and gnb_ctl or "not found in PATH (/usr/bin, /usr/sbin, prefix/bin)")

    if has_nid then
        local n = util.int_str(node_id)
        local ndir = util.GNB_CONF_DIR .. "/" .. n

        -- 4. node.conf
        local nc_path = ndir .. "/node.conf"
        local nc = util.read_file(nc_path) or ""
        add("node.conf", nc ~= "",
            nc ~= "" and nc_path or ("missing: " .. nc_path))

        -- 5. route.conf
        local rc_path = ndir .. "/route.conf"
        local rc = util.read_file(rc_path) or ""
        add("route.conf", rc ~= "",
            rc ~= "" and rc_path or ("missing: " .. rc_path))

        -- 6. address.conf
        local ac_path = ndir .. "/address.conf"
        local ac = util.read_file(ac_path) or ""
        add("address.conf", ac ~= "",
            ac ~= "" and ac_path or ("missing (non-fatal): " .. ac_path))

        -- 7. 私钥
        local pk_path = ndir .. "/security/" .. n .. ".private"
        local pk = util.trim(util.read_file(pk_path) or "")
        local pk_ok = #pk == 128 and pk:match("^[0-9a-fA-F]+$") ~= nil
        add("private_key", pk_ok,
            pk_ok and pk_path or ("missing or invalid: " .. pk_path))

        -- 8. 公钥
        local pub_path = ndir .. "/security/" .. n .. ".public"
        local pub = util.trim(util.read_file(pub_path) or "")
        local pub_ok = #pub == 64 and pub:match("^[0-9a-fA-F]+$") ~= nil
        add("public_key", pub_ok,
            pub_ok and pub_path or ("missing or invalid: " .. pub_path))

        -- 9. peer keys
        local pk_out = util.exec("ls " .. ndir .. "/ed25519/*.public 2>/dev/null | wc -l") or "0"
        local pk_count = tonumber(util.trim(pk_out)) or 0
        add("peer_keys", pk_count > 0,
            pk_count > 0 and (pk_count .. " peer(s)") or "no peer keys")

        -- 10. GNB 进程运行状态
        local running = node_m.gnb_is_running(node_id)
        add("gnb_process", running,
            running and "running" or "not running")

        -- 11. GNB 日志最后几行是否有报错
        local log_path = ndir .. "/gnb.log"
        local log_tail = util.trim(util.exec("tail -20 " .. log_path .. " 2>/dev/null") or "")
        local has_error = log_tail:lower():find("error") or log_tail:lower():find("fatal")
        add("gnb_log", not has_error,
            has_error and "errors found in gnb.log" or (log_tail ~= "" and "no errors in last 20 lines" or "no log file"))
    end

    -- 12. kmod-tun
    local tun_ok = util.file_exists("/dev/net/tun")
    if not tun_ok then
        local lsmod = util.trim(util.exec("lsmod 2>/dev/null | grep -w tun") or "")
        tun_ok = lsmod ~= ""
    end
    add("kmod_tun", tun_ok,
        tun_ok and "ok" or "/dev/net/tun missing")

    -- 13. init.d mynet
    local initd_ok = util.file_exists("/etc/init.d/mynet")
    add("init_script", initd_ok,
        initd_ok and "/etc/init.d/mynet" or "missing")

    -- 14. mynetd 本地桥与网关 WS 连接态
    local gw_ok, gw_detail = false, "mynetd bridge unavailable"
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if b_ok and bridge then
        local st = bridge.status()
        if type(st) == "table" and type(st.data) == "table" and type(st.data.gateway) == "table" then
            gw_ok = st.data.gateway.connected == true
            if gw_ok then
                gw_detail = "connected (" .. tostring(st.data.gateway.gateway or "") .. ")"
            else
                gw_detail = "disconnected: " .. tostring(st.data.gateway.last_error or "not ready")
            end
        end
    end
    add("mynetd_gateway", gw_ok, gw_detail)

    -- 15. Go 执行器 mynet check（核验 back_pub_hex / 0600 私钥 / gnb 同批性）
    local mynet_bin = util.file_exists("/usr/sbin/mynet") and "/usr/sbin/mynet" or "/opt/mynet/bin/mynet"
    if util.file_exists(mynet_bin) then
        local chk_out, chk_code = util.exec_status("MYNET_HOME='" .. util.MYNET_HOME .. "' " .. mynet_bin .. " check 2>&1")
        add("mynet_check", chk_code == 0, util.trim(chk_out or ""))
    end

    -- GNB 日志尾部（供前端显示）
    local gnb_log_tail = ""
    if has_nid then
        local log_path = util.GNB_CONF_DIR .. "/" .. util.int_str(node_id) .. "/gnb.log"
        gnb_log_tail = util.trim(util.exec("tail -30 " .. log_path .. " 2>/dev/null") or "")
    end

    json_ok({
        success  = true,
        all_ok   = all_ok,
        checks   = checks,
        gnb_log  = gnb_log_tail,
    })
end

-- ─────────────────────────────────────────────────────────────
-- GNB Monitor Actions
-- ─────────────────────────────────────────────────────────────

function action_gnb_monitor()
    local c = auth_or_local()
    if not c then return end
    http.redirect(disp.build_url("admin/services/mynet/node") .. "?tab=peers")
end

function api_gnb_monitor_data()
    if not require_local_api() then return end

    local node_id = cfg_m.get_node_id()
    local gnb_ctl  = util.gnb_ctl_bin()

    if not node_id or util.int_str(node_id) == "0" then
        json_ok({ success = false, message = "No node_id configured" })
        return
    end
    if not gnb_ctl then
        json_ok({ success = false, message = "gnb_ctl not found in PATH" })
        return
    end

    local nodes, _, query_err = gnb_ctl_query(node_id)
    if not nodes then
        json_err(query_err or "GNB monitor unavailable", 503)
        return
    end

    local node_names = node_m.load_node_names(node_id)
    -- 序列化供 JSON（latency 转 ms）
    local result = {}
    for _, n in ipairs(nodes) do
        local lat = n.ipv4_latency > 0 and n.ipv4_latency or n.ipv6_latency
        table.insert(result, {
            node_id      = n.node_id,
            node_name    = node_names[tostring(n.node_id)],
            tun_ipv4     = n.tun_ipv4,
            tun_ipv6     = n.tun_ipv6,
            wan_ipv4     = n.wan_ipv4,
            wan_ipv6     = n.wan_ipv6,
            latency_ms   = lat > 0 and string.format("%.1f", lat / 1000.0) or nil,
            conn_status  = n.conn_status,
            in_bytes     = n.in_bytes,
            out_bytes    = n.out_bytes,
            avail_addrs  = n.avail_addrs,
            detect_count = n.detect_count,
            is_local     = n.is_local,
        })
    end
    json_ok({ success = true, ts = os.time(), nodes = result,
        endpoint_tree = node_m.get_endpoint_tree(node_id, nodes, node_names) })
end

-- ─────────────────────────────────────────────────────────────
-- UTC 加速配置与对端连接选择 API（唯一走桥）
-- ─────────────────────────────────────────────────────────────

local function _bridge_err_msg(res, fallback)
    if type(res) ~= "table" then return fallback end
    if type(res.detail) == "string" and res.detail:match("^%s*{") then
        local up = util.json_decode(res.detail)
        if type(up) == "table" and type(up.message) == "string" and up.message ~= "" then
            return up.message
        end
    end
    return (res.message and res.message ~= "" and res.message)
        or (res.detail and res.detail ~= "" and res.detail)
        or (res.error and res.error ~= "" and res.error)
        or fallback
end

function api_utc_status()
    if not require_local_api() then return end
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用", 503); return
    end
    local st, serr = bridge.utc_status()
    if not st then
        json_err("mynetd 本地桥不可用：" .. tostring(serr or "offline"), 503); return
    end
    if not st.success then
        json_err(_bridge_err_msg(st, "utc status failed"), 500); return
    end
    local pr = bridge.utc_pairs()
    local pairs_list = (type(pr) == "table" and pr.success and type(pr.data) == "table" and pr.data.pairs) or {}
    json_ok({ success = true, status = st.data, pairs = pairs_list, method = "bridge" })
end

function api_utc_accel_toggle()
    if not require_post() then return end
    if not require_local_api() then return end
    local v = util.trim(http.formvalue("enabled") or "")
    if v ~= "1" and v ~= "0" and v ~= "true" and v ~= "false" then
        json_err("invalid enabled: expected 1/0 or true/false", 400); return
    end
    local enabled = (v == "1" or v == "true")
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法变更 UTC 加速状态", 503); return
    end
    local res, berr = bridge.utc_accel_set(enabled)
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    if not res.success then
        json_err(_bridge_err_msg(res, "utc accel update failed"), res.status or 500); return
    end
    json_ok({ success = true, enabled = enabled, data = res.data, method = "bridge" })
end

function api_utc_pair_toggle()
    if not require_post() then return end
    if not require_local_api() then return end
    local peer_id = util.trim(http.formvalue("peer_id") or "")
    local intent  = util.trim(http.formvalue("intent") or "")
    if not peer_id:match("^%d+$") or #peer_id > 20 then
        json_err("invalid peer_id", 400); return
    end
    if intent ~= "on" and intent ~= "off" then
        json_err("invalid intent: expected on or off", 400); return
    end
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法变更对端 UTC 连接", 503); return
    end
    local res, berr = bridge.utc_pair_set(peer_id, intent)
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    if not res.success then
        json_err(_bridge_err_msg(res, "utc pair update failed"), res.status or 500); return
    end
    json_ok({ success = true, peer_id = peer_id, intent = intent, data = res.data, method = "bridge" })
end

-- ─────────────────────────────────────────────────────────────
-- 防火墙管理 API
-- ─────────────────────────────────────────────────────────────

-- 防火墙 Zone 一键配置（创建 zone + forwarding + include）
function api_fw_setup()
    if not require_post() then return end
    if not require_local_api() then return end
    local ok, msg = sys_m.ensure_firewall_zone()
    json_ok({ success = ok, message = msg or "" })
end

-- 防火墙 Zone 清除
function api_fw_teardown()
    if not require_post() then return end
    if not require_local_api() then return end
    local ok, msg = sys_m.remove_firewall_zone()
    json_ok({ success = ok, message = msg or "" })
end

-- 防火墙 masq 规则重新应用
function api_fw_apply_masq()
    if not require_post() then return end
    if not require_local_api() then return end
    local ok, msg = sys_m.repair_firewall()
    json_ok({ success = ok, message = msg or "" })
end

-- ─────────────────────────────────────────────────────────────
-- Proxy 分流管理 API / Page
-- ─────────────────────────────────────────────────────────────

function action_plugin()
    local c = auth_or_local()
    if not c then return end

    local mynetd_st, mynetd_pid = sys_m.get_mynetd_status()
    local gw_info = nil
    local metrics = nil
    local remote_monitor_enabled = cfg_m.get_remote_monitor_policy()

    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if b_ok and bridge then
        local st = bridge.status()
        if type(st) == "table" and type(st.data) == "table" then
            gw_info = st.data.gateway
            if mynetd_st ~= "running" then mynetd_st = "running" end
        end
        local mr = bridge.metrics()
        if type(mr) == "table" and type(mr.data) == "table" and type(mr.data.stdout) == "string" then
            metrics = util.json_decode(mr.data.stdout)
        end
        local rm = bridge.remote_monitor()
        if type(rm) == "table" and rm.success and type(rm.data) == "table" and type(rm.data.enabled) == "boolean" then
            remote_monitor_enabled = rm.data.enabled
        end
    end

    if not metrics then
        local ok_m, local_m = pcall(sys_m.collect_metrics, cfg_m.get_node_id())
        if ok_m and type(local_m) == "table" then
            metrics = local_m
        end
    end

    tmpl.render("mynet/plugin", {
        is_guest               = (c.guest == true),
        mynetd_status          = mynetd_st,
        mynetd_pid             = mynetd_pid,
        gw_info                = gw_info,
        metrics                = metrics,
        remote_monitor_enabled = remote_monitor_enabled,
    })
end

function api_remote_monitor_toggle()
    if not require_post() then return end
    if not require_local_api() then return end
    local v = util.trim(http.formvalue("enabled") or "")
    local enabled = (v == "1" or v == "true")
    -- O5：远程监控策略唯一走桥（mynetd localapi 写 conf/mynetd.json）；桥不可用即 fail-closed。
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法保存远程监控策略", 503); return
    end
    local res, berr = bridge.remote_monitor_set(enabled)
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    if not res.success then
        json_err(res.detail or res.message or res.error or "save policy failed", 500); return
    end
    local actual = (type(res.data) == "table" and type(res.data.enabled) == "boolean") and res.data.enabled or enabled
    json_ok({ success = true, enabled = actual, method = "bridge" })
end

local function manage_system_route(action)
    if not require_local_api() then return end
    local dest = util.trim(http.formvalue("dest") or "")
    local dev = util.trim(http.formvalue("dev") or "")
    local via = util.trim(http.formvalue("via") or "")
    -- O5：系统路由增删唯一走桥（ubus mynet.route-manage → mynetd /api/v1/command → mynet route add|del）。
    local b_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not b_ok or not bridge then
        json_err("mynetd 本地桥不可用，无法变更系统路由", 503); return
    end
    local res, berr = bridge.route_manage(action, dest, via, dev)
    if not res then
        json_err("mynetd 本地桥不可用：" .. tostring(berr or "offline"), 503); return
    end
    local exit_code = type(res.data) == "table" and tonumber(res.data.exit_code) or nil
    if not res.success or (exit_code and exit_code ~= 0) then
        local upstream = nil
        if type(res.detail) == "string" and res.detail:match("^%s*{") then
            upstream = util.json_decode(res.detail)
        end
        local err_msg = util.trim(tostring(
            (type(upstream) == "table" and ((upstream.stderr and upstream.stderr ~= "" and upstream.stderr) or (upstream.stdout and upstream.stdout ~= "" and upstream.stdout) or upstream.message))
            or (type(res.data) == "table" and ((res.data.stderr and res.data.stderr ~= "" and res.data.stderr) or res.data.stdout))
            or res.detail or res.message or res.error or "route operation failed"
        ))
        local is_bad_param = (res.error == "bad-param" or res.status == 400 or exit_code == 2
            or (type(upstream) == "table" and tostring(upstream.message or ""):find("exit status 2", 1, true) ~= nil))
        json_err(err_msg ~= "" and err_msg or "route operation failed", is_bad_param and 400 or 500)
        return
    end
    local msg = (type(res.data) == "table" and util.trim(tostring(res.data.stdout or ""))) or ""
    json_ok({ success = true, message = msg, method = "bridge" })
end

function api_os_route_add()
    if not require_post() then return end
    manage_system_route("add")
end

function api_os_route_del()
    if not require_post() then return end
    manage_system_route("del")
end

function action_proxy()
    local c = auth_or_local()
    if not c then return end

    local is_guest = c.guest == true
    if is_guest then
        -- Guest 模式：渲染插件列表页（只读）
        tmpl.render("mynet/proxy", {
            is_guest     = true,
            proxy_status = {},
            proxy_config = {},
        })
        return
    end

    local proxy_m = require("luci.model.mynet.proxy")
    local status  = proxy_m.get_status()
    local config  = proxy_m.load_config()
    local z       = zone_ctx()

    -- 获取本地对端节点列表供 peer 下拉选择
    local node_id = cfg_m.get_node_id()
    local peers   = {}
    if node_id then
        peers = node_m.get_local_peers(node_id)
    end

    tmpl.render("mynet/proxy", {
        is_guest     = false,
        proxy_status = status,
        proxy_config = config,
        zone         = z,
        local_peers  = peers,
        cur_node_id  = node_id,
    })
end

function api_proxy_status()
    if not require_local_api() then return end

    local proxy_m = require("luci.model.mynet.proxy")
    local st = proxy_m.get_status()
    json_ok({ success = true, data = st })
end


-- O5：proxy 写路径的公共件。
-- 组装 Go 的 ProxyPolicy（split 由 Go 侧按 region×policy 解算；这里只给业务参数）。
local function _proxy_policy_from_params(enabled)
    local p = { enabled = enabled and true or false }
    local mode   = http.formvalue("mode") or http.formvalue("proxy_mode")
    local region = http.formvalue("region") or http.formvalue("node_region")
    local pol    = http.formvalue("proxy_policy")
    if mode and mode ~= "" then p.role = mode end
    if region and region ~= "" then p.region = region end
    if pol and pol ~= "" then p.policy = pol end
    local peers = http.formvalue("proxy_peers")
    if peers and peers ~= "" then
        local exits = {}
        for id in peers:gmatch("[^,]+") do
            id = id:match("^%s*(.-)%s*$")
            if id ~= "" then exits[#exits+1] = { node_id = id, enabled = true } end
        end
        if #exits > 0 then p.exits = exits end
    end
    local dns_mode = http.formvalue("dns_mode")
    if dns_mode and dns_mode ~= "" and dns_mode ~= "none" then
        p.dns = { mode = dns_mode }
        local ds = http.formvalue("dns_server")
        if ds and ds ~= "" then p.dns.server = ds end
    end
    return p
end

-- 走桥写 proxy（唯一权威）。返回 (ok, method_or_err) 或 nil（桥不可用 → 调用方回落 Lua）。
local function _proxy_via_bridge(enabled)
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not mod_ok or not bridge then return nil end
    local res = bridge.proxy_set(_proxy_policy_from_params(enabled))
    if not res then return nil end
    if res.success then return true, "bridge" end
    return false, (res.detail or res.message or res.error or "proxy set failed")
end

-- 当前生效的 enabled（读桥；读不到给 nil）
local function _proxy_current_enabled()
    local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
    if not mod_ok or not bridge then return nil end
    local res = bridge.proxy_status()
    if res and res.data and res.data.effective and res.data.effective.policy then
        return res.data.effective.policy.enabled and true or false
    end
    return false
end

function api_proxy_start()
    if not require_post() then return end
    if not require_local_api() then return end
    -- 分流归 Go（本地api 写意图 → apply 落地 → 刷周边）。桥不可用即失败：
    -- 不再回退 Lua 实现 —— 那会成为第二个 writer，与 Go 抢同一套 0xc8/200 对象
    -- （2026-10-11 实测：apply 的清理把 Lua 那份拆掉，代理时通时断）。
    local ok, msg = _proxy_via_bridge(true)
    if ok == nil then json_err("本地桥不可用：" .. tostring(msg)); return end
    if ok then json_ok({ success = true, message = "proxy started", method = msg })
    else json_err(msg) end
end

function api_proxy_stop()
    if not require_post() then return end
    if not require_local_api() then return end
    -- 同 start：桥不可用即失败，不回退 Lua。
    local ok, msg = _proxy_via_bridge(false)
    if ok == nil then json_err("本地桥不可用：" .. tostring(msg)); return end
    if ok then json_ok({ success = true, message = "proxy stopped", method = msg })
    else json_err(msg) end
end

function api_proxy_reload()
    if not require_post() then return end
    if not require_local_api() then return end
    -- 按当前意图重投影（Go 无进程级 reload）。桥不可用即失败，不回退 Lua。
    local cur = _proxy_current_enabled()
    if cur == nil then json_err("无法读取当前代理意图（本地桥不可用）"); return end
    local ok, msg = _proxy_via_bridge(cur)
    if ok then json_ok({ success = true, message = "proxy reloaded", method = msg })
    else json_err(msg) end
end

function api_proxy_enable()
    if not require_post() then return end
    if not require_local_api() then return end
    -- 写走桥（Go 单一权威）。桥不可用即失败，不回退 Lua。
    local ok, msg = _proxy_via_bridge(true)
    if ok == nil then json_err("本地桥不可用：" .. tostring(msg)); return end
    if ok then json_ok({ success = true, message = "proxy enabled", method = msg })
    else json_err(msg) end
end

function api_proxy_disable()
    if not require_post() then return end
    if not require_local_api() then return end
    -- 停用同样走桥（enabled=false）。桥不可用即失败，不回退 Lua。
    local ok, msg = _proxy_via_bridge(false)
    if ok == nil then json_err("本地桥不可用：" .. tostring(msg)); return end
    if ok then json_ok({ success = true, message = "proxy disabled", method = msg })
    else json_err(msg) end
end

function api_proxy_net_detect()
    if not require_local_api() then return end

    local dtype = http.formvalue("type") or "domestic"
    local proxy_m = require("luci.model.mynet.proxy")
    local data, err = proxy_m.net_detect(dtype)
    if data then
        json_ok({ success = true, data = data })
    else
        json_err(err or "detection failed")
    end
end

function api_proxy_net_check()
    if not require_local_api() then return end

    local host = http.formvalue("host") or ""
    local proxy_m = require("luci.model.mynet.proxy")
    local data, err = proxy_m.net_check(host)
    if err then
        json_err(err)
    else
        json_ok({ success = true, data = data })
    end
end

function api_proxy_diagnose()
    if not require_local_api() then return end

    local ip = http.formvalue("ip")
    if not ip or not ip:match("^%d+%.%d+%.%d+%.%d+$") then
        json_err("invalid IPv4 address")
        return
    end

    local proxy_m = require("luci.model.mynet.proxy")
    local result, err = proxy_m.diagnose_ip(ip)
    if result then
        json_ok({ success = true, data = result })
    else
        json_err(err or "diagnose failed")
    end
end

function api_proxy_config()
    if http.getenv("REQUEST_METHOD") == "POST" and not require_post() then return end
    if not require_local_api() then return end

    local proxy_m = require("luci.model.mynet.proxy")
    local method = http.getenv("REQUEST_METHOD")

    if method == "POST" then
        local params = _proxy_params()
        local ok, err = proxy_m.validate_params(params)
        if not ok then json_err(err); return end

        local enabled_s = http.formvalue("proxy_enabled")
        -- O5：保存配置也走桥。enabled 未随表单给时用**当前生效值**（读桥），不猜。
        local enabled
        if enabled_s then
            enabled = (enabled_s == "1" or enabled_s == "true")
        else
            enabled = _proxy_current_enabled()
        end
        -- 写面**只走桥**（Go 单一权威 → localapi 写意图）。桥不可用即失败，不回退 Lua：
        -- 回落会写 proxy_role.conf，那是一份**没人再读的影子配置**（2026-10-11 收口）。
        local bok, bmsg = _proxy_via_bridge(enabled)
        if bok == nil then json_err("本地桥不可用：" .. tostring(bmsg)); return end
        if bok then json_ok({ success = true, message = "config saved", method = bmsg })
        else json_err(bmsg) end
    else
        -- 读面也走桥（localapi GET /plugin/proxy：effective / local / cloud），不再读 Lua conf。
        local mod_ok, bridge = pcall(require, "luci.model.mynet.bridge")
        local res = (mod_ok and bridge) and bridge.proxy_status() or nil
        if not res then json_err("本地桥不可用（代理配置读取）"); return end
        json_ok({ success = true, data = res.data })
    end
end

-- ═════════════════════════════════════════════════════════════
-- GNB 离线（Guest）模式
-- ═════════════════════════════════════════════════════════════

-- Guest 页面（不需要 MyNet 登录）
function action_guest()
    local guest_m = require("luci.model.mynet.guest")
    local g       = guest_m.load_config()
    local gnb_bin = cfg_m.get_gnb_bin()

    tmpl.render("mynet/guest", {
        mode          = cfg_m.get_mode(),
        guest         = g,
        initialized   = guest_m.is_initialized(),
        gnb_installed = util.file_exists(gnb_bin),
    })
end

-- 初始化 Guest 网络
function api_guest_init()
    if not require_post() then return end
    if not check_rate_limit(10, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")

    local count   = tonumber(http.formvalue("node_count"))   or 3
    local name    = http.formvalue("network_name") or "MyNetwork"
    local subnet  = http.formvalue("subnet")       or "10.1.0"
    local port    = tonumber(http.formvalue("listen_port"))   or 9001
    local local_i = tonumber(http.formvalue("local_index"))   or 1
    local start_id = tonumber(http.formvalue("start_id"))
    local index_addr = http.formvalue("index_addr") or ""

    -- 输入清洁
    name = name:gsub("[^%w%s%-_]", ""):sub(1, 32)
    -- index_addr 默认值
    if index_addr == "" then index_addr = "idx.mynet.club:9016" end
    -- index_addr 格式校验: host:port（支持 IP 或域名）
    if not index_addr:match("^[%w%.%-]+:%d+$") then
        json_err("Index address format: host:port (IP or domain)"); return
    end

    local result, err = guest_m.init_network({
        node_count   = count,
        network_name = name,
        subnet       = subnet,
        listen_port  = port,
        local_index  = local_i,
        start_id     = start_id,
        index_addr   = index_addr,
    })
    if err then json_err(err); return end
    json_ok({ success = true, data = result })
end

-- 获取 Guest 节点列表
function api_guest_nodes()
    local guest_m = require("luci.model.mynet.guest")
    local g = guest_m.load_config()
    if not g then json_err("guest mode not initialized"); return end

    -- 检查 GNB 运行状态（pgrep -x 精确匹配二进制名，避免匹配自身）
    local vpn_running = false
    if g.local_node_id then
        local ps = util.trim(util.exec("pgrep gnb 2>/dev/null") or "")
        vpn_running = ps ~= ""
    end

    json_ok({
        success     = true,
        data        = g,
        vpn_running = vpn_running,
    })
end

-- 新增节点
function api_guest_add_node()
    if not require_post() then return end
    if not check_rate_limit(20, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")
    local name = http.formvalue("name")
    if name then name = name:gsub("[^%w%s%-_]", ""):sub(1, 32) end
    local custom_nid = tonumber(http.formvalue("node_id"))

    local node, err = guest_m.add_node(name, custom_nid)
    if err then json_err(err); return end
    -- route.conf 已在 add_node 内更新，同步重新生成 /etc/mynet/conf/route.conf
    local g = guest_m.load_config()
    if g and g.local_node_id then
        node_m.generate_route_conf(g.local_node_id)
    end
    json_ok({ success = true, data = node })
end

-- 删除节点
function api_guest_delete()
    if not require_post() then return end
    if not check_rate_limit(20, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")
    local nid = tonumber(http.formvalue("node_id"))
    if not nid then json_err("missing node_id"); return end

    local ok, err = guest_m.delete_node(nid)
    if err then json_err(err); return end
    -- route.conf 已在 delete_node 内更新，同步重新生成 /etc/mynet/conf/route.conf
    local g = guest_m.load_config()
    if g and g.local_node_id then
        node_m.generate_route_conf(g.local_node_id)
    end
    json_ok({ success = true })
end

-- 导出节点配置包（下载 tar.gz）
function api_guest_export()
    local guest_m = require("luci.model.mynet.guest")
    local nid = tonumber(http.formvalue("node_id"))
    if not nid then json_err("missing node_id"); return end

    local fpath, err = guest_m.export_node_config(nid)
    if err then json_err(err); return end

    local fname = "gnb_node_" .. util.int_str(nid) .. ".tar.gz"
    http.header("Content-Disposition", 'attachment; filename="' .. fname .. '"')
    http.prepare_content("application/gzip")

    local f = io.open(fpath, "rb")
    if f then
        http.write(f:read("*a"))
        f:close()
        os.remove(fpath)
    else
        json_err("read export file failed")
    end
end

-- 启动 Guest GNB
-- 切换 Guest 活跃节点（POST: node_id）
function api_guest_use()
    if not require_post() then return end
    if not check_rate_limit(10, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")
    local node_id = parse_node_id()
    if not node_id then return end

    local g = guest_m.load_config()
    if not g or not g.nodes then
        json_err("guest mode not initialized"); return
    end

    -- 验证 node_id 存在于节点列表中
    local found = false
    for _, n in ipairs(g.nodes) do
        if n.node_id == node_id then found = true; break end
    end
    if not found then json_err("node not found in guest config"); return end

    -- 更新 local_node_id 并标记 is_local
    g.local_node_id = node_id
    for _, n in ipairs(g.nodes) do
        n.is_local = (n.node_id == node_id)
    end
    guest_m.save_config(g)

    -- 重新生成 mynet.conf 指向新节点
    cfg_m.generate_mynet_conf(node_id)

    -- 重新生成 route.conf
    guest_m.ensure_route_conf(node_id)

    json_ok({ success = true, message = "已切换到节点 " .. util.int_str(node_id) })
end

-- 重置 Guest 网络
function api_guest_reset()
    if not require_post() then return end
    if not check_rate_limit(5, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")
    -- 先停止 GNB（多实例安全：按 cmdline 匹配，不 killall）
    os.execute("for p in $(pgrep -f 'gnb -c /etc/mynet' 2>/dev/null); do kill $p 2>/dev/null; done")
    guest_m.reset()
    -- 清除当前节点设置（mynet.conf），避免残留 NODE_ID 导致后续保存 node.conf 出错
    os.execute("rm -f '" .. util.VPN_CONF .. "'")
    json_ok({ success = true })
end

-- 导入配置包（两阶段：step=preview 或 step=apply）
function api_guest_import()
    if not require_post() then return end
    if not check_rate_limit(5, "guest") then
        json_err("rate limit", 429); return
    end
    local guest_m = require("luci.model.mynet.guest")
    local step = http.formvalue("step") or "preview"

    if step == "preview" then
        -- 接收 base64 编码的压缩包
        local b64_data = http.formvalue("file_data") or ""
        local filename = http.formvalue("filename") or ""
        if b64_data == "" then
            json_err("no file data"); return
        end

        -- 限制大小（base64 最大 ~1MB → 原始 ~750KB，对配置包绰绰有余）
        if #b64_data > 1048576 then
            json_err("file too large (max 1MB)"); return
        end

        -- base64 解码（使用 nixio）
        local nixio = require("nixio")
        local raw = nixio.bin.b64decode(b64_data)
        if not raw or #raw == 0 then
            json_err("base64 decode failed"); return
        end
        local tmp_tar, upload_err = write_import_upload(raw, "mynet_guest_upload_")
        if not tmp_tar then json_err(upload_err, 500); return end
        local preview, err = guest_m.import_preview(tmp_tar, filename)
        os.remove(tmp_tar)
        if not preview then json_err(err or "preview failed"); return end
        preview.success = true
        json_ok(preview)

    elseif step == "apply" then
        local tmp_dir = http.formvalue("tmp_dir") or ""
        local node_id = http.formvalue("node_id") or ""
        if not tmp_dir:match("^/tmp/mynet_import_[%w]+$") then
            json_err("invalid tmp_dir"); return
        end
        if not node_id:match("^%d+$") then
            json_err("invalid node_id"); return
        end

        local ok, err = guest_m.import_apply(tmp_dir, node_id)
        if not ok then
            json_err(err or "import failed"); return
        end
        local mode_ok, mode_err = cfg_m.set_mode("guest")
        if not mode_ok then
            json_err("配置已导入，但离线模式保存失败：" .. tostring(mode_err or "write failed")); return
        end
        json_ok({ success = true, node_id = node_id, warning = err })
    else
        json_err("invalid step: must be 'preview' or 'apply'")
    end
end

-- 切换运行模式
function api_set_mode()
    if not require_post() then return end
    if not check_rate_limit(10, "api") then
        json_err("rate limit", 429); return
    end
    local mode = http.formvalue("mode")
    if mode ~= "mynet" and mode ~= "guest" then
        json_err("invalid mode: must be 'mynet' or 'guest'"); return
    end
    cfg_m.set_mode(mode)
    json_ok({ success = true, mode = mode })
end

-- 免账号密码：凭云端签发的一次性 64-hex 引导 Token 认领节点（零用户 JWT 进路由器）
function api_node_claim_token()
    if not require_post() then return end
    if not check_rate_limit(10, "claim") then
        json_err("rate limit exceeded", 429); return
    end
    local token = util.trim(http.formvalue("claim_token") or "")
    local vpn_type = util.trim(http.formvalue("vpn_type") or "gnb")

    if not token:match("^[0-9a-fA-F]+$") or #token ~= 64 then
        json_err("invalid claim_token: expected 64 hex chars", 400); return
    end
    if vpn_type ~= "gnb" and vpn_type ~= "wireguard" then
        json_err("invalid vpn_type: expected gnb or wireguard", 400); return
    end

    local mynet_bin = util.file_exists("/usr/sbin/mynet") and "/usr/sbin/mynet" or "/opt/mynet/bin/mynet"
    if not util.file_exists(mynet_bin) then
        json_err("mynet binary not found", 500); return
    end

    local cmd = "MYNET_HOME='" .. util.MYNET_HOME .. "' " .. mynet_bin
        .. " node claim --token " .. token .. " --vpn-type " .. vpn_type .. " 2>&1"
    local out, code = util.exec_status(cmd)
    if code ~= 0 then
        json_ok({
            success = false,
            message = util.trim(out or "claim failed"),
        })
        return
    end

    cfg_m.set_mode("mynet")
    if util.file_exists("/etc/init.d/mynetd") then
        util.exec_status("/etc/init.d/mynetd restart >/dev/null 2>&1")
    end

    json_ok({
        success  = true,
        message  = "Node claimed successfully",
        output   = util.trim(out or ""),
        redirect = disp.build_url("admin/services/mynet/index"),
    })
end
