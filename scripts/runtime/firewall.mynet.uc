#!/usr/bin/ucode
// firewall.mynet.uc - OpenWrt Firewall Configuration for MyNet VPN (23.05 / 24.10 / 25.12+)
//
// 职责：
// - install/uninstall: 管理 network.mynet, firewall zone, forwarding, include 注册
// - start: 委托 Go `mynet firewall sync`（运行产物唯一写入者）
// - repair: 仅对齐已有 MyNet 设备绑定并重载，保持 NAT 设置，不重建 Go 产物
// - stop: 不删除 masq（保持配置）
// - nat: outbound/inbound NAT 开关
// - status: 展示当前 zone 与最近日志

import { stat, mkdir, open, readfile, unlink, popen } from 'fs';
import { cursor } from 'uci';

const VPN_ZONE_NAME = 'mynet';
const NETWORK_NAME = 'mynet';

let router_mode = '';
let vpn_interfaces = '';
let mynet_home = getenv('MYNET_HOME') || '';
let include_script = '';
let logfile = '';

function dirname(p) {
	let idx = rindex(p, '/');
	if (idx <= 0) return idx == 0 ? '/' : '.';
	return substr(p, 0, idx);
}

function mkdir_p(dir) {
	if (!dir || dir == '/' || dir == '.') return true;
	if (stat(dir)) return true;
	let parent = dirname(dir);
	if (parent != dir && !stat(parent)) {
		if (!mkdir_p(parent)) return false;
	}
	return mkdir(dir, 0755) != null || stat(dir) != null;
}

function shell_quote(s) {
	return "'" + replace(sprintf('%s', s), "'", "'\\''") + "'";
}

function run_cmd(cmd) {
	let p = popen(cmd + ' 2>&1', 'r');
	if (!p) return { code: 127, out: '' };
	let out = p.read('all') || '';
	let rc = p.close();
	return { code: (rc == null ? 1 : rc), out: trim(out) };
}

function log_msg(msg) {
	if (logfile) {
		mkdir_p(dirname(logfile));
		let fh = open(logfile, 'a');
		if (fh) {
			fh.write(msg + '\n');
			fh.close();
		}
	}
	print(msg + '\n');
	system(['logger', '-t', 'firewall.mynet', msg]);
}

function parse_arguments(args) {
	let rest = [];
	let i = 0;
	while (i < length(args)) {
		let a = args[i];
		if (a == '--interface' || a == '--vpn-interface' || a == '--vpn-interfaces') {
			if (i + 1 >= length(args)) {
				warn('Missing value for ' + a + '\n');
				return null;
			}
			vpn_interfaces = args[i + 1];
			i += 2;
		} else if (a == '--router-mode') {
			if (i + 1 >= length(args)) {
				warn('Missing value for ' + a + '\n');
				return null;
			}
			router_mode = args[i + 1];
			i += 2;
		} else if (a == '--mynet-home') {
			if (i + 1 >= length(args)) {
				warn('Missing value for ' + a + '\n');
				return null;
			}
			mynet_home = args[i + 1];
			i += 2;
		} else {
			push(rest, a);
			i += 1;
		}
	}
	return rest;
}

function is_real_uci_error(ctx) {
	if (!ctx || !ctx.error) return false;
	let err = ctx.error();
	return err != null && err != '' && err != 'Entry not found';
}

function detect_router_mode(ctx) {
	if (router_mode && router_mode != 'auto') {
		log_msg('Using configured router mode: ' + router_mode);
		return;
	}
	log_msg('Auto-detecting router mode...');
	ctx.load('network');
	let wan_device = ctx.get('network', 'wan', 'device') || ctx.get('network', 'wan', 'ifname') || '';
	let wan_proto = ctx.get('network', 'wan', 'proto') || '';
	if (wan_device && wan_proto != 'none') {
		router_mode = 'gateway';
		log_msg('Detected router mode: Gateway (WAN interface: ' + wan_device + ')');
	} else {
		router_mode = 'bypass';
		log_msg('Detected router mode: Bypass (no WAN interface)');
	}
}

function detect_fw_version() {
	let r = run_cmd('command -v fw4 >/dev/null 2>&1 && fw4 check >/dev/null 2>&1');
	return r.code == 0 ? 'fw4' : 'fw3';
}

