-- mynet/util.lua  — 基础工具模块
-- 提供文件 I/O、Shell 执行、JSON 编解码、日志等公共能力。
-- 所有其他 mynet 模块都依赖本模块；本模块不依赖其他 mynet 模块。

local M = {}

-- ─────────────────────────────────────────────────────────────
-- 路径常量
-- ─────────────────────────────────────────────────────────────

M.MYNET_HOME  = "/etc/mynet"
M.APP_VERSION = "2.1.9"
M.CONF_DIR    = M.MYNET_HOME .. "/conf"
M.CRED_FILE   = M.CONF_DIR  .. "/credential.json"
M.CONFIG_FILE = M.CONF_DIR  .. "/config.json"
M.ZONE_FILE   = M.CONF_DIR  .. "/zone.json"
M.VPN_CONF    = M.CONF_DIR  .. "/mynet.conf"
M.LOG_FILE    = M.MYNET_HOME .. "/logs/luci.log"

-- 脚本目录
M.SCRIPTS_DIR     = M.MYNET_HOME .. "/scripts"
M.FIREWALL_SCRIPT = M.SCRIPTS_DIR .. "/firewall.mynet"

-- GNB 驱动目录（对应 mynet_tui driver/gnb 结构）
M.GNB_DRIVER_ROOT = M.MYNET_HOME .. "/driver/gnb"
M.GNB_BIN_DIR     = M.GNB_DRIVER_ROOT .. "/bin"
M.GNB_CONF_DIR    = M.GNB_DRIVER_ROOT .. "/conf"

-- L6 执行器（mynet_agent 产物）。路由/防火墙写入唯一入口是 `mynet apply`，
-- 与桌面/Linux 同一命令链（见 knowledge-base/spec/route-apply-unification.md）。
function M.mynet_bin()
    for _, p in ipairs({
        "/usr/sbin/mynet",
        "/usr/bin/mynet",
        M.MYNET_HOME .. "/bin/mynet",
    }) do
        if M.file_exists(p) then
            return p
        end
    end
    return nil
end

-- ─────────────────────────────────────────────────────────────
-- JSON（优先使用 luci.jsonc，失败则降级）
-- ─────────────────────────────────────────────────────────────

local _jsonc_ok, _jsonc = pcall(require, "luci.jsonc")

