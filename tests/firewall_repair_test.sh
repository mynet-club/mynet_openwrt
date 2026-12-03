#!/bin/sh
# 本地 stub 行为测试；不访问 /etc/config、真 firewall 或网络设备。
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
python3 - "$ROOT" <<'PY'
import copy
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile

root = Path(sys.argv[1])
lua = shutil.which('lua5.1') or shutil.which('lua')
assert lua, 'Lua is required (no silent skip)'
with tempfile.TemporaryDirectory(prefix='mynet-repair-') as tmp:
    work = Path(tmp)
    home = work / "home with ' quote"
    home.mkdir()
    (home / 'scripts').mkdir()
    artifact = home / 'scripts/firewall.mynet.include'
    artifact.write_text('owned Go artifact; repair must not regenerate this\n')
    original_artifact = artifact.read_bytes()
    bindir = work / 'bin'
    bindir.mkdir()
    state = work / 'uci.json'
    calls = work / 'calls.jsonl'
    env = dict(os.environ, PATH=str(bindir) + os.pathsep + os.environ['PATH'],
               STATE=str(state), CALLS=str(calls), MYNET_HOME=str(home))
    # 替换唯一的绝对系统服务路径，其余生产脚本原样执行。
    script = work / "firewall ' test"
    body = (root / 'scripts/runtime/firewall.mynet').read_text()
    script.write_text(body.replace('/etc/init.d/firewall', shlex.quote(str(bindir / 'firewall'))))
    stub = '''import json, os, sys
from pathlib import Path
args = sys.argv[1:]
name = Path(sys.argv[0]).name
with open(os.environ['CALLS'], 'a') as out:
    out.write(json.dumps([name] + args) + '\\n')
if os.environ.get('FAIL') == ' '.join([name] + args):
    print('injected failure: ' + name, file=sys.stderr)
    sys.exit(23)
path = Path(os.environ['STATE'])
s = json.loads(path.read_text())
if name == 'firewall':
    assert args == ['reload'], args
    sys.exit(0)
if name != 'uci':
    print('unexpected runtime writer: ' + name, file=sys.stderr)
    sys.exit(99)
cmd, key = args
if cmd == 'changes':
    print('\\n'.join(s['pending'].get(key, [])), end='')
elif cmd == 'show':
    assert key == 'firewall'
    print('\\n'.join(k + '=' + (v if '.' not in k[len('firewall.'):] else repr(v))
          for k, v in s['config'].items() if k.startswith('firewall.')))
elif cmd == 'get':
    if key not in s['config']:
        sys.exit(1)
    print(s['config'][key])
elif cmd == 'set':
    k, v = key.split('=', 1)
    s['pending'].setdefault(k.split('.')[0], []).append(k + '=' + repr(v))
    s['config'][k] = v
elif cmd == 'commit':
    s['commits'].append([key, list(s['pending'].get(key, []))])
    s['pending'][key] = []
else:
    raise AssertionError(args)
path.write_text(json.dumps(s))
'''
    for name in ('uci', 'firewall', 'mynet', 'ip', 'nft'):
        path = bindir / name
        path.write_text('#!' + sys.executable + '\n' + stub)
        path.chmod(0o755)
    base = dict(config={
        'network.mynet': 'interface', 'network.mynet.device': 'old0',
        'firewall.lan': 'zone', 'firewall.lan.name': 'lan', 'firewall.lan.masq': '0',
        'firewall.vpn': 'zone', 'firewall.vpn.name': 'mynet',
        'firewall.vpn.device': 'old0', 'firewall.vpn.masq': '0',
        'firewall.mynet_include': 'include', 'firewall.mynet_include.enabled': '0',
        'firewall.user': 'rule', 'firewall.user.target': 'DROP',
    }, pending={'dhcp': ["dhcp.lan.ignore='1'"]}, commits=[])
    count = 0

    def reset(data=None):
        state.write_text(json.dumps(copy.deepcopy(base if data is None else data)))
        calls.write_text('')

    def run(args=None, fail=None, data=None, use_env=True):
        reset(data)
        e = dict(env)
        if fail:
            e['FAIL'] = fail
        if not use_env:
            e.pop('MYNET_HOME', None)
        p = subprocess.run(['sh', str(script)] + (args or ['repair', '--interface', 'wg_custom']),
                           env=e, capture_output=True, text=True, timeout=10)
        assert artifact.read_bytes() == original_artifact
        return p, json.loads(state.read_text()), [json.loads(x) for x in calls.read_text().splitlines()]

    def passed():
        global count
        count += 1

    # 成功只改两个绑定；关闭的 NAT、缺失的入站转发、禁用的 include 均不变。
    # dhcp pending 保留；保存记录严格只有本次 MyNet 两字段。
    for masq in ('0', '1'):
        data = copy.deepcopy(base)
        data['config']['firewall.vpn.masq'] = masq
        if masq == '1':
            data['config'].update({'firewall.inbound': 'forwarding',
                                   'firewall.inbound.src': 'mynet',
                                   'firewall.inbound.dest': 'lan',
                                   'firewall.inbound.enabled': '0'})
        p, result, log = run(data=data)
        assert p.returncode == 0, p.stderr
        expected = copy.deepcopy(data['config'])
        expected.update({'network.mynet.device': 'wg_custom', 'firewall.vpn.device': 'wg_custom'})
        assert result['config'] == expected
        assert result['pending']['dhcp'] == base['pending']['dhcp']
        assert result['commits'] == [
            ['network', ["network.mynet.device='wg_custom'"]],
            ['firewall', ["firewall.vpn.device='wg_custom'"]]]
        assert log[-1] == ['firewall', 'reload']
        assert not any(x[0] in ('mynet', 'nft', 'ip') for x in log)
        # 再修复保持相同配置，不生成/重复 forwarding。
        p, again, _ = run(data=result)
        assert p.returncode == 0 and again['config'] == expected
        passed()

    # 匿名 zone 同样只改本段绑定，不能假设 MyNet 是固定索引或具名段。
    data = copy.deepcopy(base)
    data['config'] = {k.replace('firewall.vpn', 'firewall.@zone[1]'): v
                      for k, v in data['config'].items()}
    p, result, _ = run(data=data)
    assert p.returncode == 0 and result['config']['firewall.@zone[1].device'] == 'wg_custom'
    assert result['config']['firewall.@zone[1].masq'] == '0'
    passed()

    # 同包任意 pending 都与整包 commit 冲突：不写、不提交、不重载。
    for package, change in [('firewall', "firewall.user.target='ACCEPT'"),
                            ('firewall', "firewall.vpn.masq='0'"),
                            ('network', "network.lan.ipaddr='192.0.2.1'")]:
        data = copy.deepcopy(base)
        data['pending'][package] = [change]
        p, result, log = run(data=data)
        assert p.returncode != 0 and 'pending ' + package in p.stderr
        assert result == data
        assert not any(x[1] in ('set', 'commit', 'reload') for x in log)
        passed()

    # 每个外部步骤注入失败；不能再继续至后续步骤或输出成功。
    steps = ['uci changes firewall', 'uci changes network', 'uci show firewall',
             'uci get firewall.lan.name', 'uci get firewall.vpn.name',
             'uci get network.mynet', 'uci set network.mynet.device=wg_custom',
             'uci set firewall.vpn.device=wg_custom', 'uci commit network',
             'uci commit firewall', 'firewall reload']
    for step in steps:
        p, _, log = run(fail=step)
        assert p.returncode == 23, (step, p.returncode, p.stderr)
        assert ' '.join(log[-1]) == step, log
        assert 'repaired' not in p.stdout
        passed()

    for args in (['repair'], ['repair', '--interface'],
                 ['repair', '--interface', 'bad;name'],
                 ['repair', '--interface', 'a' * 16], ['commit']):
        p, result, log = run(args=args)
        assert p.returncode != 0 and result == base and not log
        passed()

    for change in ('missing-zone', 'duplicate-zone', 'wrong-network'):
        data = copy.deepcopy(base)
        if change == 'missing-zone':
            data['config']['firewall.vpn.name'] = 'other'
        elif change == 'duplicate-zone':
            data['config'].update({'firewall.duplicate': 'zone', 'firewall.duplicate.name': 'mynet'})
        else:
            data['config']['network.mynet'] = 'bridge-vlan'
        p, result, log = run(data=data)
        assert p.returncode != 0 and result == data
        assert not any(x[1] in ('set', 'commit', 'reload') for x in log)
        passed()

    # --mynet-home 独立可用且优先于环境变量，带空格/单引号仍安全。
    p, _, _ = run(args=['repair', '--interface', 'wg_custom', '--mynet-home', str(home)], use_env=False)
    assert p.returncode == 0, p.stderr
    passed()

    # 真执行 Lua wrapper -> shell -> stub；确保动态接口/home 引号以及错误协议。
    lua_test = r'''
local root, script, home = arg[1], arg[2], arg[3]
local function quote(v) return "'" .. v:gsub("'", "'\\''") .. "'" end
local util = { MYNET_HOME = home, FIREWALL_SCRIPT = script, shell_escape = quote }
function util.file_exists(path) return path == script end
function util.trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end
local commands = 0
function util.exec_status(cmd)
    commands = commands + 1
    assert(cmd:find(" repair --interface 'wg_custom'", 1, true), cmd)
    local pipe = assert(io.popen(cmd .. "; printf '\\n__EXIT:%s' $?"))
    local output = pipe:read("*a")
    pipe:close()
    local code = assert(tonumber(output:match("__EXIT:(%d+)$")))
    return output:gsub("\n__EXIT:%d+$", ""), code
end
package.loaded["luci.model.mynet.util"] = util
local cfg = { get_vpn_interface = function() return "wg_custom" end }
package.loaded["luci.model.mynet.config"] = cfg
local system = dofile(root .. "/luasrc/model/mynet/system.lua")
local ok, err = system.repair_firewall()
if os.getenv("FAIL") then
    assert(ok == false and err and err:find("injected failure", 1, true), tostring(err))
else
    assert(ok == true and err == nil, tostring(err))
    ok, err = system.apply_firewall_masq()
    assert(ok == true and err == nil, tostring(err))
end
local before = commands
cfg.get_vpn_interface = function() return "bad;name" end
ok, err = system.repair_firewall()
assert(ok == false and err and commands == before)
util.file_exists = function() return false end
ok, err = system.repair_firewall()
assert(ok == false and err:find("not found", 1, true) and commands == before)
'''
    for fail in (None, 'firewall reload', 'uci changes firewall'):
        reset()
        e = dict(env)
        if fail:
            e['FAIL'] = fail
        p = subprocess.run([lua, '-', str(root), str(script), str(home)], input=lua_test,
                           env=e, capture_output=True, text=True, timeout=10)
        assert p.returncode == 0, (fail, p.stdout, p.stderr)
        passed()
    print(f'PASS: {count} firewall repair cases (UCI/firewall stubs + Lua wrapper)')
PY