function find_zones_by_name(ctx, zone_name) {
	let matches = [];
	let failed = false;
	ctx.foreach('firewall', 'zone', function(s) {
		let n = ctx.get('firewall', s['.name'], 'name');
		if (n == null && is_real_uci_error(ctx)) {
			failed = true;
			return;
		}
		if (n == zone_name) {
			push(matches, s['.name']);
		}
	});
	return failed ? null : matches;
}

function find_forwarding_sections(ctx, match_fn) {
	let matches = [];
	ctx.foreach('firewall', 'forwarding', function(s) {
		if (match_fn(s)) {
			push(matches, s['.name']);
		}
	});
	return matches;
}

function as_list(val) {
	if (type(val) == 'array') return val;
	if (type(val) == 'string' && val != '') return split(val, /\s+/);
	return [];
}

function list_contains(arr, item) {
	for (let i = 0; i < length(arr); i++) {
		if (arr[i] == item) return true;
	}
	return false;
}

function remove_include_script(ctx) {
	log_msg('Removing firewall include script...');
	ctx.load('firewall');
	if (ctx.get('firewall', 'mynet_include')) {
		ctx.delete('firewall', 'mynet_include');
		ctx.commit('firewall');
		log_msg('✓ Include script unregistered from firewall config');
	}
	if (include_script && stat(include_script)) {
		unlink(include_script);
		log_msg('✓ Include script file removed: ' + include_script);
	}
	return 0;
}

function create_vpn_zone(ctx, fw_version) {
	log_msg('Creating VPN zone: ' + VPN_ZONE_NAME + ' (using ' + fw_version + ')');
	ctx.load('network');
	if (!ctx.get('network', NETWORK_NAME)) {
		log_msg("WARNING: Network interface '" + NETWORK_NAME + "' not found, creating...");
		ctx.set('network', NETWORK_NAME, 'interface');
		ctx.set('network', NETWORK_NAME, 'proto', 'none');
		ctx.commit('network');
	}
	log_msg("✓ Network interface '" + NETWORK_NAME + "' exists");

	ctx.load('firewall');
	let zones = find_zones_by_name(ctx, VPN_ZONE_NAME);
	let zone_sec = '';
	if (zones && length(zones) > 0) {
		zone_sec = zones[0];
		log_msg('Zone ' + VPN_ZONE_NAME + ' already exists (' + zone_sec + ')');
	} else {
		log_msg('Creating new VPN zone: ' + VPN_ZONE_NAME);
		zone_sec = ctx.add('firewall', 'zone');
		ctx.set('firewall', zone_sec, 'name', VPN_ZONE_NAME);
		ctx.set('firewall', zone_sec, 'input', 'ACCEPT');
		ctx.set('firewall', zone_sec, 'output', 'ACCEPT');
		ctx.set('firewall', zone_sec, 'forward', 'ACCEPT');
		ctx.set('firewall', zone_sec, 'masq', '1');
		log_msg('Created zone ' + VPN_ZONE_NAME);
	}

	let nets = as_list(ctx.get('firewall', zone_sec, 'network'));
	if (list_contains(nets, NETWORK_NAME)) {
		log_msg('Network ' + NETWORK_NAME + ' already in zone ' + VPN_ZONE_NAME);
	} else {
		push(nets, NETWORK_NAME);
		ctx.set('firewall', zone_sec, 'network', nets);
		log_msg('Added network ' + NETWORK_NAME + ' to zone ' + VPN_ZONE_NAME);
	}
	ctx.commit('firewall');
}

function configure_firewall_forwarding(ctx) {
	log_msg('Configuring firewall forwarding rules for ' + router_mode + ' mode');
	ctx.load('firewall');
	let old_fwds = find_forwarding_sections(ctx, function(s) {
		return s.src == VPN_ZONE_NAME || s.dest == VPN_ZONE_NAME;
	});
	for (let i = 0; i < length(old_fwds); i++) {
		ctx.delete('firewall', old_fwds[i]);
	}

	let f1 = ctx.add('firewall', 'forwarding');
	ctx.set('firewall', f1, 'src', 'lan');
	ctx.set('firewall', f1, 'dest', VPN_ZONE_NAME);

	let f2 = ctx.add('firewall', 'forwarding');
	ctx.set('firewall', f2, 'src', VPN_ZONE_NAME);
	ctx.set('firewall', f2, 'dest', 'lan');

	log_msg('Added LAN <-> VPN forwarding rules');
}

