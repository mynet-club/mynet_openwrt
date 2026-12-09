#!/usr/bin/ucode
// verify_gnb_es_orphan.uc - 验证 gnb_es 子进程在 gnb 崩溃后是否留下孤儿进程 (PPID=1)
//
// 用法（实机 root）：
//   ucode verify_gnb_es_orphan.uc              # 现状报告
//   ucode verify_gnb_es_orphan.uc --inspect    # 列出 gnb / gnb_es 候选供人工判断
//   GNB_PID=1234 ucode verify_gnb_es_orphan.uc --crash
//   GNB_CONF=/etc/mynet/conf/online/<id> ucode verify_gnb_es_orphan.uc --crash
//   ucode verify_gnb_es_orphan.uc --clean      # 清理 PPID=1 且在本安装路径下的孤儿 gnb_es
//
// 退出码：0=无孤儿/清理完成；1=发现孤儿且未 --clean；2=参数或环境不满足

import { lsdir, readfile, readlink } from 'fs';

const PROC_DIR = getenv('MYNET_PROC_DIR') || '/proc';
const GNB_BIN_DIR = getenv('GNB_BIN_DIR') || '/usr/bin';

function log_msg(msg) {
	print('[verify-gnb-es] ' + msg + '\n');
}

function is_digits(s) {
	return match(s, /^[0-9]+$/) != null;
}

function parse_stat_ppid(stat_line) {
	if (!stat_line) return '';
	let rp = rindex(stat_line, ')');
	if (rp < 0) return '';
	let tail = trim(substr(stat_line, rp + 1));
	let fields = split(tail, /\s+/);
	// fields[0] = state, fields[1] = ppid
	return length(fields) >= 2 ? fields[1] : '';
}

function read_cmdline(pid) {
	let raw = readfile(PROC_DIR + '/' + pid + '/cmdline');
	if (!raw) return '';
	return trim(replace(raw, '\x00', ' '));
}

function basename(p) {
	if (!p) return '';
	let idx = rindex(p, '/');
	return idx >= 0 ? substr(p, idx + 1) : p;
}

function scan_processes() {
	let entries = lsdir(PROC_DIR);
	if (!entries) return [];
	let out = [];
	for (let i = 0; i < length(entries); i++) {
		let pid = entries[i];
		if (!is_digits(pid)) continue;
		let pdir = PROC_DIR + '/' + pid;
		let exe = readlink(pdir + '/exe') || '';
		let cmd = read_cmdline(pid);
		let ppid = parse_stat_ppid(readfile(pdir + '/stat'));
		let exe_base = basename(exe);
		let comm_match = exe_base == 'gnb_es' || exe_base == 'gnb' ||
			match(cmd, /(^|\/|\s)gnb_es(\s|$)/) != null ||
			match(cmd, /(^|\/|\s)gnb(\s|$)/) != null;
		if (!comm_match) continue;
		let kind = (exe_base == 'gnb_es' || match(cmd, /(^|\/|\s)gnb_es(\s|$)/) != null) ? 'gnb_es' : 'gnb';
		push(out, { pid: pid, ppid: ppid, exe: exe, cmd: cmd, kind: kind });
	}
	return out;
}

function filter_kind(procs, kind) {
	let res = [];
	for (let i = 0; i < length(procs); i++) {
		if (procs[i].kind == kind) push(res, procs[i]);
	}
	return res;
}

function find_orphans(procs) {
	let res = [];
	let prefix = GNB_BIN_DIR + '/';
	for (let i = 0; i < length(procs); i++) {
		let p = procs[i];
		if (p.kind == 'gnb_es' && p.ppid == '1' && index(p.exe, prefix) == 0) {
			push(res, p);
		}
	}
	return res;
}

function main() {
	let mode = length(ARGV) > 0 ? ARGV[0] : 'report';
	let procs = scan_processes();
	let es_list = filter_kind(procs, 'gnb_es');

	if (mode == 'report') {
		log_msg('gnb_es count=' + length(es_list));
		for (let i = 0; i < length(es_list); i++) {
			let p = es_list[i];
			print('pid=' + p.pid + ' ppid=' + p.ppid + ' exe=' + (p.exe || '?') + '\n');
		}
		let orphans = find_orphans(procs);
		if (length(orphans) > 0) {
			let pids = [];
			for (let i = 0; i < length(orphans); i++) push(pids, orphans[i].pid);
			log_msg('ORPHANS: ' + join(' ', pids));
			return 1;
		}
		log_msg('no orphans');
		return 0;
	}

	if (mode == '--clean') {
		let orphans = find_orphans(procs);
		for (let i = 0; i < length(orphans); i++) {
			let pid = orphans[i].pid;
			log_msg('killing orphan gnb_es pid=' + pid);
			if (system(['kill', pid]) != 0) {
				system(['kill', '-9', pid]);
			}
		}
		let after = filter_kind(scan_processes(), 'gnb_es');
		log_msg('clean done; remaining=' + length(after));
		return 0;
	}

	if (mode == '--inspect') {
		print('=== gnb / gnb_es 候选（人工判断，不自动杀）===\n');
		for (let i = 0; i < length(procs); i++) {
			let p = procs[i];
			print('pid=' + p.pid + ' ppid=' + p.ppid + ' exe=' + (p.exe || '?') + '\n');
			print('  cmd=' + p.cmd + '\n');
		}
		return 0;
	}

	if (mode == '--crash') {
		let gpid = getenv('GNB_PID') || '';
		let gconf = getenv('GNB_CONF') || '';
		if (!gpid && gconf) {
			for (let i = 0; i < length(procs); i++) {
				if (procs[i].kind == 'gnb' && index(procs[i].cmd, gconf) >= 0) {
					gpid = procs[i].pid;
					break;
				}
			}
		}
		if (!gpid || !is_digits(gpid)) {
			log_msg('refuse: set GNB_PID=<pid> or GNB_CONF=<confdir> (never kill by name)');
			return 2;
		}
		log_msg('gnb pid=' + gpid + ', gnb_es=' + length(es_list) + '; SIGKILL gnb...');
		system(['kill', '-9', gpid]);
		for (let s = 1; s <= 6; s++) {
			system(['sleep', '1']);
			let cur = filter_kind(scan_processes(), 'gnb_es');
			log_msg('t+' + s + 's gnb_es=' + length(cur));
		}
		let orphans = find_orphans(scan_processes());
		if (length(orphans) > 0) {
			let pids = [];
			for (let i = 0; i < length(orphans); i++) push(pids, orphans[i].pid);
			log_msg('FAIL: leftover orphans: ' + join(' ', pids));
			return 1;
		}
		log_msg('PASS: no gnb_es orphans after gnb crash');
		return 0;
	}

	warn('usage: verify_gnb_es_orphan.uc [report|--inspect|--crash|--clean]\n');
	return 2;
}

exit(main());