local function _json_encode(obj)
    if _jsonc_ok then
        local ok, s = pcall(_jsonc.stringify, obj)
        if ok then return s end
    end
    -- 极简降级实现（仅支持简单嵌套对象/数组/字符串/数字/布尔/nil）
    local t = type(obj)
    if t == "nil"     then return "null" end
    if t == "boolean" then return obj and "true" or "false" end
    if t == "number"  then
        -- 避免科学计数法：整数型用 %.0f（双精度最大安全整数 2^53 ≈ 9e15）
        if obj == math.floor(obj) and obj >= -9e15 and obj <= 9e15 then
            return string.format("%.0f", obj)
        end
        return tostring(obj)
    end
    if t == "string"  then
        return '"' .. obj:gsub('\\','\\\\'):gsub('"','\\"')
                         :gsub('\n','\\n'):gsub('\r','\\r')
                         :gsub('\t','\\t') .. '"'
    end
    if t == "table" then
        -- array?
        local is_arr = (#obj > 0)
        if is_arr then
            local parts = {}
            for _, v in ipairs(obj) do parts[#parts+1] = _json_encode(v) end
            return "[" .. table.concat(parts, ",") .. "]"
        else
            local parts = {}
            for k, v in pairs(obj) do
                parts[#parts+1] = _json_encode(tostring(k)) .. ":" .. _json_encode(v)
            end
            return "{" .. table.concat(parts, ",") .. "}"
        end
    end
    return "null"
end

local function _json_decode(str)
    if _jsonc_ok then
        local ok, result = pcall(_jsonc.parse, str)
        if ok then return result end
    end
    return nil
end

-- 对外接口
function M.json_encode(obj) return _json_encode(obj) end
function M.json_decode(str) return _json_decode(str) end

-- 将数字/数字字符串转为整数十进制字符串（无科学计数法）
-- 支持 number、"3.84e+15" 形式的字符串，以及普通数字字符串
function M.int_str(v)
    if type(v) == "number" then
        return string.format("%.0f", v)
    end
    local n = tonumber(v)
    if n then
        return string.format("%.0f", n)
    end
    return tostring(v or 0)
end

-- node_id 格式化（int_str 的别名，模板中使用）
M.nid_fmt = M.int_str

-- ─────────────────────────────────────────────────────────────
-- 云端/API 错误的人话化（U1）
-- 不要把 `api error 401: Unauthenticated.` 这类原文塞进表格行——
-- 用户看不懂该去登录还是坏了。细节进「原始数据」/日志。
-- ─────────────────────────────────────────────────────────────
function M.friendly_api_error(err)
    if not err or err == "" then return nil end
    local s = tostring(err)
    local code = s:match("api error (%d+)")
    code = tonumber(code)
    if code == 401 or s:lower():find("unauthenticated", 1, true)
        or s:lower():find("unauthorized", 1, true) then
        return "云端未登录或凭证已过期，请到「设置 / 登录」重新登录"
    end
    if code == 403 then
        return "无权限访问该资源（请联系管理员或换账号）"
    end
    if code == 404 then
        return "云端暂无此节点/资源"
    end
    if code == 429 then
        return "请求过于频繁，请稍后再试"
    end
    if code and code >= 500 then
        return "云端服务异常（" .. tostring(code) .. "），稍后重试"
    end
    if s:find("timeout", 1, true) or s:find("timed out", 1, true) then
        return "连接云端超时，请检查网络"
    end
    if s:find("Could not resolve", 1, true) or s:find("resolve host", 1, true) then
        return "无法解析云端域名，请检查 DNS / 网络"
    end
    if s:find("Connection refused", 1, true) then
        return "无法连接云端服务"
    end
    -- 其它：保留原文但截断，避免整段 API 噪音占满单元格
    if #s > 80 then
        s = s:sub(1, 77) .. "…"
    end
    return s
end

-- 字节数格式化为人类可读字符串
function M.fmt_bytes(n)
    if not n or n == 0 then return "0 B" end
    local units = { "B", "KB", "MB", "GB", "TB" }
    local i = 1
    while n >= 1024 and i < #units do
        n = n / 1024
        i = i + 1
    end
    if i == 1 then return string.format("%d B", n) end
    return string.format("%.1f %s", n, units[i])
end

-- ─────────────────────────────────────────────────────────────
-- Bash KEY=VALUE 配置文件解析
-- 解析格式: KEY="VALUE" 或 KEY=VALUE（跳过空行和 # 注释）
-- opts.lower_keys: 是否将 key 转为小写（默认 false）
-- ─────────────────────────────────────────────────────────────
function M.parse_bash_conf(path, opts)
    local content = M.read_file(path)
    if not content then return nil end
    opts = opts or {}
    local result = {}
    for line in content:gmatch("[^\n]+") do
        line = M.trim(line)
        if line ~= "" and not line:match("^#") then
            local k, v = line:match('^([%w_]+)%s*=%s*"?(.-)"?%s*$')
            if k then
                if opts.lower_keys then k = k:lower() end
                result[k] = v
            end
        end
    end
    return result
end

-- ─────────────────────────────────────────────────────────────
-- Shell 执行
-- ─────────────────────────────────────────────────────────────

-- 执行命令，返回 stdout（忽略 stderr）
function M.exec(cmd)
    local h = io.popen(cmd .. " 2>/dev/null")
    if not h then return nil end
    local out = h:read("*a")
    h:close()
    return out
end

-- 执行命令，返回 (stdout+stderr, exit_code)
function M.exec_status(cmd)
    local marker = "__MYNET_EXIT__"
    local h = io.popen(cmd .. " 2>&1; echo " .. marker .. ":$?")
    if not h then return nil, -1 end
    local raw = h:read("*a")
    h:close()
    -- 取**最后一次** marker：init 会在 start 后**后台**继续输出（tun 就绪后补路由/防火墙/
    -- post_start），那批输出可能排在 marker 之后。若假定 marker 在末尾（%s*$），
    -- 就会解析失败返回 -1 → 调用方把**成功**当成失败（实测「service restart 成功却 exit 1」）。
    local code_str
    for m in raw:gmatch(marker .. ":(%d+)") do code_str = m end
    local output = raw:gsub(marker .. ":%d+\n?", "")
    return output, tonumber(code_str) or -1
end

-- ─────────────────────────────────────────────────────────────
-- 文件系统
-- ─────────────────────────────────────────────────────────────

function M.file_exists(path)
    local f = io.open(path, "r")
    if f then f:close(); return true end
    return false
end

-- 目录存在性。不能用 file_exists：fopen 对目录也能成功打开（Linux 上 open(O_RDONLY)
-- 不报错，read 才报 EISDIR），会把目录误判成存在——这里拿它检「目录」会假阳。
function M.dir_exists(path)
    if not path or path == "" then return false end
    local rc = os.execute("test -d " .. M.shell_escape(path))
    return rc == 0 or rc == true
end

function M.ensure_dir(path)
    local _, code = M.exec_status("mkdir -p " .. M.shell_escape(path))
    if code ~= 0 then return false, "cannot create directory: " .. path end
    return true
end

function M.read_file(path)
    local f = io.open(path, "r")
    if not f then return nil end
    local c = f:read("*a")
    f:close()
    return c
end

-- 同目录原子替换：mktemp 从创建时即为 0600，失败不截断原配置。
-- 普通配置也使用 0600，避免调用者漏标敏感文件造成私钥暴露窗口。
function M.write_file(path, content)
    local dir = path:match("(.+)/[^/]+$")
    if dir then
        local ok, err = M.ensure_dir(dir)
        if not ok then return false, err end
    end
    local out, code = M.exec_status("umask 077; mktemp " .. M.shell_escape(path .. ".XXXXXX"))
    local tmp = M.trim(out or "")
    if code ~= 0 or tmp:sub(1, #path + 1) ~= path .. "."
        or not tmp:sub(#path + 2):match("^%w%w%w%w%w%w$") then
        return false, "cannot create temporary file: " .. path
    end
    local function fail(err)
        os.remove(tmp)
        return false, err
    end
    local _, chmod_code = M.exec_status("chmod 600 " .. M.shell_escape(tmp))
    if chmod_code ~= 0 then return fail("cannot chmod: " .. path) end
    local f, err = io.open(tmp, "wb")
    if not f then return fail(err or ("cannot write: " .. path)) end
    local written, werr = f:write(content)
    local closed, cerr = f:close()
    if not written then return fail(werr or ("write failed: " .. path)) end
    if not closed then return fail(cerr or ("close failed: " .. path)) end
    local renamed, rerr = os.rename(tmp, path)
    if not renamed then return fail(rerr or ("rename failed: " .. path)) end
    return true
end

function M.write_file_secure(path, content)
    return M.write_file(path, content)
end

-- 导入包只把白名单成员的 stdout 写成普通文件；绝不让 tar/unzip 写归档路径。
-- 路径与类型先完整验证，再解出配置/密钥；临时目录只在应用成功后清理。
local function import_relative(name)
    if type(name) ~= "string" or name:sub(1, 1) == "/" or name:find("[^%w_./%-]") then return nil end
    while name:sub(1, 2) == "./" do name = name:sub(3) end
    name = name:gsub("/$", "")
    if name == "" or name == "." then return "" end
    if name:sub(1, 1) == "-" or name:find("//", 1, true) then return nil end
    for part in name:gmatch("[^/]+") do
        if part == "." or part == ".." then return nil end
    end
    return name
end

local function import_wanted(name)
    local base = name:match("([^/]+)$") or ""
    return base == "node.conf" or base == "route.conf" or base == "address.conf"
        or base:match("^%d+%.private$") or base:match("^%d+%.public$")
end

function M.valid_import_dir(path, kind)
    local prefix = kind == "node" and "/tmp/mynet_node_import_" or "/tmp/mynet_import_"
    return type(path) == "string" and path:sub(1, #prefix) == prefix
        and path:sub(#prefix + 1):match("^%w%w%w%w%w%w$") ~= nil
end

-- ZIP central-directory 元数据用于拒绝链接、特殊文件、加密/ZIP64/多卷包。
-- 解码不依赖 bit 库，兼容目标 Lua 5.1。
local function zip_members(path)
    local f = io.open(path, "rb")
    if not f then return nil, "cannot read zip" end
    local data = f:read(8 * 1024 * 1024 + 1)
    f:close()
    if not data or #data > 8 * 1024 * 1024 then return nil, "zip too large" end
    local function le(pos, n)
        if pos < 1 or pos + n - 1 > #data then return nil end
        local v = 0
        for i = n - 1, 0, -1 do v = v * 256 + data:byte(pos + i) end
        return v
    end
    local eocd
    for p = #data - 21, math.max(1, #data - 65557), -1 do
        if data:sub(p, p + 3) == "PK\005\006" and p + 21 + (le(p + 20, 2) or -1) == #data then
            eocd = p; break
        end
    end
    if not eocd or le(eocd + 4, 2) ~= 0 or le(eocd + 6, 2) ~= 0
        or le(eocd + 8, 2) ~= le(eocd + 10, 2) then return nil, "unsupported zip directory" end
    local count, size, offset = le(eocd + 10, 2), le(eocd + 12, 4), le(eocd + 16, 4)
    if count > 4096 or offset + size ~= eocd - 1 then return nil, "invalid zip directory" end
    local members, pos = {}, offset + 1
    for _ = 1, count do
        if data:sub(pos, pos + 3) ~= "PK\001\002" or pos + 45 >= eocd then
            return nil, "invalid zip entry"
        end
        local nl, xl, cl = le(pos + 28, 2), le(pos + 30, 2), le(pos + 32, 2)
        local mode = math.floor(le(pos + 38, 4) / 65536)
        local kind = math.floor(mode / 4096) % 16
        if (kind ~= 0 and kind ~= 8 and kind ~= 4) or le(pos + 8, 2) % 2 ~= 0
            or le(pos + 34, 2) ~= 0 or le(pos + 24, 4) > 2 * 1024 * 1024 then
            return nil, "unsupported zip entry type/size"
        end
        local name = data:sub(pos + 46, pos + 45 + nl)
        pos = pos + 46 + nl + xl + cl
        if pos > eocd then return nil, "truncated zip entry" end
        members[#members + 1] = { name = name, directory = kind == 4 or name:sub(-1) == "/" }
    end
    if pos ~= eocd then return nil, "invalid zip directory size" end
    return members
end

function M.extract_import(archive, filename, kind)
    if type(archive) ~= "string" or archive:sub(1, 1) ~= "/" or archive:find("%z")
        or not M.file_exists(archive) then return nil, "file not found" end
    local zipped = (filename or archive):lower():match("%.zip$") ~= nil
    local members, err
    if zipped then
        members, err = zip_members(archive)
    else
        local names, code = M.exec_status("tar -tzf " .. M.shell_escape(archive))
        if code ~= 0 then return nil, "cannot list archive" end
        local types, tcode = M.exec_status("tar -tvzf " .. M.shell_escape(archive))
        if tcode ~= 0 then return nil, "cannot inspect archive" end
        for line in (types or ""):gmatch("[^\n]+") do
            local t = line:sub(1, 1)
            if t ~= "-" and t ~= "d" then return nil, "archive links/special files are not allowed" end
        end
        members = {}
        for name in (names or ""):gmatch("[^\n]+") do
            members[#members + 1] = { name = name, directory = name:sub(-1) == "/" }
        end
    end
    if not members then return nil, err end
    if #members == 0 or #members > 4096 then return nil, "invalid archive entry count" end
    local seen, selected = {}, {}
    for _, item in ipairs(members) do
        local rel = import_relative(item.name)
        if not rel or seen[rel] then return nil, "unsafe or duplicate archive path" end
        seen[rel] = true
        if not item.directory and rel ~= "" and import_wanted(rel) then
            selected[#selected + 1] = { name = item.name, relative = rel }
        end
    end
    local prefix = kind == "node" and "/tmp/mynet_node_import_" or "/tmp/mynet_import_"
    local out, code = M.exec_status("umask 077; mktemp -d " .. M.shell_escape(prefix .. "XXXXXX"))
    local tmp = M.trim(out or "")
    if code ~= 0 or not M.valid_import_dir(tmp, kind) then return nil, "mktemp failed" end
    for _, item in ipairs(selected) do
        local dest = tmp .. "/" .. item.relative
        local ok, derr = M.ensure_dir(dest:match("(.+)/[^/]+$"))
        if not ok then return nil, derr, tmp end
        -- ulimit 限制解压炸弹；不回显任何成员内容（可能是私钥）。
        local cmd = zipped and "unzip -p " or "tar -xOzf "
        local _, rc = M.exec_status("(umask 077; ulimit -f 4096 && " .. cmd
            .. M.shell_escape(archive) .. " " .. M.shell_escape(item.name)
            .. " > " .. M.shell_escape(dest) .. ")")
        if rc ~= 0 then return nil, "failed to extract archive member", tmp end
    end
    return tmp
end

-- 重新验证服务端临时树：不信任客户端路径/节点 ID，不跟随链接，不用 find/cp shell。
function M.import_files(tmp, kind, expected_id)
    if not M.valid_import_dir(tmp, kind) then return nil, "invalid import directory" end
    local fs = require("nixio.fs")
    local root = fs.lstat(tmp)
    if not root or root.type ~= "dir" then return nil, "temp dir not found (expired?)" end
    local paths, count = {}, 0
    local function walk(dir, depth)
        if depth > 16 then return false, "import tree too deep" end
        local iter = fs.dir(dir)
        if not iter then return false, "cannot list import directory" end
        for name in iter do
            if name ~= "." and name ~= ".." then
                if import_relative(name) ~= name or name:find("/", 1, true) then return false, "unsafe import path" end
                count = count + 1
                if count > 4096 then return false, "too many import files" end
                local p = dir .. "/" .. name
                local st = fs.lstat(p)
                if not st then return false, "cannot stat import file" end
                if st.type == "dir" then
                    local ok, err = walk(p, depth + 1)
                    if not ok then return false, err end
                elseif st.type == "reg" then
                    if (st.size or 0) > 2 * 1024 * 1024 then return false, "import file too large" end
                    paths[#paths + 1] = p
                else
                    return false, "import links/special files are not allowed"
                end
            end
        end
        return true
    end
    local ok, err = walk(tmp, 0)
    if not ok then return nil, err end
    local files, peers = {}, {}
    for _, path in ipairs(paths) do
        local name = path:match("([^/]+)$")
        if import_wanted(name) then
            if files[name] and (not name:match("%.public$")
                or M.read_file(files[name]) ~= M.read_file(path)) then
                return nil, "ambiguous import file: " .. name
            end
            files[name] = path
            if path:match("/ed25519/%d+%.public$") then peers[#peers + 1] = path end
        end
    end
    local nc = files["node.conf"] and M.read_file(files["node.conf"])
    local nodeid = nc and ("\n" .. nc .. "\n"):match("\n[ \t]*nodeid[ \t]+(%d+)[ \t\r]*\n")
    if not nodeid or nodeid:match("^0+$") then return nil, "node.conf missing valid nodeid" end
    if expected_id ~= nil and (not M.validate_node_id(expected_id) or M.int_str(expected_id) ~= nodeid) then
        return nil, "import node ID mismatch"
    end
    local iface = nc:match("^%s*ifname%s+(%S+)") or nc:match("\n%s*ifname%s+(%S+)")
    if iface and (#iface > 15 or not iface:match("^[%w_.%-]+$")) then return nil, "invalid interface name" end
    for _, name in ipairs({ "node.conf", "route.conf", "address.conf", nodeid .. ".private", nodeid .. ".public" }) do
        if not files[name] or M.read_file(files[name]) == nil then return nil, "missing required file: " .. name end
    end
    for _, spec in ipairs({ { nodeid .. ".private", 128 }, { nodeid .. ".public", 64 } }) do
        if not M.validate_hex(M.trim(M.read_file(files[spec[1]]) or ""), spec[2]) then
            return nil, "invalid key file: " .. spec[1]
        end
    end
    return { files = files, peers = peers, node_id = nodeid, node_conf = nc }
end

function M.copy_import(bundle, dest)
    -- 每一级均拒绝链接，防旧目录或被替换目录把写入带出节点树。
    local fs = require("nixio.fs")
    local current = ""
    for part in dest:gmatch("[^/]+") do
        current = current .. "/" .. part
        local st = fs.lstat(current)
        if st and st.type ~= "dir" then return false, "unsafe destination directory" end
    end
    local names = { "node.conf", "route.conf", "address.conf" }
    local id = bundle.node_id
    local copies = {}
    for _, name in ipairs(names) do copies[#copies + 1] = { bundle.files[name], dest .. "/" .. name } end
    for _, suffix in ipairs({ ".private", ".public" }) do
        copies[#copies + 1] = { bundle.files[id .. suffix], dest .. "/security/" .. id .. suffix }
    end
    copies[#copies + 1] = { bundle.files[id .. ".public"], dest .. "/ed25519/" .. id .. ".public" }
    for _, path in ipairs(bundle.peers) do
        copies[#copies + 1] = { path, dest .. "/ed25519/" .. path:match("([^/]+)$") }
    end
    for _, sub in ipairs({ "/security", "/ed25519" }) do
        local st = fs.lstat(dest .. sub)
        if st and st.type ~= "dir" then return false, "unsafe destination directory" end
    end
    for _, pair in ipairs(copies) do
        local content = M.read_file(pair[1])
        if content == nil then return false, "cannot read import file" end
        local ok, err = M.write_file_secure(pair[2], content)
        if not ok then return false, err end
    end
    return true
end

function M.cleanup_import(tmp, kind)
    if not M.valid_import_dir(tmp, kind) then return false, "invalid import directory" end
    local _, code = M.exec_status("rm -rf " .. M.shell_escape(tmp))
    if code ~= 0 then return false, "cannot clean import directory" end
    return true
end

-- 加载 JSON 文件 → Lua table
function M.load_json_file(path)
    local c = M.read_file(path)
    if not c then return nil end
    return M.json_decode(c)
end

-- 保存 Lua table → JSON 文件
function M.save_json_file(path, obj)
    local s = M.json_encode(obj)
    if not s then return false, "json encode failed" end
    return M.write_file(path, s)
end

-- ─────────────────────────────────────────────────────────────
-- 字符串工具
-- ─────────────────────────────────────────────────────────────

function M.trim(s)
    if not s then return "" end
    return s:match("^%s*(.-)%s*$")
end

-- ─────────────────────────────────────────────────────────────
-- 输入校验（安全加固，防注入）
-- ─────────────────────────────────────────────────────────────

-- 校验 node_id：纯数字字符串或 number
function M.validate_node_id(v)
    if type(v) == "number" then return v > 0 and v < math.huge and v == math.floor(v) end
    if type(v) == "string" and v:match("^%d+$") then return true end
    return false
end

-- 校验 hex 字符串（密钥等）
function M.validate_hex(v, expected_len)
    if type(v) ~= "string" then return false end
    v = v:gsub("%s+", "")
    if not v:match("^[0-9a-fA-F]+$") then return false end
    if expected_len and #v ~= expected_len then return false end
    return true
end

-- 转义 shell 参数（防止命令注入）
-- 用单引号包裹并转义内部单引号
function M.shell_escape(s)
    if not s then return "''" end
    return "'" .. s:gsub("'", "'\\''") .. "'"
end

-- ─────────────────────────────────────────────────────────────
-- 时间
-- ─────────────────────────────────────────────────────────────

function M.time_now()
    return os.time()
end

-- 格式化为本地时间字符串（ISO 8601，不含时区）
function M.format_time(ts)
    return os.date("%Y-%m-%dT%H:%M:%S", ts)
end

-- 解析简单 ISO 8601 字符串 → Unix timestamp（忽略时区偏移）
function M.parse_time(str)
    if not str or str == "" then return 0 end
    local y, mo, d, h, mi, s = str:match("(%d+)-(%d+)-(%d+)T(%d+):(%d+):(%d+)")
    if not y then return 0 end
    return os.time({
        year = tonumber(y), month = tonumber(mo), day = tonumber(d),
        hour = tonumber(h), min   = tonumber(mi),  sec = tonumber(s),
        isdst = false,
    })
end

-- ─────────────────────────────────────────────────────────────
-- 设备 ID
-- ─────────────────────────────────────────────────────────────

function M.get_machine_id()
    local id = M.read_file("/etc/machine-id")
    if id and M.trim(id) ~= "" then return M.trim(id) end
    -- OpenWrt：使用 br-lan 或 eth0 的 MAC 地址
    local mac = M.exec("cat /sys/class/net/br-lan/address 2>/dev/null || cat /sys/class/net/eth0/address 2>/dev/null")
    if mac and M.trim(mac) ~= "" then
        return M.trim(mac):gsub(":", "")
    end
    return "openwrt-device"
end

-- Token Binding 设备指纹：同机稳定、异机不同。
-- 与 agent DeviceFingerprint 同用途（integration-plan §14.4）；OpenWrt 用 machine-id/MAC 即可。
function M.device_fingerprint()
    return M.get_machine_id()
end

-- ─────────────────────────────────────────────────────────────
-- 统一结果包装（对齐 client {success, data, message} 信封格式）
-- 新代码建议使用这些 helper；已有函数逐步迁移。
-- ─────────────────────────────────────────────────────────────

function M.wrap_ok(data)
    return { ok = true, data = data }
end

function M.wrap_err(msg)
    return { ok = false, error = msg or "unknown error" }
end

-- ─────────────────────────────────────────────────────────────
-- 日志（写到文件，非阻断性）
-- 支持模块标签：log(level, module, msg) 或 log(level, msg)
-- 日志级别过滤：M.LOG_LEVEL 控制最低输出级别
-- ─────────────────────────────────────────────────────────────

local _LOG_LEVELS = { DEBUG = 1, INFO = 2, WARN = 3, ERROR = 4 }
M.LOG_LEVEL = "INFO"   -- 默认级别；外部可在运行时覆盖

local function _should_log(level)
    local cur = _LOG_LEVELS[M.LOG_LEVEL] or 2
    local req = _LOG_LEVELS[level]       or 2
    return req >= cur
end

function M.log(level, module_or_msg, msg)
    if not _should_log(level) then return end
    local ts = os.date("%Y-%m-%d %H:%M:%S")
    local line
    if msg then
        -- 三参数形式: log(level, module, msg)
        line = string.format("[%s] [%-5s] [%s] %s\n", ts, level, module_or_msg, msg)
    else
        -- 二参数形式: log(level, msg) — 向后兼容
        line = string.format("[%s] [%-5s] %s\n", ts, level, module_or_msg)
    end
    M.ensure_dir(M.MYNET_HOME .. "/logs")
    -- 轮转检查（每次写前检查，开销极低——仅在文件达 2MB 时触发）
    M.rotate_logs()
    local f = io.open(M.LOG_FILE, "a")
    if f then f:write(line); f:close() end
end

function M.log_debug(msg) M.log("DEBUG", msg) end
function M.log_info(msg)  M.log("INFO",  msg) end
function M.log_warn(msg)  M.log("WARN",  msg) end
function M.log_error(msg) M.log("ERROR", msg) end

-- ─────────────────────────────────────────────────────────────
-- 日志轮转（自包含，不依赖 logrotate 命令）
-- max_size: 最大字节数（默认 2MB），max_files: 保留轮转文件数（默认 3）
-- ─────────────────────────────────────────────────────────────
function M.rotate_logs(max_size, max_files)
    max_size  = max_size  or (2 * 1024 * 1024)  -- 2MB
    max_files = max_files or 3

    local log = M.LOG_FILE
    -- 获取文件大小
    local f = io.open(log, "r")
    if not f then return end
    local size = f:seek("end")
    f:close()
    if not size or size < max_size then return end

    -- 轮转: .3 → 删除, .2 → .3, .1 → .2, log → .1
    os.remove(log .. "." .. tostring(max_files))
    for i = max_files - 1, 1, -1 do
        os.rename(log .. "." .. tostring(i), log .. "." .. tostring(i + 1))
    end
    os.rename(log, log .. ".1")
end

-- ─────────────────────────────────────────────────────────────
-- HMAC-SHA256 签名（纯 Lua XOR + sha256sum，无需 openssl CLI）
-- key_hex: 私钥 hex 字符串（128 chars = 64 bytes）
-- data: 待签名字符串
-- 返回: hex 签名字符串 或 nil
-- ─────────────────────────────────────────────────────────────
function M.hmac_sha256(key_hex, data)
    if not key_hex or key_hex == "" or not data then return nil end

    -- 纯 Lua 字节 XOR（Lua 5.1 兼容，不依赖 bit 库）
    local function xor_byte(a, b)
        local r, v = 0, 1
        for _ = 1, 8 do
            if (a % 2) ~= (b % 2) then r = r + v end
            a = math.floor(a / 2)
            b = math.floor(b / 2)
            v = v * 2
        end
        return r
    end

    -- hex 字符串 → 二进制字符串
    local function hex2bin(hex)
        return (hex:gsub("%x%x", function(h) return string.char(tonumber(h, 16)) end))
    end

    -- 对临时文件执行 sha256sum，返回 64 字符 hex
    local function sha256_file(path)
        local out = M.exec("sha256sum '" .. path .. "' 2>/dev/null")
        return out and out:match("^(%x+)")
    end

    local BLOCK = 64  -- HMAC block size = 64 bytes
    local key_bin = hex2bin(key_hex)

    -- key > BLOCK 时对 key 取 hash（128-hex 私钥 = 64 bytes = 恰好等于 BLOCK，不会触发）
    if #key_bin > BLOCK then
        local t = os.tmpname()
        local f = io.open(t, "wb")
        if not f then return nil end
        f:write(key_bin); f:close()
        local h = sha256_file(t); os.remove(t)
        if not h then return nil end
        key_bin = hex2bin(h)
    end

    -- 用零填充到 BLOCK 字节
    while #key_bin < BLOCK do key_bin = key_bin .. "\0" end

    -- 生成 ipad_bin（key XOR 0x36）和 opad_bin（key XOR 0x5c）
    local ipad_t, opad_t = {}, {}
    for i = 1, BLOCK do
        local b = key_bin:byte(i)
        ipad_t[i] = string.char(xor_byte(b, 0x36))
        opad_t[i] = string.char(xor_byte(b, 0x5c))
    end
    local ipad_bin = table.concat(ipad_t)
    local opad_bin = table.concat(opad_t)

    -- inner = SHA256(ipad_bin || data)
    local t1 = os.tmpname()
    local f1 = io.open(t1, "wb")
    if not f1 then return nil end
    f1:write(ipad_bin); f1:write(data); f1:close()
    local inner_hex = sha256_file(t1)
    os.remove(t1)
    if not inner_hex then return nil end

    -- outer = SHA256(opad_bin || inner_bin)
    local t2 = os.tmpname()
    local f2 = io.open(t2, "wb")
    if not f2 then return nil end
    f2:write(opad_bin); f2:write(hex2bin(inner_hex)); f2:close()
    local result = sha256_file(t2)
    os.remove(t2)
    return result
end

-- 生成 heartbeat 签名（node_id + timestamp + metrics_json）
function M.sign_heartbeat(node_id_str, timestamp, metrics_json, priv_key_hex)
    local payload = node_id_str .. ":" .. timestamp .. ":" .. metrics_json
    return M.hmac_sha256(priv_key_hex, payload)
end

-- hex 字符串 → base64 字符串（用于 X-Node-Signature 请求头）
-- 通过 tmpfile + base64 命令实现，无需额外依赖
function M.hex_to_base64(hex_str)
    if not hex_str or hex_str == "" then return nil end
    local tmp = os.tmpname()
    local f = io.open(tmp, "wb")
    if not f then return nil end
    -- hex → binary
    hex_str:gsub("%x%x", function(h)
        f:write(string.char(tonumber(h, 16)))
    end)
    f:close()
    local b64 = M.exec("base64 < '" .. tmp .. "' | tr -d '\n'")
    os.remove(tmp)
    return b64 and M.trim(b64) or nil
end

-- nodeface_sign G5 薄桥：C-2 DH+HMAC 签名委托 mynet 执行器。
-- 优先 `mynet nodeface sign`（与 Go/PHP 同构：METHOD\n path \n ts \n sha256(body) + shared）。
-- 无 mynet 时退回旧公钥 HMAC（迁移窗口，后端 use_dh_hmac=false 才认）。
-- 返回 base64 签名，失败返回 nil。
function M.nodeface_sign(method, path, ts, body, pub_hex)
    local bin = M.which and M.which("mynet") or "mynet"
    -- 经临时文件喂 body，避免进 argv/ps
    local tmp = os.tmpname()
    local f = io.open(tmp, "wb")
    if not f then return nil end
    f:write(body or "")
    f:close()
    local cmd = string.format(
        "%s nodeface sign --method %s --path %s --ts %s < %s 2>/dev/null",
        bin, method, path, tostring(ts), tmp)
    local p = io.popen(cmd)
    if not p then
        os.remove(tmp)
        return nil
    end
    local sig = p:read("*l")
    p:close()
    os.remove(tmp)
    if sig and sig ~= "" then
        return M.trim(sig)
    end
    -- fallback：旧公钥 HMAC（与 NodeHeartbeatAuthMiddleware::expectedSignatureLegacy 同构）
    local sign_msg = string.format("%s|%s|%s|%s", method, path, tostring(ts), body or "")
    local sig_hex = M.hmac_sha256(pub_hex, sign_msg)
    return sig_hex and M.hex_to_base64(sig_hex) or nil
end

-- ─────────────────────────────────────────────────────────────
-- 布局解析（配置树 v2+）
--
-- 执行器（mynet）把「每节点唯一存放位」放在 <home>/conf/<form>/<nodeid>/
-- （form = local | online，见 mynet_agent/shared/utils/paths.go D4-E 段），
-- 二进制统一在 <prefix>/bin（OpenWrt 即 /usr/bin）。旧 driver/gnb 布局只作
-- 回退，供未迁移节点使用。
--
-- 本模块下面的常量为**加载期解析结果**（LuCI 每次请求新起一个 Lua 解释器，
-- 等价于按请求解析），其余模块仍然按 `<root>/<nodeid>` 拼路径，语义不变。
-- ─────────────────────────────────────────────────────────────

-- 读 mode.json（conf/ 优先，旧 home 根只读兼容）
function M.load_mode_info()
    for _, p in ipairs({ M.CONF_DIR .. "/mode.json", M.MYNET_HOME .. "/mode.json" }) do
        local d = M.load_json_file(p)
        if d then
            local form = (d.mode == "online") and "online" or "local"
            local nid  = d.active and d.active.node_id or nil
            return {
                form    = form,
                node_id = (M.validate_node_id(nid) and not tostring(nid):match("^0+$"))
                    and (type(nid) == "string" and nid or M.int_str(nid)) or nil,
                active  = d.active or {},
                raw     = d,
            }
        end
    end
    return nil
end

-- 当前节点 (node_id, form)：mode.json 优先，回落 mynet.conf 的 NODE_ID
function M.active_node_id()
    local mi = M.load_mode_info()
    if mi then return mi.node_id, mi.form end
    local conf = M.parse_bash_conf(M.VPN_CONF) or {}
    if conf.NODE_ID and conf.NODE_ID ~= "" then
        local n = tonumber(conf.NODE_ID)
        if n and n > 0 then
            return M.int_str(n), (mi and mi.form) or "local"
        end
    end
    return nil, (mi and mi.form) or "local"
end

-- gnb 节点配置根（含 <nodeid>/ 子目录的那一层）。调用方仍拼 "/<nodeid>"。
-- 顺序：conf/<form> → conf/online → conf/local → driver/gnb/conf。
function M.resolve_gnb_conf_root(node_id)
    local nid, form = M.active_node_id()
    if node_id then nid = M.int_str(node_id) end
    form = form or "local"
    -- 存在 mode.json 时不跨 form/旧树猜测；缺失目录是未配置，不是切换授权。
    if M.load_mode_info() then return M.CONF_DIR .. "/" .. form end

    local seen, roots = {}, {}
    for _, r in ipairs({
        M.CONF_DIR .. "/" .. form,
        M.CONF_DIR .. "/online",
        M.CONF_DIR .. "/local",
        M.GNB_DRIVER_ROOT .. "/conf",
    }) do
        if not seen[r] then seen[r] = true; roots[#roots + 1] = r end
    end

    if nid and nid ~= "" and nid ~= "0" then
        for _, r in ipairs(roots) do
            local nd = r .. "/" .. nid
            if M.dir_exists(nd) then return r end
        end
    end
    -- 不知道 node_id 时：取第一个已有节点目录的根
    for _, r in ipairs(roots) do
        if M.dir_exists(r) then
            local h = io.popen("ls -d " .. M.shell_escape(r) .. "/*/node.conf 2>/dev/null")
            local hit = h and h:read("*l")
            if h then h:close() end
            if hit and hit ~= "" then return r end
        end
    end
    return roots[1]
end

-- 在 PATH 与系统常见位里找可执行文件（文件存在即可，不判 +x：OpenWrt ipk 必 +x）
function M.find_bin(name)
    if not name or name == "" then return nil end
    local dirs = {}
    for d in (os.getenv("PATH") or ""):gmatch("[^:]+") do dirs[#dirs + 1] = d end
    for _, d in ipairs({
        "/usr/sbin", "/usr/bin", "/sbin", "/bin",
        "/opt/mynet/bin", M.GNB_DRIVER_ROOT .. "/bin",
    }) do
        dirs[#dirs + 1] = d
    end
    for _, d in ipairs(dirs) do
        local p = d .. "/" .. name
        if M.file_exists(p) then return p end
    end
    return nil
end

do
    local nid = M.active_node_id()
    M.GNB_CONF_DIR = M.resolve_gnb_conf_root(nid)

    local gnb_bin = M.find_bin("gnb")
    if gnb_bin then
        M.GNB_BIN_PATH = gnb_bin
        M.GNB_BIN_DIR  = gnb_bin:match("^(.*)/[^/]+$") or M.GNB_BIN_DIR
    end
end

function M.gnb_ctl_bin() return M.find_bin("gnb_ctl") end
function M.gnb_bin_path() return M.GNB_BIN_PATH or M.find_bin("gnb") end
function M.gnb_node_dir(node_id) return M.GNB_CONF_DIR .. "/" .. M.int_str(node_id) end

return M
