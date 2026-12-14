#!/usr/bin/ucode
// optimize_gnb_conntrack.uc - GNB VPN Conntrack 优化脚本 (OpenWrt 23.05 / 24.10 / 25.12+)
//
// 策略：
//   1. GNB UDP 隧道端口 -> fw4 raw_prerouting/raw_output NOTRACK（落盘 /etc/nftables.d/90-mynet-gnb-notrack.nft）
//   2. UDP conntrack 短超时（15s / 60s）
//   3. 路由器（存在 NAT 时）优化 TCP conntrack 超时

import { stat, mkdir, readfile, writefile, unlink, popen } from 'fs';

const SYSCTL_CONF = getenv('MYNET_SYSCTL_CONF') || '/etc/sysctl.conf';
const NFT_DROPIN_DIR = getenv('MYNET_NFT_DROPIN_DIR') || '/etc/nftables.d';
const NFT_DROPIN_FILE = NFT_DROPIN_DIR + '/90-mynet-gnb-notrack.nft';

function run_cmd(cmd) {
	let p = popen(cmd + ' 2>/dev/null', 'r');
	if (!p) return { code: 127, out: '' };
	let out = p.read('all') || '';
	let rc = p.close();
	return { code: (rc == null ? 1 : rc), out: out };
}

function is_root() {
	let r = run_cmd('id -u');
	return trim(r.out) == '0';
}

function detect_device_role() {
	let fw4 = run_cmd('nft list table inet fw4');
	if (match(fw4.out, /masquerade|snat/i)) return 'router';
	let mynet_tbl = run_cmd('nft list table ip mynet');
	if (match(mynet_tbl.out, /masquerade|snat/i)) return 'router';
	let ipt = run_cmd('iptables -t nat -L -n');
	if (match(ipt.out, /MASQUERADE|SNAT/)) return 'router';
	return 'server';
}

function detect_gnb_ports() {
	let r = run_cmd('netstat -ulnp');
	let ports = [];
	let seen = {};
	let lines = split(r.out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];
		if (!match(line, /\/gnb(\s|$)/)) continue;
		let m = match(line, /:([0-9]+)\s/);
		if (m && m[1] && !seen[m[1]]) {
			seen[m[1]] = true;
			push(ports, m[1]);
		}
	}
	if (length(ports) == 0) {
		print('WARN: 未检测到运行中的 GNB UDP 监听端口，回退默认端口 9001\n');
		push(ports, '9001');
	}
	return ports;
}

function add_notrack_rules(port) {
	print('INFO: 为 UDP 端口 ' + port + ' 检查/添加 NOTRACK 规则\n');
	if (run_cmd('command -v nft').code != 0) {
		warn('ERROR: 未找到 nft 命令，请确认 OpenWrt 版本 >= 23.05\n');
		return 1;
	}
	let pre = run_cmd('nft list chain inet fw4 raw_prerouting');
	if (pre.code != 0) {
		warn('ERROR: 未找到 inet fw4 raw_prerouting 链\n');
		return 1;
	}
	let pat = regexp('udp\\s+(dport|sport)\\s+' + port + '(\\s|$).*notrack');
	if (!match(pre.out, pat)) {
		system(['nft', 'add', 'rule', 'inet', 'fw4', 'raw_prerouting', 'udp', 'dport', port, 'notrack']);
		system(['nft', 'add', 'rule', 'inet', 'fw4', 'raw_prerouting', 'udp', 'sport', port, 'notrack']);
		print('OK: 已添加入站 NOTRACK 规则 (port ' + port + ')\n');
	} else {
		print('INFO: 入站 NOTRACK 规则已存在 (port ' + port + ')\n');
	}

	let out_chain = run_cmd('nft list chain inet fw4 raw_output');
	if (!match(out_chain.out, pat)) {
		system(['nft', 'add', 'rule', 'inet', 'fw4', 'raw_output', 'udp', 'dport', port, 'notrack']);
		system(['nft', 'add', 'rule', 'inet', 'fw4', 'raw_output', 'udp', 'sport', port, 'notrack']);
		print('OK: 已添加出站 NOTRACK 规则 (port ' + port + ')\n');
	} else {
		print('INFO: 出站 NOTRACK 规则已存在 (port ' + port + ')\n');
	}
	return 0;
}

