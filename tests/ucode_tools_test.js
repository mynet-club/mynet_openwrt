const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SHIM = path.join(__dirname, 'ucode_shim.js');

const UC_FILES = [
	'root/usr/share/rpcd/ucode/mynet.uc',
	'scripts/runtime/firewall.mynet.uc',
	'scripts/tools/check_openwrt_masq.uc',
	'scripts/tools/optimize_gnb_conntrack.uc',
	'scripts/tools/verify_gnb_es_orphan.uc',
];

test('all .uc runtime/tool/rpcd scripts use only 23.05-compatible ucode modules and syntax', () => {
	for (const rel of UC_FILES) {
		const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
		if (!rel.startsWith('root/usr/share/rpcd/ucode/')) {
			assert.match(content, /^#!\/usr\/bin\/ucode\n/, `${rel} must start with #!/usr/bin/ucode`);
		}
		const imports = [...content.matchAll(/import\s+[^;]+\s+from\s+'([^']+)'/g)].map(m => m[1]);
		for (const mod of imports) {
			assert.ok(['fs', 'uci', 'ubus'].includes(mod), `${rel} uses non-core ucode module: ${mod}`);
		}
		assert.doesNotMatch(content, /\bfor\s*\([^)]*\bof\b/, `${rel} must avoid for..of for 23.05/shim compat`);
		assert.doesNotMatch(content, /\?\./, `${rel} must avoid optional chaining ?. for 23.05 compat`);
		assert.doesNotMatch(content, /\?\?/, `${rel} must avoid nullish coalescing ?? for 23.05 compat`);
		assert.doesNotMatch(content, /\bnew\s+RegExp\b/, `${rel} must use ucode regexp(), not JS new RegExp()`);
		assert.doesNotMatch(content, /\btypeof\b/, `${rel} must use ucode type(), not JS typeof`);
	}
});

test('runtime, tool, and root scripts have zero bash shebangs and pass sh -n', () => {
	for (const rel of ['scripts/runtime/firewall.mynet', 'scripts/tools/diagnose_network.sh', 'root/usr/sbin/mynet-fix-curl']) {
		const full = path.join(ROOT, rel);
		const content = fs.readFileSync(full, 'utf8');
		assert.match(content, /^#!\/bin\/sh\b/, `${rel} must use #!/bin/sh`);
		assert.doesNotMatch(content, /bash/, `${rel} must not reference bash`);
		const syn = cp.spawnSync('sh', ['-n', full], { encoding: 'utf8' });
		assert.equal(syn.status, 0, `${rel} failed sh -n: ${syn.stderr}`);
	}
});

test('mynet-fix-curl is a clean no-op without opkg calls', () => {
	const full = path.join(ROOT, 'root/usr/sbin/mynet-fix-curl');
	const content = fs.readFileSync(full, 'utf8');
	assert.doesNotMatch(content, /\bopkg\s+(update|install)\b/);
	const res = cp.spawnSync('sh', [full], { encoding: 'utf8' });
	assert.equal(res.status, 0);
	assert.match(res.stderr, /no-op/);
});

test('Makefile declares +ucode +ucode-mod-uci +ucode-mod-fs and installs .uc files', () => {
	const mk = fs.readFileSync(path.join(ROOT, 'Makefile'), 'utf8');
	for (const dep of ['+ucode', '+ucode-mod-uci', '+ucode-mod-fs']) {
		assert.ok(mk.includes(dep), `Makefile DEPENDS missing ${dep}`);
	}
	// 默认模块：一次装 luci-app-mynet 时随包补齐（TUN / HTTPS / 官方源工具；不强依赖非官方主题或 bash）
	for (const dep of [
		'+kmod-tun', '+curl', '+ca-bundle',
		'+libopenssl3', '+jsonfilter', '+ip-full', '+nftables-json',
		'+luci-base', '+rpcd-mod-ucode',
	]) {
		assert.ok(mk.includes(dep), `Makefile default module missing ${dep}`);
	}
	// The managed V2 suite now uses the system sha256sum applet. A CLI
	// dependency is required only if a recipe actually invokes openssl.
	assert.match(mk, /sha256sum gnb gnb_ctl gnb_es gnb_crypto > \.\.\/suite\.sha256/);
	if (/^\t.*\bopenssl\s+/m.test(mk))
		assert.match(mk, /^\s*DEPENDS:=.*\+openssl-util\b/m);
	assert.ok(!mk.includes('+luci-theme-argon'), 'Makefile must not hard-depend on third-party luci-theme-argon');
	assert.ok(!mk.includes('+bash'), 'Makefile must not hard-depend on bash');
	for (const file of [
		'firewall.mynet.uc',
		'check_openwrt_masq.uc',
		'optimize_gnb_conntrack.uc',
		'verify_gnb_es_orphan.uc',
		'diagnose_network.sh',
	]) {
		assert.ok(mk.includes(file), `Makefile install missing ${file}`);
	}
});

test('verify_gnb_es_orphan.uc inspects /proc fixture, refuses unsafe --crash, and cleans only PPID=1 orphans', () => {
	const tmp = fs.mkdtempSync('/tmp/mynet-orphan-');
	try {
		const procDir = path.join(tmp, 'proc');
		const binDir = path.join(tmp, 'bin');
		fs.mkdirSync(procDir);
		fs.mkdirSync(binDir);

		fs.mkdirSync(path.join(procDir, '100'));
		fs.writeFileSync(path.join(procDir, '100/stat'), '100 (gnb) S 1 100 100 0 -1\n');
		fs.writeFileSync(path.join(procDir, '100/cmdline'), '/usr/bin/gnb\x00-c\x00/etc/mynet/conf/online/1234\x00');
		fs.symlinkSync(path.join(binDir, 'gnb'), path.join(procDir, '100/exe'));

		fs.mkdirSync(path.join(procDir, '200'));
		fs.writeFileSync(path.join(procDir, '200/stat'), '200 (gnb_es) S 100 100 100 0 -1\n');
		fs.writeFileSync(path.join(procDir, '200/cmdline'), '/usr/bin/gnb_es\x00');
		fs.symlinkSync(path.join(binDir, 'gnb_es'), path.join(procDir, '200/exe'));

		fs.mkdirSync(path.join(procDir, '300'));
		fs.writeFileSync(path.join(procDir, '300/stat'), '300 (gnb_es) S 1 300 300 0 -1\n');
		fs.writeFileSync(path.join(procDir, '300/cmdline'), '/usr/bin/gnb_es\x00');
		fs.symlinkSync(path.join(binDir, 'gnb_es'), path.join(procDir, '300/exe'));

		const script = path.join(ROOT, 'scripts/tools/verify_gnb_es_orphan.uc');
		const env = { ...process.env, MYNET_PROC_DIR: procDir, GNB_BIN_DIR: binDir };

		const rep = cp.spawnSync('node', [SHIM, script, 'report'], { env, encoding: 'utf8' });
		assert.equal(rep.status, 1);
		assert.match(rep.stdout, /gnb_es count=2/);
		assert.match(rep.stdout, /ORPHANS: 300/);

		const insp = cp.spawnSync('node', [SHIM, script, '--inspect'], { env, encoding: 'utf8' });
		assert.equal(insp.status, 0);
		assert.match(insp.stdout, /pid=100 ppid=1/);
		assert.match(insp.stdout, /pid=300 ppid=1/);

		const crashRefuse = cp.spawnSync('node', [SHIM, script, '--crash'], { env, encoding: 'utf8' });
		assert.equal(crashRefuse.status, 2);
		assert.match(crashRefuse.stdout, /never kill by name/);

		const stubBin = path.join(tmp, 'stubbin');
		fs.mkdirSync(stubBin);
		const killedFile = path.join(tmp, 'killed.txt');
		fs.writeFileSync(path.join(stubBin, 'kill'), `#!/bin/sh\necho "$*" >> "${killedFile}"\nexit 0\n`);
		fs.chmodSync(path.join(stubBin, 'kill'), 0o755);

		const clean = cp.spawnSync('node', [SHIM, script, '--clean'], {
			env: { ...env, PATH: `${stubBin}:${process.env.PATH}` },
			encoding: 'utf8',
		});
		assert.equal(clean.status, 0);
		assert.equal(fs.readFileSync(killedFile, 'utf8').trim(), '300');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('check_openwrt_masq.uc reads nft and UCI zones cleanly', () => {
	const tmp = fs.mkdtempSync('/tmp/mynet-masq-');
	try {
		const bin = path.join(tmp, 'bin');
		const rel = path.join(tmp, 'openwrt_release');
		fs.mkdirSync(bin);
		fs.writeFileSync(rel, 'DISTRIB_ID=OpenWrt\n');
		fs.writeFileSync(path.join(bin, 'nft'), '#!/bin/sh\necho "oifname \\"gnb_tun\\" masquerade"\n');
		fs.writeFileSync(path.join(bin, 'ip'), '#!/bin/sh\necho "10.182.0.1/24 dev gnb_tun"\n');
		fs.writeFileSync(path.join(bin, 'uci'), `#!/bin/sh
echo "firewall.mynet=zone"
echo "firewall.mynet.name='mynet'"
echo "firewall.mynet.masq='1'"
echo "firewall.mynet.input='ACCEPT'"
echo "firewall.mynet.output='ACCEPT'"
echo "firewall.mynet.forward='ACCEPT'"
`);
		for (const f of ['nft', 'ip', 'uci']) fs.chmodSync(path.join(bin, f), 0o755);

		const script = path.join(ROOT, 'scripts/tools/check_openwrt_masq.uc');
		const res = cp.spawnSync('node', [SHIM, script], {
			env: { ...process.env, MYNET_OPENWRT_RELEASE: rel, PATH: `${bin}:${process.env.PATH}` },
			encoding: 'utf8',
		});
		assert.equal(res.status, 0, res.stderr);
		assert.match(res.stdout, /masquerade/);
		assert.match(res.stdout, /zone mynet: masq=1/);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('optimize_gnb_conntrack.uc writes valid fw4 chain drop-in and sysctl rules', () => {
	const tmp = fs.mkdtempSync('/tmp/mynet-ct-');
	try {
		const bin = path.join(tmp, 'bin');
		const dropinDir = path.join(tmp, 'nftables.d');
		const sysctlConf = path.join(tmp, 'sysctl.conf');
		fs.mkdirSync(bin);
		fs.writeFileSync(sysctlConf, '# base\n');

		fs.writeFileSync(path.join(bin, 'id'), '#!/bin/sh\necho 0\n');
		const nftCalls = path.join(tmp, 'nft_calls.txt');
		fs.writeFileSync(path.join(bin, 'netstat'), '#!/bin/sh\necho "udp 0 0 0.0.0.0:90 0.0.0.0:* 123/gnb"\necho "udp 0 0 0.0.0.0:8998 0.0.0.0:* 124/gnb_es"\n');
		fs.writeFileSync(path.join(bin, 'nft'), `#!/bin/sh
echo "$*" >> "${nftCalls}"
if [ "$1" = "list" ] && [ "$2" = "table" ]; then echo "masquerade"; fi
if [ "$1" = "list" ] && [ "$2" = "chain" ]; then echo "udp dport 9016 notrack"; fi
exit 0
`);
		fs.writeFileSync(path.join(bin, 'sysctl'), '#!/bin/sh\nexit 0\n');
		fs.writeFileSync(path.join(bin, 'fw4'), '#!/bin/sh\nexit 0\n');
		for (const f of ['id', 'netstat', 'nft', 'sysctl', 'fw4']) fs.chmodSync(path.join(bin, f), 0o755);

		const script = path.join(ROOT, 'scripts/tools/optimize_gnb_conntrack.uc');
		const res = cp.spawnSync('node', [SHIM, script], {
			env: {
				...process.env,
				MYNET_SYSCTL_CONF: sysctlConf,
				MYNET_NFT_DROPIN_DIR: dropinDir,
				PATH: `${bin}:${process.env.PATH}`,
			},
			encoding: 'utf8',
		});
		assert.equal(res.status, 0, res.stderr);
		const dropin = fs.readFileSync(path.join(dropinDir, '90-mynet-gnb-notrack.nft'), 'utf8');
		assert.match(dropin, /chain raw_prerouting \{/);
		assert.match(dropin, /udp dport 90 notrack/);
		assert.doesNotMatch(dropin, /8998/, 'must not include gnb_es port');
		assert.match(dropin, /chain raw_output \{/);
		assert.doesNotMatch(dropin, /add rule inet fw4/);
		const nftLog = fs.readFileSync(nftCalls, 'utf8');
		assert.match(nftLog, /add rule inet fw4 raw_prerouting udp dport 90 notrack/, 'port 90 must not be shadowed by 9016');
		const sysctlText = fs.readFileSync(sysctlConf, 'utf8');
		assert.match(sysctlText, /nf_conntrack_udp_timeout=15/);
		assert.match(sysctlText, /nf_conntrack_tcp_timeout_established=3600/);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('firewall.mynet.uc install, nat (with trailing --mynet-home), status, and uninstall preserve UCI contracts', () => {
	const tmp = fs.mkdtempSync('/tmp/mynet-fwuc-');
	try {
		const home = path.join(tmp, 'home');
		const bin = path.join(tmp, 'bin');
		const stateFile = path.join(tmp, 'uci.json');
		fs.mkdirSync(home);
		fs.mkdirSync(bin);
		fs.writeFileSync(stateFile, JSON.stringify({
			config: {
				'network.wan': 'interface',
				'network.wan.device': 'eth1',
				'network.wan.proto': 'dhcp',
			},
			commits: [],
		}));

		fs.writeFileSync(path.join(bin, 'uci'), `#!/usr/bin/env python3
import json, os, sys
p = os.environ['UCI_STATE']
s = json.loads(open(p).read())
cfg = s['config']
cmd = sys.argv[1]
arg = sys.argv[2] if len(sys.argv) > 2 else ''
if cmd == 'show':
    for k, v in cfg.items():
        if k == arg or k.startswith(arg + '.'):
            print(f"{k}={v}" if '.' not in k[len(arg)+1:] else f"{k}='{v}'")
elif cmd == 'get':
    if arg not in cfg: sys.exit(1)
    print(cfg[arg])
elif cmd == 'set':
    k, v = arg.split('=', 1)
    cfg[k] = v
elif cmd == 'add':
    pkg, stype = sys.argv[2], sys.argv[3]
    idx = sum(1 for k, v in cfg.items() if k.startswith(pkg + '.') and '.' not in k[len(pkg)+1:] and v == stype)
    sec = f"{stype}_{idx}"
    cfg[f"{pkg}.{sec}"] = stype
    print(sec)
elif cmd == 'add_list':
    k, v = arg.split('=', 1)
    cur = cfg.get(k, '')
    cfg[k] = (cur + ' ' + v).strip() if cur else v
elif cmd == 'delete':
    for k in [k for k in list(cfg.keys()) if k == arg or k.startswith(arg + '.')]:
        del cfg[k]
elif cmd == 'commit':
    s['commits'].append(arg)
open(p, 'w').write(json.dumps(s))
`);
		for (const tool of ['fw4', 'logger']) {
			fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 0\n');
			fs.chmodSync(path.join(bin, tool), 0o755);
		}
		fs.chmodSync(path.join(bin, 'uci'), 0o755);
		fs.symlinkSync(SHIM, path.join(bin, 'ucode'));

		const fwScript = path.join(ROOT, 'scripts/runtime/firewall.mynet');
		const env = { ...process.env, MYNET_HOME: home, UCI_STATE: stateFile, PATH: `${bin}:${process.env.PATH}` };

		const inst = cp.spawnSync('sh', [fwScript, 'install'], { env, encoding: 'utf8' });
		assert.equal(inst.status, 0, inst.stderr);
		let st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
		assert.equal(st.config['network.mynet'], 'interface');
		assert.equal(st.config['network.mynet.proto'], 'none');
		assert.equal(st.config['firewall.mynet_include'], 'include');
		assert.equal(st.config['firewall.mynet_include.fw4_compatible'], '1');
		assert.equal(st.config['firewall.mynet_include.path'], path.join(home, 'scripts/firewall.mynet.include'));
		assert.equal(st.config['firewall.zone_0.name'], 'mynet');

		// nat with missing or invalid value must fail without mutating masq
		const natBad1 = cp.spawnSync('sh', [fwScript, 'nat', 'outbound'], { env, encoding: 'utf8' });
		assert.notEqual(natBad1.status, 0);
		const natBad2 = cp.spawnSync('sh', [fwScript, 'nat', 'outbound', 'true'], { env, encoding: 'utf8' });
		assert.notEqual(natBad2.status, 0);
		st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
		assert.equal(st.config['firewall.zone_0.masq'], '1');

		// Trailing --mynet-home without env MYNET_HOME must work
		const envNoHome = { ...env };
		delete envNoHome.MYNET_HOME;
		const natOff = cp.spawnSync('sh', [fwScript, 'nat', 'outbound', '0', '--mynet-home', home], {
			env: envNoHome,
			encoding: 'utf8',
		});
		assert.equal(natOff.status, 0, natOff.stderr);
		st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
		assert.equal(st.config['firewall.zone_0.masq'], '0');

		const statusRes = cp.spawnSync('sh', [fwScript, 'status'], { env, encoding: 'utf8' });
		assert.equal(statusRes.status, 0);
		assert.match(statusRes.stdout, /VPN Zone Status: ACTIVE/);

		const uninst = cp.spawnSync('sh', [fwScript, 'uninstall'], { env, encoding: 'utf8' });
		assert.equal(uninst.status, 0, uninst.stderr);
		st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
		assert.equal(st.config['firewall.mynet_include'], undefined);
		assert.equal(st.config['firewall.zone_0'], undefined);
		assert.equal(st.config['network.mynet'], undefined);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
