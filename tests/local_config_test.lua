-- Run from repository root: lua tests/local_config_test.lua (Lua 5.1+).
local files = {}
local util = {
    CONF_DIR = '/home/conf', MYNET_HOME = '/home', GNB_CONF_DIR = '/home/driver/gnb/conf',
    int_str = tostring,
    write_file = function(path, content) files[path] = content; return true end,
}
package.loaded['luci.model.mynet.util'] = util
package.loaded['luci.model.mynet.api'] = {}
package.loaded['luci.model.mynet.auth'] = {}
local generated = 0
package.loaded['luci.model.mynet.config'] = {
    get_node_id = function() return 123 end,
    get_gnb_conf_root = function() return util.GNB_CONF_DIR end,
    generate_mynet_conf = function() generated = generated + 1; return true end,
}
-- Route saves must work without loading the legacy proxy configuration/hook.
package.preload['luci.model.mynet.proxy'] = function()
    error('route save loaded proxy module')
end
local node = dofile('luasrc/model/mynet/node.lua')
local routes = 0
node.generate_route_conf = function(id)
    assert(id == 123)
    routes = routes + 1
    return 'generated', nil
end
local ok, err, path = node.write_local_config(123, 'route', '123|10.0.0.1|255.255.255.255')
assert(ok and err == nil)
assert(files[path] == '123|10.0.0.1|255.255.255.255\n')
assert(routes == 1)
assert(node.write_local_config(123, 'node', 'node config'))
assert(generated == 1)
assert(node.write_local_config(123, 'address', 'address config\n'))
node.generate_route_conf = function() return nil, 'invalid routes' end
ok, err = node.write_local_config(123, 'route', 'bad')
assert(not ok and err == 'invalid routes')
ok, err = node.write_local_config(123, 'unknown', '')
assert(not ok and err:find('unknown config type', 1, true))

-- Keep read-time filtering of legacy marker sections; ordinary GNB routes survive.
local proxy = dofile('luasrc/model/mynet/proxy.lua')
assert(proxy.route_inject == nil and proxy.route_restore == nil)
local route = '123|10.0.0.1|255.255.255.255\n'
local legacy = route .. '#----proxy start----\n123|8.0.0.0|255.0.0.0\n#----proxy end----\n'
assert(proxy.strip_route_injections(legacy) == route)
assert(proxy.strip_route_injections(route) == route)
print('PASS: local config saves, error propagation, legacy route filtering')