function nat_set(ntype, val) {
	if (val != '0' && val != '1') {
		log_msg("ERROR: NAT 开关值必须为 0 或 1（收到: '" + (val != null ? val : '') + "'）");
		return 1;
	}
	let v = val;
	let ctx = cursor();
	ctx.load('firewall');
	let zones = find_zones_by_name(ctx, VPN_ZONE_NAME);
	if (!zones || length(zones) == 0) {
		log_msg('ERROR: 未找到 ' + VPN_ZONE_NAME + ' 防火墙区域');
		return 1;
	}
	let zone_sec = zones[0];

	if (ntype == 'outbound') {
		ctx.set('firewall', zone_sec, 'masq', v);
		log_msg('出站 NAT(masq) = ' + v);
	} else if (ntype == 'inbound') {
		let in_fwds = find_forwarding_sections(ctx, function(s) {
			return s.src == VPN_ZONE_NAME && s.dest == 'lan';
		});
		if (v == '0') {
			for (let i = 0; i < length(in_fwds); i++) {
				ctx.delete('firewall', in_fwds[i]);
			}
		} else if (length(in_fwds) == 0) {
			let f = ctx.add('firewall', 'forwarding');
			ctx.set('firewall', f, 'src', VPN_ZONE_NAME);
			ctx.set('firewall', f, 'dest', 'lan');
		} else {
			log_msg('入站 NAT(mynet→lan) 已存在');
		}
		log_msg('入站 NAT(mynet→lan) = ' + v);
	} else {
		log_msg("ERROR: 未知 NAT 类型 '" + ntype + "'（outbound|inbound）");
		return 1;
	}

	ctx.commit('firewall');
	system(['/etc/init.d/firewall', 'reload']);
	return 0;
}

function repair_firewall() {
	if (!vpn_interfaces || !match(vpn_interfaces, /^[a-zA-Z0-9_.-]+$/)) {
		warn('repair: invalid or missing --interface\n');
		return 1;
	}
	if (length(vpn_interfaces) > 15) {
		warn('repair: interface name too long\n');
		return 1;
	}

	let ctx = cursor();
	let pkgs = ['firewall', 'network'];
	for (let i = 0; i < length(pkgs); i++) {
		let pkg = pkgs[i];
		let ch = ctx.changes(pkg);
		if (ch == null) return 23;
		let list = ch[pkg];
		if (list != null && length(list) > 0) {
			warn('repair: pending ' + pkg + ' configuration; apply or discard it explicitly first\n');
			return 1;
		}
	}

	if (!ctx.load('firewall')) return 23;
	let zones = find_zones_by_name(ctx, VPN_ZONE_NAME);
	if (zones == null) return 23;
	if (length(zones) > 1) {
		warn('repair: multiple MyNet zones; refusing ambiguous repair\n');
		return 1;
	}
	if (length(zones) == 0) {
		warn('repair: MyNet zone missing; use explicit firewall setup\n');
		return 1;
	}
	let zone_sec = zones[0];

	if (!ctx.load('network')) return 23;
	let net_type = ctx.get('network', NETWORK_NAME);
	if (net_type == null && is_real_uci_error(ctx)) return 23;
	if (net_type != 'interface') {
		warn('repair: network.mynet is not an interface; refusing repair\n');
		return 1;
	}

	if (!ctx.set('network', NETWORK_NAME, 'device', vpn_interfaces)) return 23;
	if (!ctx.set('firewall', zone_sec, 'device', vpn_interfaces)) return 23;
	if (!ctx.commit('network')) return 23;
	if (!ctx.commit('firewall')) return 23;

	let rc = system(['/etc/init.d/firewall', 'reload']);
	if (rc != 0) return rc;

	print('MyNet firewall bindings repaired and saved rules reloaded (NAT settings preserved)\n');
	return 0;
}

function fw_commit() {
	warn('commit is disabled; use repair --interface <device> instead\n');
	return 1;
}

