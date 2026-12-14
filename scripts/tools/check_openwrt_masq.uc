#!/usr/bin/ucode
// check_openwrt_masq.uc - OpenWrt 防火墙 MASQ 规则检查工具 (23.05 / 24.10 / 25.12+)

import { stat, popen } from 'fs';
import { cursor } from 'uci';

function run_out(cmd) {
	let p = popen(cmd + ' 2>/dev/null', 'r');
	if (!p) return { code: 127, out: '' };
	let out = p.read('all') || '';
	let rc = p.close();
	return { code: (rc == null ? 1 : rc), out: out };
}

function cmd_exists(name) {
	return run_out('command -v ' + name).code == 0;
}

function header(title) {
	print('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
	print('  ' + title + '\n');
	print('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
}

function print_matching_lines(text, pattern) {
	let lines = split(text, '\n');
	let hits = 0;
	for (let i = 0; i < length(lines); i++) {
		if (match(lines[i], pattern)) {
			print('  ' + lines[i] + '\n');
			hits++;
		}
	}
	return hits;
}

function main() {
	let release_file = getenv('MYNET_OPENWRT_RELEASE') || '/etc/openwrt_release';
	if (!stat(release_file)) {
		warn('ERROR: 此脚本需要在 OpenWrt 系统上运行\n');
		return 1;
	}

	header('OpenWrt 防火墙 MASQ 配置检查');

	let fw_type = '';
	if (cmd_exists('nft')) {
		print('OK: 使用 nftables (nft)\n');
		fw_type = 'nft';
	} else if (cmd_exists('iptables')) {
		print('OK: 使用 iptables\n');
		fw_type = 'iptables';
	} else {
		warn('ERROR: 未找到 nft 或 iptables\n');
		return 1;
	}

	header('当前 MASQUERADE 规则');
	if (fw_type == 'nft') {
		let total_hits = 0;
		let fw4 = run_out('nft list table inet fw4');
		if (fw4.out) {
			print('=== inet fw4 masquerade 规则 ===\n');
			total_hits += print_matching_lines(fw4.out, /masquerade/i);
		}
		let mynet_tbl = run_out('nft list table ip mynet');
		if (mynet_tbl.out) {
			print('=== ip mynet masquerade 规则 ===\n');
			total_hits += print_matching_lines(mynet_tbl.out, /masquerade/i);
		}
		if (total_hits == 0) {
			print('WARN: 未找到 masquerade 规则\n');
		}
	} else {
		let nat = run_out('iptables -t nat -S');
		if (print_matching_lines(nat.out, /MASQUERADE/i) == 0) {
			print('WARN: 未找到 MASQUERADE 规则\n');
		}
	}

	header('网络接口与路由');
	if (cmd_exists('ip')) {
		let addrs = run_out('ip -o addr show');
		if (print_matching_lines(addrs.out, /mynet|gnb|wg/) == 0) {
			print('WARN: 未找到 mynet/gnb/wg 接口\n');
		}
		let routes = run_out('ip route show');
		if (print_matching_lines(routes.out, /mynet|gnb|wg/) == 0) {
			print('WARN: 未找到 mynet 相关路由\n');
		}
	} else {
		print('WARN: ip 命令不可用\n');
	}

	header('UCI firewall 配置');
	let ctx = cursor();
	if (ctx.load('firewall')) {
		let zone_hits = 0;
		ctx.foreach('firewall', 'zone', function(z) {
			if (z.name == 'mynet' || z.name == 'lan' || z.name == 'wan') {
				print('zone ' + z.name + ': masq=' + (z.masq || '0') +
					' input=' + (z.input || '-') +
					' output=' + (z.output || '-') +
					' forward=' + (z.forward || '-') + '\n');
				zone_hits++;
			}
		});
		if (zone_hits == 0) print('WARN: 未找到 mynet/lan/wan zone\n');

		ctx.foreach('firewall', 'forwarding', function(f) {
			if (f.src == 'mynet' || f.dest == 'mynet') {
				print('forwarding: ' + (f.src || '?') + ' -> ' + (f.dest || '?') + '\n');
			}
		});
	}

	header('诊断建议');
	print('1. 优先运行权威诊断: mynet firewall doctor && mynet route doctor\n');
	print('2. 确认 mynet zone 的 masq=1 且包含正确的 network/device\n');
	print('3. 如需重放持久化规则: mynet firewall sync\n');
	return 0;
}

exit(main());
