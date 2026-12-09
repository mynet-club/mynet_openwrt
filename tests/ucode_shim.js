#!/usr/bin/env node
// Host-only ucode CLI shim for running OpenWrt .uc scripts against stubbed CLI tools (uci/nft/ip/firewall)
// when native `ucode` is not installed (e.g., macOS dev environment).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const scriptPath = process.argv[2];
if (!scriptPath) {
	console.error('ucode_shim: missing script path');
	process.exit(2);
}

let raw = fs.readFileSync(scriptPath, 'utf8');
raw = raw
	.replace(/^#!.*\n/, '')
	.replace(/^\s*import\s+[^;]+;\s*$/gm, '')
	.replace(/\b0([0-7]{3})\b/g, '0o$1');

function runBin(cmd, args, opts = {}) {
	const res = cp.spawnSync(cmd, args, { encoding: 'utf8', env: process.env, ...opts });
	return {
		code: res.status == null ? 1 : res.status,
		stdout: res.stdout || '',
		stderr: res.stderr || '',
	};
}

function uciCursor() {
	const cache = {};
	let lastErr = null;
	function load(pkg) {
		const r = runBin('uci', ['show', pkg]);
		if (r.code !== 0) return false;
		const sections = {};
		const order = [];
		for (const line of r.stdout.split('\n')) {
			if (!line) continue;
			const eq = line.indexOf('=');
			if (eq < 0) continue;
			const key = line.slice(0, eq);
			let val = line.slice(eq + 1);
			if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
				val = val.slice(1, -1);
			}
			const parts = key.split('.');
			if (parts.length === 2) {
				const sec = parts[1];
				if (!sections[sec]) {
					sections[sec] = { '.type': val, '.name': sec };
					order.push(sec);
				} else {
					sections[sec]['.type'] = val;
				}
			} else if (parts.length >= 3) {
				const sec = parts[1];
				const opt = parts.slice(2).join('.');
				if (!sections[sec]) {
					sections[sec] = { '.name': sec };
					order.push(sec);
				}
				sections[sec][opt] = val;
			}
		}
		cache[pkg] = { sections, order };
		return true;
	}

	return {
		load,
		foreach(pkg, stype, fn) {
			if (!cache[pkg] && !load(pkg)) return;
			for (const sec of cache[pkg].order) {
				const obj = cache[pkg].sections[sec];
				if (obj && obj['.type'] === stype) {
					fn(obj);
					if (lastErr) break;
				}
			}
		},
		get(pkg, sec, opt) {
			lastErr = null;
			const key = opt ? `${pkg}.${sec}.${opt}` : `${pkg}.${sec}`;
			const r = runBin('uci', ['get', key]);
			if (r.code !== 0) {
				if (r.code !== 1) lastErr = 'uci get failed';
				return null;
			}
			return r.stdout.replace(/\n$/, '');
		},
		error() { return lastErr; },
		set(pkg, sec, opt, val) {
			if (arguments.length === 3) {
				const r = runBin('uci', ['set', `${pkg}.${sec}=${opt}`]);
				return r.code === 0;
			}
			if (Array.isArray(val)) {
				runBin('uci', ['delete', `${pkg}.${sec}.${opt}`]);
				for (const item of val) {
					const r = runBin('uci', ['add_list', `${pkg}.${sec}.${opt}=${item}`]);
					if (r.code !== 0) return false;
				}
				return true;
			}
			const r = runBin('uci', ['set', `${pkg}.${sec}.${opt}=${val}`]);
			return r.code === 0;
		},
		add(pkg, stype) {
			const r = runBin('uci', ['add', pkg, stype]);
			if (r.code !== 0) return null;
			return r.stdout.trim() || `${stype}_new`;
		},
		delete(pkg, sec, opt) {
			const key = opt ? `${pkg}.${sec}.${opt}` : `${pkg}.${sec}`;
			const r = runBin('uci', ['delete', key]);
			return r.code === 0;
		},
		changes(pkg) {
			const r = runBin('uci', ['changes', pkg]);
			if (r.code !== 0) return null;
			const lines = r.stdout.split('\n').filter(Boolean);
			const out = {};
			if (lines.length > 0) out[pkg] = lines;
			return out;
		},
		commit(pkg) {
			const r = runBin('uci', ['commit', pkg]);
			return r.code === 0;
		},
	};
}

let exitCode = 0;
class ExitSignal extends Error {
	constructor(code) { super('exit'); this.code = code; }
}

const context = {
	ARGV: process.argv.slice(3),
	regexp: (pat, flags) => new RegExp(pat, flags || ''),
	open(p, mode) {
		try {
			const fd = fs.openSync(p, mode || 'r');
			return {
				write(s) { return fs.writeSync(fd, String(s)); },
				read() { return fs.readFileSync(fd, 'utf8'); },
				close() { fs.closeSync(fd); return true; },
			};
		} catch {
			return null;
		}
	},
	stat(p) {
		try {
			const st = fs.statSync(p);
			return {
				type: st.isDirectory() ? 'directory' : st.isSymbolicLink() ? 'symlink' : 'file',
				size: st.size,
			};
		} catch {
			return null;
		}
	},
	mkdir(p, mode) {
		try { fs.mkdirSync(p, { mode }); return true; } catch { return null; }
	},
	readfile(p) {
		try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
	},
	writefile(p, data) {
		try { fs.writeFileSync(p, data, 'utf8'); return Buffer.byteLength(data); } catch { return null; }
	},
	unlink(p) {
		try { fs.unlinkSync(p); return true; } catch { return null; }
	},
	readlink(p) {
		try { return fs.readlinkSync(p); } catch { return null; }
	},
	lsdir(p) {
		try { return fs.readdirSync(p); } catch { return null; }
	},
	popen(cmd) {
		const res = cp.spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: process.env });
		let readDone = false;
		return {
			read() {
				if (readDone) return '';
				readDone = true;
				return res.stdout || '';
			},
			close() {
				return res.status == null ? 1 : res.status;
			},
		};
	},
	cursor: uciCursor,
	getenv: k => process.env[k] ?? null,
	print: s => process.stdout.write(String(s)),
	warn: s => process.stderr.write(String(s)),
	system(argv) {
		if (!Array.isArray(argv) || argv.length === 0) return 1;
		const res = cp.spawnSync(argv[0], argv.slice(1), { stdio: 'inherit', env: process.env });
		return res.status == null ? 1 : res.status;
	},
	exit(code = 0) {
		exitCode = code;
		throw new ExitSignal(code);
	},
	length: v => (v == null ? 0 : typeof v === 'string' || Array.isArray(v) ? v.length : Object.keys(v).length),
	push: (a, ...v) => a.push(...v),
	split: (s, sep) => String(s).split(sep),
	join: (sep, a) => a.join(sep),
	trim: s => String(s).trim(),
	replace: (s, a, b) => String(s).split(a).join(b),
	substr: (s, from, len) => (len === undefined ? String(s).slice(from) : String(s).substr(from, len)),
	rindex: (s, sub) => String(s).lastIndexOf(sub),
	index: (s, sub) => String(s).indexOf(sub),
	match: (s, re) => String(s).match(re),
	sprintf: (_, v) => String(v),
	type: v => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v),
	keys: o => Object.keys(o || {}),
};

try {
	vm.runInNewContext(raw, context, { filename: scriptPath });
} catch (err) {
	if (err instanceof ExitSignal) {
		process.exit(err.code);
	}
	throw err;
}
process.exit(exitCode);
