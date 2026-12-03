-- Run from repository root: lua tests/config_authority_test.lua (Lua 5.1+).
local real_io, real_os = io, os
local files, objects, reads, commands = {}, {}, {}, {}
io = setmetatable({
    open = function(path, mode)
        assert(mode == 'r', 'status read attempted write')
        reads[#reads + 1] = path
        local value = files[path]
        if value == nil then return nil end
        return { read = function() return value end, close = function() return true end }
    end,
    popen = function() error('status must not search arbitrary runtime directories') end,
}, { __index = real_io })
os = setmetatable({ execute = function(cmd)
    commands[#commands + 1] = cmd
    -- Permit only in-memory answers for layout probing and the mynetd guard.
    assert(cmd:match('^test %-d ') or cmd == 'pidof mynetd >/dev/null 2>&1',
        'unexpected system command: ' .. cmd)
    return false
end }, { __index = real_os })
package.loaded['luci.jsonc'] = { parse = function(s) return objects[s] end }
local util = dofile('luasrc/model/mynet/util.lua')
package.loaded['luci.model.mynet.util'] = util
local cfg = dofile('luasrc/model/mynet/config.lua')
local home, conf = util.MYNET_HOME, util.CONF_DIR
local function json(path, value)
    files[path], objects[path] = path, value
end
local function mode(form, id, driver)
    json(conf .. '/mode.json', {
        mode = form, active = { node_id = id, tenant_id = '16', driver = driver or 'gnb' },
    })
end
local function reset()
    files, objects, reads, commands = {}, {}, {}, {}
    files[util.VPN_CONF] = 'NODE_ID="999"\nVPN_INTERFACE="old_tun"\nVPN_TYPE="wireguard"\n'
    json(util.CONFIG_FILE, { mode = 'guest' })
    json(util.ZONE_FILE, { zone_id = '99', zone_name = 'Stale zone' })
end
local passed = 0
local function test(name, fn)
    reset(); fn(); passed = passed + 1; print('PASS: ' .. name)
end
test('new Go setup without mynet.conf is configured', function()
    files[util.VPN_CONF] = nil
    files[util.CONFIG_FILE] = nil
    mode('online', '123')
    files[conf .. '/online/123/node.conf'] = 'nodeid 123\nifname gnb_tun_16\n'
    assert(cfg.get_node_id() == '123')
    assert(cfg.get_mode() == 'mynet' and cfg.get_vpn_type() == 'gnb')
    assert(cfg.is_mynet_configured())
    assert(cfg.get_vpn_interface() == 'gnb_tun_16')
    assert(util.resolve_gnb_conf_root() == conf .. '/online')
end)
test('mode.json overrides conflicting legacy node/interface/type/zone', function()
    mode('online', '123')
    files[conf .. '/online/123/node.conf'] = 'nodeid 123\nifname active_tun\n'
    json(conf .. '/online/16/profile.json', { tenant_name = 'Current zone' })
    assert(cfg.get_node_id() == '123' and cfg.get_vpn_type() == 'gnb')
    assert(cfg.get_vpn_interface() == 'active_tun')
    local zone = cfg.get_effective_zone('123')
    assert(zone.zone_id == '16' and zone.zone_name == 'Current zone')
end)
test('explicit LuCI workflow choice remains writable independently of active node', function()
    mode('online', '123')
    assert(cfg.get_mode() == 'guest' and cfg.get_node_id() == '123')
    local save = util.save_json_file
    util.save_json_file = function(path, value) json(path, value); return true end
    assert(cfg.set_mode('mynet'))
    assert(cfg.get_mode() == 'mynet' and cfg.get_node_id() == '123')
    util.save_json_file = save
end)
test('local form uses single node directory without zone requirement', function()
    mode('local', '456')
    files[conf .. '/local/456/node.conf'] = 'ifname local_tun\nnodeid 456\n'
    assert(cfg.get_mode() == 'guest' and cfg.is_mynet_configured())
    assert(cfg.get_effective_zone('456') == nil)
    assert(cfg.get_vpn_interface() == 'local_tun')
end)
test('missing active node directory cannot fall back to another form/legacy', function()
    mode('online', '123')
    files[conf .. '/local/123/node.conf'] = 'ifname wrong_tun\n'
    files[home .. '/driver/gnb/conf/123/node.conf'] = 'ifname old_tun\n'
    assert(not cfg.is_mynet_configured())
    assert(cfg.get_vpn_interface() == nil)
    assert(util.resolve_gnb_conf_root() == conf .. '/online')
end)
test('empty active target does not resurrect legacy node', function()
    mode('local', nil)
    assert(cfg.get_node_id() == nil and not cfg.is_mynet_configured())
    assert(cfg.get_vpn_interface() == nil)
end)
test('conf mode.json outranks legacy home mode.json', function()
    mode('online', '123')
    json(home .. '/mode.json', { mode = 'local', active = { node_id = '456' } })
    assert(cfg.get_node_id() == '123')
end)
test('old home mode.json remains a read-only compatibility source', function()
    json(home .. '/mode.json', { mode = 'local', active = { node_id = '456' } })
    assert(cfg.get_node_id() == '456' and cfg.get_mode() == 'guest')
end)
test('legacy-only configuration remains readable', function()
    assert(cfg.get_node_id() == '999')
    assert(cfg.get_vpn_interface() == 'old_tun')
    assert(cfg.get_vpn_type() == 'wireguard' and cfg.get_mode() == 'guest')
    assert(cfg.is_mynet_configured())
end)
test('invalid active ID and unsafe interface fail closed', function()
    mode('online', '../123')
    assert(cfg.get_node_id() == nil and not cfg.is_mynet_configured())
    mode('online', '123')
    files[conf .. '/online/123/node.conf'] = 'ifname tun;id\n'
    assert(cfg.get_vpn_interface() == nil)
end)
test('reads never guess var/run or tenant-nested node directories', function()
    mode('online', '123')
    files[conf .. '/online/123/node.conf'] = 'ifname correct_tun\n'
    cfg.is_mynet_configured(); cfg.get_vpn_interface()
    for _, path in ipairs(reads) do
        assert(not path:find('/var/run/', 1, true))
        assert(not path:find('/online/16/123/', 1, true))
    end
end)
test('native layout generation cannot write shadow legacy state', function()
    mode('local', '123')
    assert(cfg.generate_mynet_conf('123'))
    local ok, err = cfg.generate_mynet_conf('456')
    assert(not ok and err:find('Go executor', 1, true))
    assert(files[util.VPN_CONF]:find('999', 1, true))
end)
-- Exercise the real consumers, not a fake get_vpn_interface. No shell pipe,
-- network request, route write, or host /proc read can escape the I/O stubs.
package.loaded['luci.model.mynet.config'] = cfg
package.loaded['luci.model.mynet.api'] = {}
package.loaded['luci.model.mynet.auth'] = {}
package.loaded['luci.model.mynet.proxy'] = dofile('luasrc/model/mynet/proxy.lua')
local node = dofile('luasrc/model/mynet/node.lua')
package.loaded['luci.model.mynet.node'] = node
local system = dofile('luasrc/model/mynet/system.lua')
util.GNB_CONF_DIR = conf .. '/local'
for _, spec in ipairs({
    { 'missing node.conf', false },
    { 'missing ifname', 'nodeid 123\n' },
    { 'unsafe ifname', 'nodeid 123\nifname tun;id\n' },
}) do
    local label, node_conf = spec[1], spec[2]
    local function unconfigured_interface()
        mode('local', '123')
        files[conf .. '/local/123/node.conf'] = node_conf or nil
        assert(cfg.get_node_id() == '123' and cfg.get_vpn_interface() == nil)
    end
    test('daemon heartbeat rejects ' .. label .. ' before probing network/signing/posting', function()
        unconfigured_interface()
        -- Satisfy earlier guards so an unrelated key/identity error cannot pass.
        files[conf .. '/local/123/security/123.public'] = string.rep('b', 64)
        files['/proc/uptime'] = '123.45 0.0\n'
        files['/proc/meminfo'] = 'MemTotal: 1024 kB\nMemAvailable: 512 kB\n'
        local ok, err = system.run_daemon_heartbeat()
        assert(ok == nil and err == 'active VPN interface is not configured', tostring(err))
        assert(#commands == 1 and commands[1] == 'pidof mynetd >/dev/null 2>&1')
        assert(files[util.VPN_CONF]:find('old_tun', 1, true), 'legacy interface must not be used')
    end)
    test('compatibility heartbeat rejects ' .. label .. ' before collecting/posting', function()
        unconfigured_interface()
        files[conf .. '/local/123/security/123.public'] = string.rep('b', 64)
        local ok, err = system.submit_heartbeat('123')
        assert(ok == nil and err == 'active VPN interface is not configured', tostring(err))
        assert(#commands == 1 and commands[1] == 'pidof mynetd >/dev/null 2>&1')
    end)
    test('route generation rejects ' .. label .. ' without replacing OS routes', function()
        unconfigured_interface()
        files[conf .. '/local/123/route.conf'] = '123|10.1.0.1|255.255.255.255\n'
            .. '456|10.1.0.2|255.255.255.255\n'
        local route_path = conf .. '/route.conf'
        files[route_path] = 'existing OS routes\n'
        local path, err = node.generate_route_conf('123')
        assert(path == nil and err == 'active VPN interface is not configured', tostring(err))
        assert(files[route_path] == 'existing OS routes\n')
        assert(#commands == 0, 'unconfigured route generation must not run shell commands')
    end)
end
io, os = real_io, real_os
print(string.format('PASS: %d configuration authority cases (in-memory stubs)', passed))