function install_firewall() {
	let ctx = cursor();
	log_msg('Installing MyNet firewall configuration...');
	detect_router_mode(ctx);
	let fw_version = detect_fw_version();
	log_msg('Detected firewall version: ' + fw_version);

	log_msg("Step 1: Ensuring network interface '" + NETWORK_NAME + "' exists");
	ctx.load('network');
	if (!ctx.get('network', NETWORK_NAME)) {
		ctx.set('network', NETWORK_NAME, 'interface');
		ctx.set('network', NETWORK_NAME, 'proto', 'none');
		ctx.commit('network');
		log_msg("✓ Created network interface '" + NETWORK_NAME + "' (proto=none, no device yet)");
	} else {
		log_msg("✓ Network interface '" + NETWORK_NAME + "' already exists");
	}

	log_msg("Step 2: Creating firewall zone '" + VPN_ZONE_NAME + "'");
	create_vpn_zone(ctx, fw_version);

	log_msg('Step 3: Configuring forwarding rules');
	configure_firewall_forwarding(ctx);

	log_msg('Step 4: Registering firewall include entry');
	ctx.set('firewall', 'mynet_include', 'include');
	ctx.set('firewall', 'mynet_include', 'type', 'script');
	ctx.set('firewall', 'mynet_include', 'fw4_compatible', '1');
	ctx.set('firewall', 'mynet_include', 'path', include_script);
	log_msg('✓ Include entry registered');

	ctx.commit('firewall');
	log_msg('Restarting firewall service...');
	system(['/etc/init.d/firewall', 'restart']);

	log_msg('✓ MyNet firewall installation completed successfully');
	log_msg('NOTE: NAT masq rules + include script will be created when service starts (firewall.mynet start)');
	return 0;
}

function uninstall_firewall() {
	let ctx = cursor();
	log_msg('Uninstalling MyNet firewall configuration...');

	log_msg('Step 1: Removing firewall include script');
	remove_include_script(ctx);

	log_msg('Step 2: Removing network interface from zone');
	ctx.load('firewall');
	let zones = find_zones_by_name(ctx, VPN_ZONE_NAME);
	if (zones && length(zones) > 0) {
		let zone_sec = zones[0];
		log_msg('Found zone ' + VPN_ZONE_NAME + ' (' + zone_sec + ')');
		let nets = as_list(ctx.get('firewall', zone_sec, 'network'));
		let kept = [];
		let found = false;
		for (let i = 0; i < length(nets); i++) {
			if (nets[i] == NETWORK_NAME) {
				found = true;
			} else {
				push(kept, nets[i]);
			}
		}
		if (found) {
			if (length(kept) > 0) {
				ctx.set('firewall', zone_sec, 'network', kept);
			} else {
				ctx.delete('firewall', zone_sec, 'network');
			}
			log_msg("✓ Removed network '" + NETWORK_NAME + "' from zone");
		} else {
			log_msg("Network '" + NETWORK_NAME + "' not found in zone");
		}

		if (length(kept) == 0) {
			log_msg("Zone '" + VPN_ZONE_NAME + "' has no networks left, removing zone...");
			ctx.delete('firewall', zone_sec);
			log_msg('✓ Zone ' + VPN_ZONE_NAME + ' removed (no networks remaining)');

			log_msg('Removing forwarding rules...');
			let fwds = find_forwarding_sections(ctx, function(s) {
				return s.src == VPN_ZONE_NAME || s.dest == VPN_ZONE_NAME;
			});
			for (let i = 0; i < length(fwds); i++) {
				ctx.delete('firewall', fwds[i]);
			}
			log_msg('✓ Forwarding rules removed');
		} else {
			log_msg("✓ Zone '" + VPN_ZONE_NAME + "' preserved (still has networks)");
		}
	} else {
		log_msg('Zone ' + VPN_ZONE_NAME + ' not found, nothing to remove');
	}

	ctx.commit('firewall');

	ctx.load('network');
	if (ctx.get('network', NETWORK_NAME) == 'interface' && ctx.get('network', NETWORK_NAME, 'proto') == 'none') {
		ctx.delete('network', NETWORK_NAME);
		ctx.commit('network');
		log_msg("✓ Removed network interface '" + NETWORK_NAME + "'");
	}

	log_msg('Restarting firewall service...');
	system(['/etc/init.d/firewall', 'restart']);
	log_msg('✓ MyNet firewall uninstallation completed successfully');
	return 0;
}