function set_sysctl(key, val) {
	return system(['sysctl', '-w', key + '=' + val]) == 0;
}

function optimize_timeouts(role) {
	set_sysctl('net.netfilter.nf_conntrack_udp_timeout', '15');
	set_sysctl('net.netfilter.nf_conntrack_udp_timeout_stream', '60');
	print('OK: UDP conntrack 超时已设为 15s / 60s\n');

	if (role != 'router') {
		print('INFO: 代理服务器角色，跳过 TCP conntrack 优化\n');
		return;
	}
	set_sysctl('net.netfilter.nf_conntrack_tcp_timeout_established', '3600');
	set_sysctl('net.netfilter.nf_conntrack_tcp_timeout_time_wait', '30');
	set_sysctl('net.netfilter.nf_conntrack_tcp_timeout_close_wait', '30');
	if (stat('/proc/sys/net/ipv4/tcp_tw_reuse')) {
		set_sysctl('net.ipv4.tcp_tw_reuse', '1');
	}
	print('OK: 路由器 TCP conntrack 超时已优化\n');
}

function save_sysctl(role) {
	let existing = readfile(SYSCTL_CONF) || '';
	if (index(existing, 'GNB VPN Conntrack') >= 0) {
		print('INFO: ' + SYSCTL_CONF + ' 已包含 GNB VPN Conntrack 配置\n');
		return;
	}
	let block = '\n# GNB VPN Conntrack 优化 (role=' + role + ')\n' +
		'net.netfilter.nf_conntrack_udp_timeout=15\n' +
		'net.netfilter.nf_conntrack_udp_timeout_stream=60\n';
	if (role == 'router') {
		block += 'net.netfilter.nf_conntrack_tcp_timeout_established=3600\n' +
			'net.netfilter.nf_conntrack_tcp_timeout_time_wait=30\n' +
			'net.netfilter.nf_conntrack_tcp_timeout_close_wait=30\n' +
			'net.ipv4.tcp_tw_reuse=1\n';
	}
	writefile(SYSCTL_CONF, existing + block);
	print('OK: 已保存到 ' + SYSCTL_CONF + '\n');
}

function save_nft_dropin(ports) {
	if (!stat(NFT_DROPIN_DIR)) {
		mkdir(NFT_DROPIN_DIR, 0755);
	}
	// fw4 在 table inet fw4 { ... } 内部 include /etc/nftables.d/*.nft，必须使用 chain 块语法
	let body = '# Managed by MyNet optimize_gnb_conntrack.uc (fw4 drop-in)\n';
	body += 'chain raw_prerouting {\n';
	for (let i = 0; i < length(ports); i++) {
		body += '\tudp dport ' + ports[i] + ' notrack\n';
		body += '\tudp sport ' + ports[i] + ' notrack\n';
	}
	body += '}\n';
	body += 'chain raw_output {\n';
	for (let i = 0; i < length(ports); i++) {
		body += '\tudp dport ' + ports[i] + ' notrack\n';
		body += '\tudp sport ' + ports[i] + ' notrack\n';
	}
	body += '}\n';
	writefile(NFT_DROPIN_FILE, body);

	if (run_cmd('command -v fw4').code == 0 && run_cmd('fw4 check').code != 0) {
		unlink(NFT_DROPIN_FILE);
		warn('ERROR: fw4 check 未通过，已回滚删除 ' + NFT_DROPIN_FILE + '\n');
		return 1;
	}
	print('OK: 已写入 fw4 持久化规则 ' + NFT_DROPIN_FILE + '\n');
	return 0;
}

function main() {
	if (!is_root()) {
		warn('ERROR: 需要 root 权限\n');
		return 1;
	}
	let role = detect_device_role();
	print('INFO: 设备角色 = ' + role + '\n');
	let ports = detect_gnb_ports();
	for (let i = 0; i < length(ports); i++) {
		if (add_notrack_rules(ports[i]) != 0) return 1;
	}
	optimize_timeouts(role);
	save_sysctl(role);
	if (save_nft_dropin(ports) != 0) return 1;
	print('OK: GNB Conntrack 优化完成\n');
	return 0;
}

exit(main());
