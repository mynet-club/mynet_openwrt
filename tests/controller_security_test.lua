local root = arg[1] or "."
local state = {}
local session_fixture = "session-token"
local function reset(method, values)
    state = { method = method or "POST", values = values or { token = session_fixture }, code = 200, calls = {}, removed = {} }
end
local function touch(name) state.calls[#state.calls + 1] = name end
local util = {
    MYNET_HOME = "/test/mynet", GNB_CONF_DIR = "/test/conf/local",
    shell_escape = function(s) return "'" .. tostring(s):gsub("'", "'\\''") .. "'" end,
    trim = function(s) return s:match("^%s*(.-)%s*$") end,
    json_encode = function(v) state.body = v; return "json" end,
    ensure_dir = function() end, load_json_file = function() return nil end,
    save_json_file = function() return true end,
    mynet_bin = function() return state.no_bin and nil or "/usr/sbin/mynet" end,
    int_str = tostring,
    exec_status = function(cmd)
        touch(cmd)
        if cmd:match("^mktemp ") then return "/tmp/mynet_node_upload_ABC123", 0 end
        return state.output or "operation rejected", state.exit or 2
    end,
    write_file_secure = function() touch("write-upload"); return state.write_ok, "write failed" end,
}
local cfg = { get_mode = function() return "guest" end, get_node_id = function() return 123 end,
    get_vpn_interface = function() return "gnb_tun_42" end,
    set_mode = function() touch("set-mode"); return not state.mode_failure, "mode write failed" end,
}
local node = {
    import_apply = function() touch("node-import"); return state.import_ok, state.import_warning or (not state.import_ok and "copy failed" or nil) end,
    import_preview = function() touch("node-preview"); return {tmp_dir="/tmp/mynet_node_import_ABC123",node_id="123"} end,
    refresh_configs_bundle = function() touch("lua-refresh-fallback"); return {ok=true} end,
}
local bridge_mock = {
    route_manage = function(action, dest, via, dev)
        touch("bridge:route-manage:" .. tostring(action) .. ":" .. tostring(dest) .. ":" .. tostring(via or "") .. ":" .. tostring(dev or ""))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = false, error = "bad-param", detail = "invalid dest" }
    end,
    remote_monitor_set = function(enabled)
        touch("bridge:remote-monitor-set:" .. tostring(enabled))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = true, data = { enabled = enabled } }
    end,
    prepare = function()
        touch("bridge:prepare")
        if state.bridge_offline then return nil, "offline" end
        return state.prep_res or state.bridge_res or { success = true }
    end,
    keys = function(fields)
        touch("bridge:keys:" .. tostring(fields and fields.generate) .. ":" .. tostring(fields and fields.node_id))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = true, data = { public_hex = "aabbcc" } }
    end,
    active = function(fields)
        touch("bridge:active:" .. tostring(fields and fields.tenant) .. ":" .. tostring(fields and fields.node or ""))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = true }
    end,
    identity = function()
        if state.bridge_offline then return nil, "offline" end
        return { success = true, data = { tenant_id = "t_99" } }
    end,
    switch_node = function(nid)
        touch("bridge:switch-node:" .. tostring(nid))
        return { success = true }
    end,
    utc_accel_set = function(enabled)
        touch("bridge:utc-accel-set:" .. tostring(enabled))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = true, data = { enabled = enabled } }
    end,
    utc_pair_set = function(peer_id, intent)
        touch("bridge:utc-pair-set:" .. tostring(peer_id) .. ":" .. tostring(intent))
        if state.bridge_offline then return nil, "offline" end
        return state.bridge_res or { success = true, data = { peer_id = peer_id, intent = intent } }
    end,
}
local dispatcher = { context = { authtoken = session_fixture }, build_url = function(s) return "/" .. s end }
local http = {
    getenv = function(k) return k == "REQUEST_METHOD" and state.method or "127.0.0.1" end,
    formvalue = function(k) return state.values[k] end,
    status = function(code) state.code = code end,
    prepare_content = function() end, header = function() end, write = function() end,
    redirect = function(url) state.redirect = url end,
}
package.loaded["luci.http"] = http
package.loaded["luci.template"] = { render = function() touch("render") end }
package.loaded["luci.dispatcher"] = dispatcher
package.loaded["luci.model.mynet.util"] = util
package.loaded["luci.model.mynet.config"] = cfg
package.loaded["luci.model.mynet.node"] = node
package.loaded["luci.model.mynet.bridge"] = bridge_mock
package.loaded["luci.model.mynet.zone"] = {}
package.loaded["luci.model.mynet.credential"] = { load = function() return nil end }
package.loaded["luci.model.mynet.auth"] = { logout = function() touch("logout") end }
package.loaded["luci.model.mynet.system"] = { repair_firewall = function() touch("repair"); return state.repair_ok, "repair rejected" end }
package.loaded["luci.model.mynet.guest"] = { import_apply = function() touch("guest-import"); return state.import_ok, state.import_warning or (not state.import_ok and "copy failed" or nil) end }
package.loaded["nixio"] = { bin = { b64decode = function() return "archive-bytes" end } }
module = function() end
local real_remove = os.remove
os.remove = function(path) state.removed[#state.removed + 1] = path; return true end
local real_execute = os.execute
os.execute = function() error("controller must not execute shell directly in these tests") end
dofile(root .. "/luasrc/controller/mynet.lua")

local writes = {
    "action_logout", "action_zones_select", "action_wizard_select_node", "action_settings_save", "action_service_op",
    "api_vpn_start", "api_vpn_stop", "api_vpn_restart", "api_node_refresh_config", "api_node_save_key", "api_node_switch",
    "api_node_gen_key", "api_node_save_config", "api_node_import_config", "api_auto_repair",
    "api_fw_setup", "api_fw_teardown", "api_fw_apply_masq",
    "api_remote_monitor_toggle", "api_os_route_add", "api_os_route_del",
    "api_utc_accel_toggle", "api_utc_pair_toggle", "api_proxy_start",
    "api_proxy_stop", "api_proxy_reload", "api_proxy_enable", "api_proxy_disable", "api_guest_init", "api_guest_add_node",
    "api_guest_delete", "api_guest_use", "api_guest_reset", "api_guest_import", "api_set_mode", "api_node_claim_token",
}
local assertions = 0
local function check(ok, label) assertions = assertions + 1; assert(ok, label) end
check(_G["api_mynetd_start"] == nil and _G["api_mynetd_stop"] == nil and _G["api_mynetd_restart"] == nil, "removed mynetd lifecycle handlers must stay absent")
check(_G["api_gnb_auto_install"] == nil and _G["api_gnb_install_status"] == nil and _G["api_install_system_deps"] == nil, "removed host installer handlers must stay absent")
for _, name in ipairs(writes) do
    for _, case in ipairs({{"GET", {token=session_fixture}, 405}, {"POST", {}, 403}, {"POST", {token="wrong"}, 403}}) do
        reset(case[1], case[2]); _G[name]()
        check(state.code == case[3] and state.body.success == false and #state.calls == 0, name .. " must reject unsafe request")
    end
end
for _, name in ipairs({"action_login", "api_proxy_config"}) do
    reset("POST", {}); _G[name]()
    check(state.code == 403 and #state.calls == 0, name .. " POST requires token")
end
reset("POST", {}); dispatcher.context.authtoken = nil; api_os_route_add()
check(state.code == 403, "missing session and submitted tokens must not compare equal")
dispatcher.context.authtoken = session_fixture

for _, action in ipairs({"add", "del"}) do
    reset("POST", {token=session_fixture, dest="224.0.0.0/4", via="192.0.2.1", dev="gnb_tun_42"})
    state.bridge_res = { success = false, data = { exit_code = 2, stderr = "protected route" } }
    _G["api_os_route_" .. action]()
    check(state.code == 400 and state.body.success == false, "Go validation failure must propagate via bridge")
    check(#state.calls == 1 and state.calls[1] == "bridge:route-manage:" .. action .. ":224.0.0.0/4:192.0.2.1:gnb_tun_42", "route delegates complete arguments to bridge")
end
reset("POST", {token=session_fixture,dest="192.0.2.0/24",dev="gnb_tun"}); state.bridge_offline = true; api_os_route_add()
check(state.code == 503 and state.body.success == false, "route fails closed when bridge offline")
reset("POST", {token=session_fixture,dest="192.0.2.0/24",dev="gnb_tun"}); state.bridge_res = { success = true, data = { exit_code = 0, stdout = "added" } }; api_os_route_add()
check(state.body.success == true and state.body.message == "added" and state.body.method == "bridge", "successful bridged route result")

reset("POST", {token=session_fixture,enabled="0"}); api_remote_monitor_toggle()
check(state.body.success == true and state.body.enabled == false and state.calls[1] == "bridge:remote-monitor-set:false", "remote monitor toggle delegates to bridge")
reset("POST", {token=session_fixture,enabled="1"}); state.bridge_offline = true; api_remote_monitor_toggle()
check(state.code == 503 and state.body.success == false, "remote monitor toggle fails closed when bridge offline")

reset("POST", {token=session_fixture,enabled="1"}); api_utc_accel_toggle()
check(state.body.success == true and state.body.enabled == true and state.calls[1] == "bridge:utc-accel-set:true", "utc accel toggle delegates to bridge")
reset("POST", {token=session_fixture,enabled="1"}); state.bridge_offline = true; api_utc_accel_toggle()
check(state.code == 503 and state.body.success == false, "utc accel toggle fails closed when bridge offline")
reset("POST", {token=session_fixture,peer_id="3722810996882027",intent="on"}); api_utc_pair_toggle()
check(state.body.success == true and state.calls[1] == "bridge:utc-pair-set:3722810996882027:on", "utc pair toggle delegates to bridge")
reset("POST", {token=session_fixture,peer_id="bad",intent="on"}); api_utc_pair_toggle()
check(state.code == 400 and #state.calls == 0, "utc pair toggle rejects invalid peer_id")
reset("POST", {token=session_fixture,peer_id="3722810996882027",intent="off"}); state.bridge_offline = true; api_utc_pair_toggle()
check(state.code == 503 and state.body.success == false, "utc pair toggle fails closed when bridge offline")

reset("POST", {token=session_fixture,node_id="123",type="all"}); state.bridge_offline = true; util.validate_node_id = function() return true end; api_node_refresh_config()
check(state.body.success == false and state.body.method == "bridge" and #state.calls == 1 and state.calls[1] == "bridge:prepare", "node_config type=all fails closed without Lua fallback")

reset("POST", {token=session_fixture,node_id="123"}); state.bridge_res = { success = true, data = { public_hex = "deadbeef" } }; state.prep_res = { success = true }; api_node_gen_key()
check(state.body.success == true and state.body.pub_hex == "deadbeef" and state.body.method == "bridge" and state.calls[1] == "bridge:keys:true:123" and state.calls[2] == "bridge:prepare", "node_gen_key delegates to bridge.keys + bridge.prepare")
reset("POST", {token=session_fixture,node_id="123"}); state.bridge_offline = true; api_node_gen_key()
check(state.code == 503 and state.body.success == false, "node_gen_key fails closed when bridge offline")

reset("POST", {token=session_fixture,node_id="123"}); state.bridge_offline = true; api_node_switch()
check(state.code == 400 and state.body.success == false, "node_switch fails closed when bridge/tenant unavailable")

reset("POST", {token=session_fixture,zone_id="9007199",redirect_to="/cgi-bin/luci/admin/services/mynet/wizard?tab=node"}); action_zones_select()
check(state.redirect == "/cgi-bin/luci/admin/services/mynet/wizard?tab=node&zone_id=9007199" and #state.calls == 0, "wizard zone select passes zone_id in query without writing zone.json")
reset("POST", {token=session_fixture,zone_id="9007199"}); action_zones_select()
check(state.calls[1] == "bridge:active:9007199:", "non-wizard zone select delegates to bridge.active")

reset("POST", {token=session_fixture,config_type="node",content="nodeid 123"}); util.load_mode_info = function() return { form = "online" } end; api_node_save_config()
check(state.code == 409 and state.body.success == false and #state.calls == 0, "online mode rejects direct Lua node_save_conf with 409")
util.load_mode_info = nil

for _, op in ipairs({"enable", "disable"}) do
    reset("POST", {token=session_fixture,service="mynet",op=op,_ajax="1"}); state.exit=1
    action_service_op(); check(state.body.success == false, "autostart failure is not success")
end
reset("POST", {token=session_fixture,service="network",op="unknown",_ajax="1"}); action_service_op()
check(state.body.success == false and #state.calls == 0, "unknown network op must fail")
for _, op in ipairs({"fw_repair", "reload_fw", "reload_fw_commit", "fw_apply_masq"}) do
    reset("POST", {token=session_fixture,service="network",op=op,_ajax="1"}); action_service_op()
    check(state.body.success == false and state.calls[1] == "repair", "firewall operations use scoped repair and propagate failure")
end
reset("POST", {token=session_fixture,service="network",op="fw_repair",_ajax="1"}); state.repair_ok=true; action_service_op()
check(state.body.success == true, "successful firewall repair")

for _, name in ipairs({"api_node_import_config", "api_guest_import"}) do
    local dir = name == "api_node_import_config" and "/tmp/mynet_node_import_ABC123" or "/tmp/mynet_import_ABC123"
    reset("POST", {token=session_fixture,step="apply",tmp_dir=dir,node_id="123",archive_path="/tmp/mynet_node_upload_1.';id;'",tar_path="/tmp/mynet_import_1.';id;'"})
    _G[name]()
    check(state.body.success == false and #state.removed == 0 and #state.calls == 1, "failed import never executes client cleanup or switches mode")
    reset("POST", {token=session_fixture,step="apply",tmp_dir=dir .. "/../escape",node_id="123"}); _G[name]()
    check(state.body.success == false and #state.calls == 0, "invalid import directory rejected")
end
reset("POST", {token=session_fixture,step="preview",filename="node.tar.gz",file_data="archive"}); api_node_import_config()
check(state.code == 500 and #state.calls == 2 and #state.removed == 1, "upload write failure stops before preview")
reset("POST", {token=session_fixture,step="preview",filename="node.tar.gz",file_data="archive"}); state.write_ok=true; api_node_import_config()
check(state.body.success == true and state.body.archive_path == nil and #state.removed == 1, "preview removes server-owned upload without returning cleanup authority")

reset("POST", {token=session_fixture,step="apply",tmp_dir="/tmp/mynet_import_ABC123",node_id="123"})
state.import_ok=true; state.mode_failure=true; api_guest_import()
check(state.body.success == false and state.body.message:find("mode write failed",1,true), "mode persistence failure must not report import success")
for _, spec in ipairs({{"api_guest_import", "/tmp/mynet_import_ABC123"}, {"api_node_import_config", "/tmp/mynet_node_import_ABC123"}}) do
    reset("POST", {token=session_fixture,step="apply",tmp_dir=spec[2],node_id="123"})
    state.import_ok=true; state.import_warning="cleanup failed"; _G[spec[1]]()
    check(state.body.success == true and state.body.warning == "cleanup failed", "successful import must expose cleanup warning")
end

reset("GET", {tab="peers"}); action_service()
check(state.redirect == "/admin/services/mynet/node?tab=peers", "legacy peers tab redirects")
reset("GET", {}); action_gnb_monitor()
check(state.redirect == "/admin/services/mynet/node?tab=peers", "legacy monitor page redirects")

local registered = {}
entry = function(path, action) registered[action.name or ""] = action.kind; return {} end
call = function(name) return {name=name,kind="call"} end
post = function(name) return {name=name,kind="post"} end
alias = function() return {} end
_ = function(s) return s end
index()
local f = assert(io.open(root .. "/root/usr/share/luci/menu.d/luci-app-mynet.json"))
local menu = f:read("*a"); f:close()
for _, name in ipairs(writes) do
    check(registered[name] == "post", "legacy dispatcher POST registration: " .. name)
    if menu:find('"function": "' .. name .. '"',1,true) then
        check(menu:find('"function": "' .. name .. '",%s*"post": true') ~= nil, "JSON dispatcher POST registration: " .. name)
    end
end
os.remove, os.execute = real_remove, real_execute
print("PASS: controller security and delegation (" .. assertions .. " assertions)")
