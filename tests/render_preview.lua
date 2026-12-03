-- LOCAL TEST FIXTURE: render repository templates, never load product models.
-- Input is a Lua literal emitted by preview_server.py, not HTTP-supplied code.
local root, page = assert(arg[1]), assert(arg[2])
assert(page == "node" or page == "service", "unsupported fixture page")
local function compile(source, name, env)
    if setfenv then
        local fn, err = loadstring(source, name)
        if fn then setfenv(fn, env) end
        return fn, err
    end
    return load(source, name, "t", env)
end
local input = assert(compile("return " .. io.read("*a"), "fixture-data", {}))()
local function escape(value)
    return (tostring(value or ""):gsub("&", "&amp;"):gsub("<", "&lt;")
        :gsub(">", "&gt;"):gsub('"', "&quot;"):gsub("'", "&#39;"))
end
local function json_string(value)
    return '"' .. tostring(value):gsub('[%z\1-\31\\"]', function(c)
        if c == '\\' then return '\\\\' end
        if c == '"' then return '\\"' end
        return string.format('\\u%04x', string.byte(c))
    end) .. '"'
end
local util = {
    nid_fmt = function(n) return tostring(n or "0") end,
    fmt_bytes = function(n) return tostring(n or 0) .. " B" end,
    friendly_api_error = function(s) return s end,
    trim = function(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end,
    GNB_CONF_DIR = "/LOCAL TEST FIXTURE/conf",
    read_file = function() return "LOCAL TEST FIXTURE public key placeholder" end,
}
local dispatcher = {
    context = { authtoken = "fixture-token" },
    build_url = function(...) return "/cgi-bin/luci/" .. table.concat({...}, "/") end,
}
local modules = {
    ["luci.model.mynet.util"] = util,
    ["luci.model.mynet.config"] = { get_node_id = function() return input.node_id end },
    ["luci.config"] = { main = { lang = "en" } },
    ["luci.http"] = { formvalue = function(k) return input.query[k] end },
    ["luci.dispatcher"] = dispatcher,
    ["luci.jsonc"] = { stringify = json_string },
}
local env = input
for k, v in pairs({ pairs=pairs, ipairs=ipairs, tostring=tostring, tonumber=tonumber,
    type=type, string=string, table=table, math=math, assert=assert }) do env[k] = v end
-- No os, io, package or arbitrary require in the template environment.
env.require = function(name) return assert(modules[name], "unstubbed module: " .. name) end
env.luci = { dispatcher=dispatcher, http=modules["luci.http"], config=modules["luci.config"] }
env.pcdata = escape
env.translate = function(s) return s end
env.has_permission = function() return true end
env.resource = "/luci-static/resources"
env.write = function(value) io.write(tostring(value or "")) end
local render
local allowed = { ["mynet/node"]=true, ["mynet/service"]=true, ["mynet/_i18n_js"]=true }
env.include = function(name)
    if name == "header" then
        env.write([[<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LOCAL TEST FIXTURE — MyNet</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;background:#f5f7fa;color:#243247}
a{color:#2368a2} .cbi-section{background:white;border:1px solid #dce2e9;margin:16px 0;padding:12px;border-radius:8px}
.tabs{display:flex;gap:16px;list-style:none;padding:12px}.tabs .active{font-weight:bold}
.table{border-collapse:collapse;width:100%}.td,.th{padding:9px;text-align:left;border-bottom:1px solid #e7ebef}
.cbi-button{display:inline-block;border:1px solid #bac6d3;border-radius:4px;background:#fff;padding:6px 12px;cursor:pointer;text-decoration:none;color:inherit}
.cbi-button:disabled{opacity:.5}.cbi-page-actions{padding:12px}.fixture-banner{padding:12px;background:#fff0bc;border:2px solid #ae7100}
textarea{box-sizing:border-box}input,select{padding:5px}</style></head><body>
<div class="fixture-banner"><strong>LOCAL TEST FIXTURE</strong> — no device, network or system operations.
<a href="/cgi-bin/luci/admin/services/mynet/node?tab=peers">Node</a> ·
<a href="/cgi-bin/luci/admin/services/mynet/service?tab=status">Operations</a></div>]])
    elseif name == "footer" then
        env.write("</body></html>")
    else
        render(name)
    end
end
render = function(name)
    assert(allowed[name], "unsupported template include")
    local f = assert(io.open(root .. "/luasrc/view/" .. name .. ".htm", "r"))
    local source = f:read("*a")
    f:close()
    local chunks, pos = {}, 1
    local function text(s) chunks[#chunks+1] = "write(" .. string.format("%q", s) .. ")" end
    while true do
        local first, last, code = source:find("<%%(.-)%%>", pos)
        if not first then text(source:sub(pos)); break end
        text(source:sub(pos, first - 1))
        -- LuCI's optional whitespace-trimming markers.
        code = code:gsub("^%-", ""):gsub("%-$", "")
        local kind = code:sub(1, 1)
        if kind == "=" then
            chunks[#chunks+1] = "write(" .. code:sub(2) .. ")"
        elseif kind == ":" then
            text(code:sub(2))
        elseif kind == "+" then
            chunks[#chunks+1] = "include(" .. string.format("%q", code:sub(2)) .. ")"
        elseif kind ~= "#" then
            chunks[#chunks+1] = code
        end
        pos = last + 1
    end
    local fn, err = compile(table.concat(chunks, "\n"), "@" .. name .. ".htm", env)
    assert(fn, err)
    fn()
end
render("mynet/" .. page)
