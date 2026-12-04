-- Lua 5.1+: lua /path/to/mynet_openwrt/tests/bridge_behavior_test.lua
-- Stub only ubus transport/JSON codec; exercise the actual bridge module.
local root = arg[0]:match('^(.*)/tests/[^/]+$') or '.'
local reply, exit_code, decoded, encoded_args, last_command
local exec_calls = 0
local util = {
    shell_escape = function(s) return "'" .. s:gsub("'", "'\\''") .. "'" end,
    trim = function(s) return s:match('^%s*(.-)%s*$') end,
    exec_status = function(cmd)
        exec_calls = exec_calls + 1
        last_command = cmd
        return reply, exit_code
    end,
    json_decode = function(s)
        assert(s == 'fixture')
        return decoded
    end,
    json_encode = function(args)
        encoded_args = args
        return 'encoded'
    end,
}
package.loaded['luci.model.mynet.util'] = util
local bridge = dofile(root .. '/luasrc/model/mynet/bridge.lua')
local count = 0
local function check(name, fn)
    reply, exit_code, decoded = 'fixture', 0, { success = true, data = {} }
    encoded_args, last_command = nil, nil
    fn()
    count = count + 1
    print('PASS: ' .. name)
end

check('daemon success is available', function()
    assert(bridge.available() == true)
    assert(last_command == "ubus call mynet 'status'")
end)
check('business failure is unavailable and preserved', function()
    decoded = { success = false, error = 'daemon-unavailable' }
    assert(bridge.available() == false)
    local result, err = bridge.status()
    assert(result == decoded and err == nil)
end)
check('connect envelope need not contain data', function()
    decoded = { success = true, stage = 'done', message = 'connected', steps = {} }
    local result, err = bridge.connect()
    assert(result == decoded and err == nil)
end)
check('ubus failure', function()
    reply, exit_code = 'ubus unavailable', 1
    local result, err = bridge.status()
    assert(result == nil and err == reply)
    assert(bridge.available() == false)
end)
check('empty ubus output', function()
    reply = ' \n '
    local result, err = bridge.status()
    assert(result == nil and err == 'empty response')
    assert(bridge.available() == false)
end)
check('malformed JSON', function()
    decoded = nil
    local result, err = bridge.status()
    assert(result == nil and err:find('bad json:', 1, true))
    assert(bridge.available() == false)
end)
for _, value in ipairs({ false, true, 1, 'text', {}, { {} },
    { success = 'true' }, { success = 'false' }, { success = 1 }, { success = 0 } }) do
    check('reject invalid envelope ' .. tostring(value), function()
        decoded = value
        local result, err = bridge.status()
        assert(result == nil and err == 'invalid response envelope')
        assert(bridge.available() == false)
    end)
end
check('unknown method rejected before transport', function()
    local before = exec_calls
    local result, err = bridge.call('route-add')
    assert(result == nil and err == 'unknown-method: route-add')
    assert(exec_calls == before)
end)
check('frozen 27 method names', function()
    local expected = {
        'status', 'node-status', 'nodes', 'identity', 'runtime', 'tenants',
        'wizard-state', 'metrics', 'proxy-status', 'logs', 'remote-monitor',
        'peer-names', 'utc-status', 'utc-pairs',
        'connect', 'apply', 'keys', 'active', 'prepare', 'switch-node',
        'proxy-set', 'service', 'route-apply', 'remote-monitor-set', 'route-manage',
        'utc-accel-set', 'utc-pair-set',
    }
    assert(#bridge.METHODS == #expected)
    for i, name in ipairs(expected) do assert(bridge.METHODS[i] == name) end
end)
check('rpcd String argument compatibility', function()
    bridge.logs(42)
    assert(encoded_args.lines == '42')
    bridge.apply(false)
    assert(encoded_args.start == 'false')
    bridge.keys({ generate = true, node_id = '123' })
    assert(encoded_args.generate == 'true' and encoded_args.node_id == '123')
    bridge.active({ setup_only = false, node = '123' })
    assert(encoded_args.setup_only == 'false' and encoded_args.node == '123')
    bridge.proxy_set({ enabled = true })
    assert(encoded_args.policy == 'encoded')
    bridge.service('reload')
    assert(encoded_args.action == 'reload')
    bridge.remote_monitor_set(false)
    assert(encoded_args.enabled == 'false')
    bridge.route_manage('add', '10.88.0.0/24', '10.182.0.1', 'gnb_tun_16')
    assert(encoded_args.action == 'add' and encoded_args.dest == '10.88.0.0/24'
        and encoded_args.via == '10.182.0.1' and encoded_args.dev == 'gnb_tun_16')
    bridge.utc_accel_set(true)
    assert(encoded_args.enabled == 'true')
    bridge.utc_pair_set('3722810996882027', 'on')
    assert(encoded_args.peer_id == '3722810996882027' and encoded_args.intent == 'on')
end)
print('PASS: ' .. count .. ' bridge behavior cases (mock ubus/codec; not rpcd host validation)')
