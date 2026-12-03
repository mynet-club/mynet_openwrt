-- Run from repository root: lua tests/import_safety_test.lua (Lua 5.1+).
-- In-memory filesystem/commands: no router paths or real credentials are touched.
local real_io, real_os = io, os
local tree, commands, faults, members, serial = {}, {}, {}, {}, 0
local objects = {}
local function mkdir(path)
    local p = ''
    for part in path:gmatch('[^/]+') do
        p = p .. '/' .. part
        tree[p] = tree[p] or { type = 'dir' }
    end
end
local function put(path, content, kind)
    mkdir(path:match('(.+)/[^/]+$'))
    tree[path] = { type = kind or 'reg', content = content, size = #(content or '') }
end
io = setmetatable({ open = function(path, mode)
    if mode == 'wb' then
        if faults.open then return nil, 'open failed' end
        local secure = tree[path] and tree[path].secure
        put(path, '')
        tree[path].secure = secure
        return {
            write = function(self, content)
                assert(tree[path].secure, 'sensitive data written before chmod')
                if faults.write then return nil, 'write failed' end
                tree[path].content = content
                return self
            end,
            close = function() if faults.close then return nil, 'close failed' end; return true end,
        }
    end
    local entry = tree[path]
    if not entry or entry.type ~= 'reg' then return nil end
    return {
        read = function(_, n)
            if type(n) == 'number' then return entry.content:sub(1, n) end
            return entry.content
        end,
        close = function() return true end,
    }
end, popen = function() error('unexpected real shell pipe') end }, { __index = real_io })
os = setmetatable({
    execute = function() return false end,
    remove = function(path) tree[path] = nil; return true end,
    rename = function(src, dst)
        if faults.rename then return nil, 'rename failed' end
        tree[dst], tree[src] = tree[src], nil
        return true
    end,
}, { __index = real_os })
-- Only JSON serialization is injected; mode/config authority stays in production code.
package.loaded['luci.jsonc'] = {
    parse = function(s) return objects[s] end,
    stringify = function(value)
        local token = tostring(value)
        objects[token] = value
        return token
    end,
}
package.loaded['nixio.fs'] = {
    lstat = function(path) return tree[path] end,
    dir = function(path)
        if not tree[path] or tree[path].type ~= 'dir' then return nil end
        local names = {}
        for p in pairs(tree) do
            if p:sub(1, #path + 1) == path .. '/' then
                local n = p:sub(#path + 2)
                if not n:find('/', 1, true) then names[#names + 1] = n end
            end
        end
        table.sort(names)
        local i = 0
        return function() i = i + 1; return names[i] end
    end,
}
local util = dofile('luasrc/model/mynet/util.lua')
package.loaded['luci.model.mynet.util'] = util
util.log_warn = function() end
util.GNB_CONF_DIR = '/home/conf/local'
local function quoted(command)
    local args = {}
    for s in command:gmatch("'([^']*)'") do args[#args + 1] = s end
    return args
end
util.exec_status = function(cmd)
    commands[#commands + 1] = cmd
    local q = quoted(cmd)
    if cmd:find('mkdir -p ', 1, true) then
        if faults.mkdir then return '', 1 end
        mkdir(q[1]); return '', 0
    elseif cmd:find('mktemp', 1, true) then
        if faults.mktemp then return '', 1 end
        serial = serial + 1
        local path = q[1]:gsub('XXXXXX$', string.format('%06d', serial))
        if cmd:find('mktemp -d', 1, true) then mkdir(path) else put(path, '') end
        tree[path].secure = true
        return path .. '\n', 0
    elseif cmd:find('chmod 600', 1, true) then
        if faults.chmod then return '', 1 end
        tree[q[1]].secure = true; return '', 0
    elseif cmd:find('tar -tzf', 1, true) then
        if faults.list then return 'bad archive', 1 end
        local out = {}
        for _, m in ipairs(members) do out[#out + 1] = m.name end
        return table.concat(out, '\n') .. '\n', 0
    elseif cmd:find('tar -tvzf', 1, true) then
        local out = {}
        for _, m in ipairs(members) do out[#out + 1] = (m.kind or '-') .. 'rw------- metadata ' .. m.name end
        return table.concat(out, '\n') .. '\n', 0
    elseif cmd:find('tar -xOzf', 1, true) or cmd:find('unzip -p', 1, true) then
        assert(not cmd:find(' -C ', 1, true) and not cmd:find(' -d ', 1, true))
        if faults.extract then return 'extract failed', 1 end
        for _, m in ipairs(members) do
            if m.name == q[2] then put(q[3], m.content); tree[q[3]].secure = true; return '', 0 end
        end
        return '', 1
    elseif cmd:find('rm -rf', 1, true) then
        if faults.cleanup then return '', 1 end
        for path in pairs(tree) do
            if path == q[1] or path:sub(1, #q[1] + 1) == q[1] .. '/' then tree[path] = nil end
        end
        return '', 0
    elseif cmd:find(' apply --clear', 1, true) then
        return 'route failure', faults.routes and 7 or 0
    end
    error('unexpected command: ' .. cmd)
end
local switches, generated = 0, 0
local cfg = {
    get_node_id = function() return '999' end,
    generate_mynet_conf = function()
        generated = generated + 1
        if faults.config then return false, 'config failed' end
        switches = switches + 1
        return true
    end,
}
package.loaded['luci.model.mynet.config'] = cfg
package.loaded['luci.model.mynet.api'] = {}
package.loaded['luci.model.mynet.auth'] = {}
local node = dofile('luasrc/model/mynet/node.lua')
local guest = dofile('luasrc/model/mynet/guest.lua')
local guest_path = util.CONF_DIR .. '/guest.json'
guest.save_config = function()
    if faults.guest then return false, 'guest failed' end
    return util.write_file(guest_path, 'new guest')
end
local function reset()
    tree, commands, faults, members, switches, generated = {}, {}, {}, {}, 0, 0
    objects = {}
    members = {
        { name = 'bundle/node.conf', content = 'nodeid 123\nifname test_tun\nlisten 9001\n' },
        { name = 'bundle/route.conf', content = '123|10.1.0.1|255.255.255.255\n' },
        { name = 'bundle/address.conf', content = '# addresses\n' },
        { name = 'bundle/security/123.private', content = string.rep('a', 128) },
        { name = 'bundle/security/123.public', content = string.rep('b', 64) },
        { name = 'bundle/ed25519/456.public', content = string.rep('c', 64) },
    }
    put('/tmp/upload.tgz', 'archive')
    put(guest_path, 'old guest')
end
local passed = 0
local function test(name, fn)
    reset(); fn(); passed = passed + 1
    print('PASS: ' .. name)
end
local function preview(mod)
    local p, err = mod.import_preview('/tmp/upload.tgz', 'bundle.tgz')
    assert(p, err)
    return p
end
for _, spec in ipairs({ { 'node', node }, { 'guest', guest } }) do
    local label, mod = spec[1], spec[2]
    test(label .. ' preview/apply success and cleanup', function()
        local p = preview(mod)
        assert(p.node_id == '123' and p.has_route and p.has_private_key)
        assert(util.valid_import_dir(p.tmp_dir, label))
        assert(mod.import_apply(p.tmp_dir, '123'))
        assert(switches == 1 and not tree[p.tmp_dir])
        assert(tree[util.GNB_CONF_DIR .. '/123/security/123.private'].secure)
    end)
    test(label .. ' copy failure preserves temp and context', function()
        local p = preview(mod); faults.write = true
        local ok, err = mod.import_apply(p.tmp_dir, '123')
        assert(not ok and err and tree[p.tmp_dir] and generated == 0 and switches == 0)
    end)
    test(label .. ' mkdir failure propagates', function()
        local p = preview(mod); faults.mkdir = true
        local ok, err = mod.import_apply(p.tmp_dir, '123')
        assert(not ok and err and tree[p.tmp_dir] and generated == 0)
    end)
    test(label .. ' configuration failure preserves temp/context', function()
        local p = preview(mod); faults.config = true
        local ok, err = mod.import_apply(p.tmp_dir, '123')
        assert(not ok and err == 'config failed' and tree[p.tmp_dir] and switches == 0)
        assert(tree[guest_path].content == 'old guest')
    end)
    test(label .. ' missing required file rejected before copying', function()
        local p = preview(mod)
        tree[p.tmp_dir .. '/bundle/address.conf'] = nil
        local ok, err = mod.import_apply(p.tmp_dir, '123')
        assert(not ok and err:find('missing required', 1, true) and generated == 0)
        assert(not tree[util.GNB_CONF_DIR .. '/123'])
    end)
    test(label .. ' rejects arbitrary temp path and mismatched node ID', function()
        local p = preview(mod)
        assert(not mod.import_apply('/etc/mynet', '123'))
        assert(not mod.import_apply(p.tmp_dir .. '/../outside', '123'))
        assert(not mod.import_apply(p.tmp_dir, "123'; touch /tmp/pwn"))
        assert(not mod.import_apply(p.tmp_dir, '124'))
        assert(generated == 0 and tree[p.tmp_dir])
    end)
    test(label .. ' rejects symlinks inserted after preview', function()
        local p = preview(mod)
        put(p.tmp_dir .. '/bundle/security/123.private', '/outside', 'lnk')
        assert(not mod.import_apply(p.tmp_dir, '123'))
        assert(generated == 0)
    end)
    test(label .. ' rejects destination symlink', function()
        local p = preview(mod)
        put(util.GNB_CONF_DIR .. '/123/security', '/outside', 'lnk')
        assert(not mod.import_apply(p.tmp_dir, '123'))
        assert(generated == 0)
    end)
end
test('guest metadata failure prevents context switch', function()
    local p = preview(guest); faults.guest = true
    local ok, err = guest.import_apply(p.tmp_dir, '123')
    assert(not ok and err == 'guest failed' and tree[p.tmp_dir] and generated == 0)
end)
for _, bad in ipairs({ '../node.conf', '/tmp/node.conf', "a';touch-pwn/node.conf", 'a/../../node.conf' }) do
    test('reject archive path: ' .. bad, function()
        members[1].name = bad
        assert(not node.import_preview('/tmp/upload.tgz', 'x.tgz'))
        for _, cmd in ipairs(commands) do assert(not cmd:find('tar -xOzf', 1, true)) end
    end)
end
for _, kind in ipairs({ 'l', 'h', 'b', 'p' }) do
    test('reject archive special type: ' .. kind, function()
        members[1].kind = kind
        assert(not guest.import_preview('/tmp/upload.tgz', 'x.tgz'))
    end)
end
test('unique previews and retained failed extraction', function()
    local a, b = preview(node), preview(node)
    assert(a.tmp_dir ~= b.tmp_dir and tree[a.tmp_dir] and tree[b.tmp_dir])
    faults.extract = true
    local p, err, tmp = node.import_preview('/tmp/upload.tgz', 'x.tgz')
    assert(not p and err and tmp and tree[tmp])
end)
test('failed validation retains extracted temp', function()
    table.remove(members, 4)
    local p, err, tmp = guest.import_preview('/tmp/upload.tgz', 'x.tgz')
    assert(not p and err:find('missing required', 1, true) and tree[tmp])
end)
test('archive filename is shell escaped', function()
    put("/tmp/quote'upload.tgz", 'archive')
    faults.list = true
    assert(not node.import_preview("/tmp/quote'upload.tgz", 'x.tgz'))
    assert(commands[1]:find(util.shell_escape("/tmp/quote'upload.tgz"), 1, true))
end)
-- Minimal ZIP central directory fixture; unzip stdout is stubbed above.
local function le(n, bytes)
    local s = ''
    for _ = 1, bytes do s = s .. string.char(n % 256); n = math.floor(n / 256) end
    return s
end
local function zip(mode, badname)
    local cd = ''
    for i, m in ipairs(members) do
        local name = (i == 1 and badname) or m.name
        local entry_mode = i == 1 and mode or 32768
        cd = cd .. 'PK\001\002' .. le(788, 2) .. le(20, 2) .. le(0, 2) .. le(0, 2)
            .. le(0, 4) .. le(0, 4) .. le(#m.content, 4) .. le(#m.content, 4)
            .. le(#name, 2) .. le(0, 2) .. le(0, 2) .. le(0, 2) .. le(0, 2)
            .. le(entry_mode * 65536, 4) .. le(0, 4) .. name
    end
    put('/tmp/upload.zip', cd .. 'PK\005\006' .. le(0, 2) .. le(0, 2)
        .. le(#members, 2) .. le(#members, 2) .. le(#cd, 4) .. le(0, 4) .. le(0, 2))
end
test('zip whitelist preview uses stdout only', function()
    zip(32768)
    local p, err = node.import_preview('/tmp/upload.zip', 'x.zip')
    assert(p, err)
    assert(p.node_id == '123')
end)
test('zip symlink rejected', function()
    zip(40960)
    local p, err = node.import_preview('/tmp/upload.zip', 'x.zip')
    assert(not p and err:find('entry type', 1, true))
end)
test('zip traversal rejected', function()
    zip(32768, '../node.conf')
    assert(not node.import_preview('/tmp/upload.zip', 'x.zip'))
end)
for _, fault in ipairs({ 'mkdir', 'mktemp', 'chmod', 'open', 'write', 'close', 'rename' }) do
    test('atomic secure write rejects ' .. fault .. ' failure', function()
        put('/home/key', 'old')
        faults[fault] = true
        local ok, err = util.write_file_secure('/home/key', 'new private material')
        assert(not ok and err and tree['/home/key'].content == 'old')
    end)
end
test('clear_routes propagates missing binary and nonzero exit', function()
    util.mynet_bin = function() return nil end
    local ok, err = node.clear_routes('123'); assert(ok == false and err)
    util.mynet_bin = function() return '/usr/bin/mynet' end
    faults.routes = true
    ok, err = node.clear_routes('123'); assert(ok == false and err:find('exit=7', 1, true))
    faults.routes = nil
    assert(node.clear_routes('123') == true)
end)
-- Keep the legacy fault-injection cases above, but reload both importers with
-- the real config module for mode.json regressions. In particular, do not stub
-- generate_mynet_conf: it rejects a different active ID, but only AFTER copying
-- unless import_apply's preflight authority check works.
util.GNB_CONF_DIR = util.CONF_DIR .. '/local'
local real_cfg = dofile('luasrc/model/mynet/config.lua')
package.loaded['luci.model.mynet.config'] = real_cfg
local native_node = dofile('luasrc/model/mynet/node.lua')
local native_guest = dofile('luasrc/model/mynet/guest.lua')
local function active_mode(form, id, driver)
    local path = util.CONF_DIR .. '/mode.json'
    objects[path] = { mode = form, active = { node_id = id, driver = driver, tenant_id = '16' } }
    put(path, path)
    -- Conflicting legacy state must never become the authority or be rewritten.
    put(util.VPN_CONF, 'NODE_ID="999"\nVPN_TYPE="wireguard"\n')
    local mi = assert(util.load_mode_info())
    assert(mi.form == form and mi.node_id == id and mi.active.driver == driver)
    assert(real_cfg.get_node_id() == id)
end
local function assert_rejected_before_copy(mod, form, id, driver, message)
    active_mode(form, id, driver)
    local p = preview(mod)
    -- Existing destination and active data must survive, not just an absent
    -- destination directory. Snapshot the complete tree, including temp files.
    put(util.GNB_CONF_DIR .. '/123/node.conf', 'existing target configuration')
    put(util.CONF_DIR .. '/' .. form .. '/' .. id .. '/route.conf', 'existing active routes')
    local before = {}
    for path, entry in pairs(tree) do
        before[path] = { entry = entry, content = entry.content }
    end
    local command_count = #commands
    local ok, err = mod.import_apply(p.tmp_dir, '123')
    assert(ok == false and err == message, tostring(err))
    assert(tree[p.tmp_dir], 'rejected import must retain its temporary directory')
    assert(#commands == command_count, 'rejection must precede mkdir/copy/cleanup commands')
    for path, snapshot in pairs(before) do
        assert(tree[path] == snapshot.entry and tree[path].content == snapshot.content,
            'rejected import changed or removed ' .. path)
    end
    for path in pairs(tree) do assert(before[path], 'rejected import created ' .. path) end
    local mi = assert(util.load_mode_info())
    assert(mi.node_id == id and mi.form == form and mi.active.driver == driver)
end
for _, spec in ipairs({
    { 'node', native_node, '请先通过节点切换激活目标 GNB 节点，再导入配置；当前节点未改动' },
    { 'guest', native_guest, '请先激活目标本地 GNB 节点，再导入离线配置；当前节点未改动' },
}) do
    local label, mod, message = spec[1], spec[2], spec[3]
    test(label .. ' mode.json rejects different active node before copying', function()
        assert_rejected_before_copy(mod, 'local', '456', 'gnb', message)
    end)
    test(label .. ' mode.json rejects active WireGuard even with matching node ID', function()
        assert_rejected_before_copy(mod, 'local', '123', 'wireguard', message)
    end)
    test(label .. ' mode.json permits same active local GNB 123 without shadow config', function()
        active_mode('local', '123', 'gnb')
        local legacy = tree[util.VPN_CONF].content
        local p = preview(mod)
        local ok, err = mod.import_apply(p.tmp_dir, '123')
        assert(ok == true and err == nil, tostring(err))
        assert(not tree[p.tmp_dir], 'successful import must clean its temporary directory')
        local dest = util.CONF_DIR .. '/local/123'
        for _, member in ipairs(members) do
            local path = dest .. '/' .. member.name:sub(#'bundle/' + 1)
            assert(tree[path] and tree[path].content == member.content, 'missing copied file: ' .. path)
            assert(tree[path].secure, 'imported file must remain mode 0600')
        end
        assert(tree[dest .. '/ed25519/123.public'].content == string.rep('b', 64))
        assert(tree[util.VPN_CONF].content == legacy, 'native import must not rewrite legacy mynet.conf')
        local mi = assert(util.load_mode_info())
        assert(mi.node_id == '123' and mi.form == 'local' and mi.active.driver == 'gnb')
        assert(real_cfg.get_node_id() == '123' and real_cfg.get_vpn_interface() == 'test_tun')
        if label == 'guest' then
            local g = assert(native_guest.load_config())
            assert(g.local_node_id == 123 and g.nodes[1].is_local)
        else
            assert(tree[guest_path].content == 'old guest')
        end
    end)
end
test('guest mode.json rejects online GNB even with matching node ID', function()
    assert_rejected_before_copy(native_guest, 'online', '123', 'gnb',
        '请先激活目标本地 GNB 节点，再导入离线配置；当前节点未改动')
end)
io, os = real_io, real_os
print(string.format('PASS: %d import/write/route safety cases (in-memory stubs)', passed))