function start_firewall() {
	log_msg('Starting MyNet firewall (managing NAT masq rules)...');
	if (!vpn_interfaces) {
		log_msg('ERROR: No VPN device specified. Use --interface parameter.');
		return 1;
	}
	let chk = run_cmd('ip link show ' + shell_quote(vpn_interfaces) + ' >/dev/null 2>&1');
	if (chk.code != 0) {
		log_msg('ERROR: VPN device ' + vpn_interfaces + ' not found. Make sure VPN is started first.');
		return 1;
	}
	let sync = run_cmd('MYNET_HOME=' + shell_quote(mynet_home) + ' mynet firewall sync');
	if (sync.code != 0) return sync.code;

	log_msg('✓ MyNet firewall start completed (Go artifacts synchronized)');
	return 0;
}

function stop_firewall() {
	log_msg('Stopping MyNet firewall (keeping configuration)...');
	log_msg('NOTE: Masq rules and zone configuration are preserved');
	log_msg("To completely remove MyNet firewall config, use 'uninstall' command");
	return 0;
}

function show_status() {
	let ctx = cursor();
	ctx.load('firewall');
	print('=== MyNet Firewall Status ===\n');
	print('Router Mode: ' + (router_mode || 'auto-detect') + '\n');
	print('VPN Zone: ' + VPN_ZONE_NAME + '\n');
	print('Firewall Version: ' + detect_fw_version() + '\n');
	print('VPN Interfaces: ' + (vpn_interfaces || 'not specified') + '\n\n');

	let zones = find_zones_by_name(ctx, VPN_ZONE_NAME);
	if (zones && length(zones) > 0) {
		let s = zones[0];
		print('VPN Zone Status: ACTIVE\n');
		print('  Input: ' + (ctx.get('firewall', s, 'input') || '') + '\n');
		print('  Output: ' + (ctx.get('firewall', s, 'output') || '') + '\n');
		print('  Forward: ' + (ctx.get('firewall', s, 'forward') || '') + '\n');
		print('  Masquerading: ' + (ctx.get('firewall', s, 'masq') || '') + '\n');
	} else {
		print('VPN Zone Status: NOT CONFIGURED\n');
	}

	print('\nRecent log entries:\n');
	let content = readfile(logfile);
	if (content) {
		let lines = split(trim(content), '\n');
		let start = length(lines) > 5 ? length(lines) - 5 : 0;
		for (let i = start; i < length(lines); i++) {
			print(lines[i] + '\n');
		}
	} else {
		print('No log file found\n');
	}
	return 0;
}

function print_usage() {
	warn('Usage: firewall.mynet {install|uninstall|start|stop|restart|status|nat|repair} [OPTIONS]\n');
}

function main() {
	let command = length(ARGV) > 0 ? ARGV[0] : '';
	let rest_in = [];
	for (let i = 1; i < length(ARGV); i++) {
		push(rest_in, ARGV[i]);
	}
	let rest = parse_arguments(rest_in);
	if (rest == null) return 1;

	let st = mynet_home ? stat(mynet_home) : null;
	if (!st || st.type != 'directory') {
		warn('[firewall.mynet] FATAL: MYNET_HOME must name an existing directory (set MYNET_HOME=/etc/mynet or pass --mynet-home /etc/mynet)\n');
		return 1;
	}
	include_script = mynet_home + '/scripts/firewall.mynet.include';
	logfile = mynet_home + '/var/logs/firewall.mynet.log';

	if (command == 'repair') return repair_firewall();
	if (command == 'install') return install_firewall();
	if (command == 'uninstall') return uninstall_firewall();
	if (command == 'start') return start_firewall();
	if (command == 'stop') return stop_firewall();
	if (command == 'restart') {
		stop_firewall();
		system(['sleep', '1']);
		return start_firewall();
	}
	if (command == 'status') return show_status();
	if (command == 'nat') {
		return nat_set(length(rest) > 0 ? rest[0] : '', length(rest) > 1 ? rest[1] : '');
	}
	if (command == 'commit') return fw_commit();

	print_usage();
	return 1;
}

exit(main());
