// mynet — rpcd ucode 桥：LuCI JS View → ubus → 本机 mynetd localapi（127.0.0.1:8096）
//
// 约束：只走固定映射；argv 逐动作写死；不返回私钥/口令；不映射 system.json；
//       shell 传参一律 shellquote；错误可区分；兼容 OpenWrt 23.05 / 24.10 / 25.12+。
// 方言参照 OpenWrt 官方 rpcd 插件（luci.wireguard）：标准脚本 + import + 顶层 return {对象名:methods}。

'use strict';

import { popen } from 'fs';

const API = 'http://127.0.0.1:8096';

function shellquote(s) {
	return "'" + replace(s != null ? s : '', "'", "'\\''") + "'";
}

function run(cmd) {
	const p = popen(cmd);
	if (!p)
		return { out: '', code: -1 };
	const raw = p.read('all');
	const out = trim(raw != null ? raw : '');
	return { out: out, code: p.close() };
}

// L2 rpcd 进程内短缓存（只缓存成功只读响应；任何写操作立即清空，避免频繁跨网关拉云端）
let CACHE = {};

// 固定方法表：只读映射；argv 逐动作写死（不接受任意 argv）
// 写侧 body 白名单与 mynetd localapi handler 的实际字段逐一对齐。
const TABLE = {
	// 读（18）
	status:               { m: 'get',  p: '/api/v1/status', ttl: 5 },
	'node-status':        { m: 'get',  p: '/api/v1/node-status', ttl: 5 },
	nodes:                { m: 'get',  p: '/api/v1/nodes', ttl: 10 },
	'cloud-nodes':        { m: 'get',  p: '/api/v1/config/cloud', ttl: 30 },
	identity:             { m: 'get',  p: '/api/v1/config/identity', ttl: 15 },
	runtime:              { m: 'get',  p: '/api/v1/config/runtime', ttl: 10 },
	tenants:              { m: 'get',  p: '/api/v1/config/tenants', ttl: 30 },
	'wizard-state':       { m: 'get',  p: '/api/v1/wizard/state', ttl: 5 },
	'experience-state':   { m: 'get',  p: '/api/v1/experience/state', ttl: 5 },
	metrics:              { m: 'get',  p: '/api/v1/metrics', ttl: 5 },
	'proxy-status':       { m: 'get',  p: '/api/v1/plugin/proxy?runtime=1', ttl: 5 },
	'smart-gateway-state': { m: 'get', p: '/api/v1/smart-gateway/state' },
	'proxy-gateway-dns-status': { m: 'get', p: '/api/v1/plugin/proxy/gateway-dns', ttl: 5 },
	'remote-monitor':     { m: 'get',  p: '/api/v1/policy/remote-monitor', ttl: 10 },
	'peer-names':         { m: 'get',  p: '/api/v1/peers/names', ttl: 30 },
	'utc-status':         { m: 'get',  p: '/api/v1/utc/status', ttl: 5 },
	'utc-pairs':          { m: 'get',  p: '/api/v1/utc/pairs', ttl: 10 },
	'utc-relay-status':   { m: 'get',  p: '/api/v1/utc/relay/status', ttl: 5 },
	'kernel-routes':      { m: 'get',  localCmd: 'ip -4 route show', ttl: 3 },
	'upgrade-plan':       { m: 'get',  p: '/api/v1/upgrade/plan', upgradePlanQuery: true, ttl: 5, timeout: 15 },
	'upgrade-status':     { m: 'get',  p: '/api/v1/upgrade/status', ttl: 3 },
	logs:                 { m: 'get',  p: '/api/v1/logs', lines: true },
	// 写（20）
	'wizard-login':       { m: 'post', p: '/api/v1/wizard/login',  body: [ 'email', 'password' ], required: [ 'email', 'password' ] },
	'wizard-logout':      { m: 'post', p: '/api/v1/wizard/logout' },
	connect:              { m: 'post', p: '/api/v1/config/connect' },
	apply:                { m: 'post', p: '/api/v1/config/apply',  body: [ 'start' ], boolBody: [ 'start' ] },
	keys:                 { m: 'post', p: '/api/v1/config/keys',   body: [ 'generate', 'private_hex', 'public_hex', 'node_id', 'vpn_type' ], boolBody: [ 'generate' ] },
	active:               { m: 'post', p: '/api/v1/config/active', body: [ 'tenant', 'node', 'setup_only', 'vpn_type', 'connect' ], boolBody: [ 'setup_only', 'connect' ] },
	prepare:              { m: 'post', p: '/api/v1/config/prepare' },
	'switch-node':        { m: 'post', p: '/api/v1/nodes/switch',  body: [ 'node_id' ] },
	// policy 是嵌套对象：rpcd 把所有 arg 当 String，经 jsonArg 收 JSON 字符串再解回对象。
	'proxy-set':          { m: 'post', p: '/api/v1/plugin/proxy',  body: [ 'policy' ], jsonArg: 'policy' },
	'smart-gateway-plan': { m: 'post', p: '/api/v1/smart-gateway/plan', rawJsonArg: 'config', timeout: 30 },
	'smart-gateway-trial': { m: 'post', p: '/api/v1/smart-gateway/trial', rawJsonArg: 'config', timeout: 30 },
	'smart-gateway-confirm': { m: 'post', p: '/api/v1/smart-gateway/confirm', rawJsonArg: 'config', timeout: 30 },
	'smart-gateway-revert': { m: 'post', p: '/api/v1/smart-gateway/revert', rawJsonArg: 'config', timeout: 30 },
	'smart-gateway-explain': { m: 'post', p: '/api/v1/smart-gateway/explain', rawJsonArg: 'config', timeout: 30 },
	'smart-gateway-dns-check': { m: 'post', p: '/api/v1/smart-gateway/dns/check', rawJsonArg: 'config', timeout: 30 },
	'proxy-gateway-dns-set': { m: 'post', p: '/api/v1/plugin/proxy/gateway-dns', rawJsonArg: 'config' },
	// remote-monitor-set：是否接受云端远程监控与指令执行策略（走 localapi 权威）
	'remote-monitor-set': { m: 'post', p: '/api/v1/policy/remote-monitor', body: [ 'enabled' ], boolBody: [ 'enabled' ] },
	// route-apply：固定 argv 的 OS 路由/防火墙应用（Go apply --auto）
	'route-apply':        { m: 'post', p: '/api/v1/command', fixedArgv: [ 'apply', '--auto' ] },
	// route-manage：白名单参数受控的 OS 路由增删（Go mynet route add|del，不接受任意 argv）
	'route-manage':       { m: 'post', p: '/api/v1/command', routeManage: true },
	// UTC 全局开关、单对端 TCP 意图开关、个人 Relay Edge 共享开关与配置
	'utc-accel-set':      { m: 'put',  p: '/api/v1/utc/acceleration', body: [ 'enabled' ], boolBody: [ 'enabled' ] },
	'utc-pair-set':       { m: 'put',  p: '/api/v1/utc/pairs/', utcPair: true },
	'utc-relay-toggle':   { m: 'put',  p: '/api/v1/utc/relay/toggle', body: [ 'enabled' ], boolBody: [ 'enabled' ] },
	'utc-relay-config':   { m: 'post', p: '/api/v1/utc/relay/config', body: [ 'listen_port', 'bandwidth_mbps', 'max_pairs', 'ipv4_external_port', 'ipv4_host_override' ], intBody: [ 'listen_port', 'bandwidth_mbps', 'max_pairs', 'ipv4_external_port' ], omitEmpty: true },
	service:              { m: 'post', p: '/api/v1/command', service: true },
	// daemon-service：由 rpcd 直接调用固定 OpenWrt init 脚本启停 mynetd（mynetd 停止时仍可拉起）
	'daemon-service':     { m: 'post', localActionCmd: {
		start:   '/etc/init.d/mynetd start',
		stop:    '/etc/init.d/mynetd stop',
		restart: '/etc/init.d/mynetd restart'
	} },
	// upgrade-run / upgrade-rollback：通过本机 0600 运维令牌向 mynetd 提交已确认的 v2 升级/回滚指令（不向 WebUI 暴露令牌）
	'upgrade-run':        { m: 'post', p: '/api/v1/upgrade/run', body: [ 'plan_id', 'generation', 'idempotency_key', 'channel', 'package', 'confirmed' ], boolBody: [ 'confirmed' ], required: [ 'confirmed' ], omitEmpty: true, requireConfirmed: true, requireOperatorToken: true, timeout: 20 },
	'upgrade-rollback':   { m: 'post', p: '/api/v1/upgrade/rollback', body: [ 'generation', 'idempotency_key', 'confirmed' ], boolBody: [ 'confirmed' ], required: [ 'confirmed' ], omitEmpty: true, requireConfirmed: true, requireOperatorToken: true, timeout: 20 },
	// luci-native-upgrade：仅通过原生包管理器（apk/opkg）升级 luci-app-mynet，绝不重启无关隧道服务
	'luci-native-upgrade': { m: 'post', luciNativeUpgrade: true }
};

function call(name, req) {
	const e = TABLE[name];
	if (!e)
		return { success: false, error: 'unknown-method', detail: name };

	const args = (req && req.args != null) ? req.args : {};
	const background = e.upgradePlanQuery && args.background == '1';
	const cacheKey = e.upgradePlanQuery
		? (name + (background ? ':preview:' : ':') + (args.channel != null ? trim('' + args.channel) : '') + ':' + (args.package != null ? trim('' + args.package) : ''))
		: name;
	const now = time();
	if (e.m == 'get' && e.ttl > 0) {
		const hit = CACHE[cacheKey];
		if (hit && (now - hit.ts) < e.ttl)
			return hit.val;
	}
	if (e.luciNativeUpgrade) {
		const conf = args.confirmed;
		if (!(conf === true || conf == 'true' || conf == '1'))
			return { success: false, error: 'bad-param', detail: 'confirmed' };
		const cmdStr = 'if command -v apk >/dev/null 2>&1; then apk update && apk upgrade luci-app-mynet; elif command -v opkg >/dev/null 2>&1; then opkg update && opkg upgrade luci-app-mynet; else echo "no native package manager"; exit 1; fi 2>&1';
		let lr2;
		try { lr2 = run(cmdStr); }
		catch (lerr2) { return { success: false, error: 'upstream', detail: 'luci-native-upgrade failed' }; }
		CACHE = {};
		if (lr2.code !== 0)
			return { success: false, error: 'upstream', detail: substr(lr2.out != '' ? lr2.out : 'luci native upgrade failed', 0, 200) };
		return { success: true, data: { package: 'luci-app-mynet', tunnel_restarted: false, output: lr2.out } };
	}
	if (e.localActionCmd) {
		const act = args.action != null ? args.action : '';
		const actCmd = e.localActionCmd[act];
		if (actCmd == null)
			return { success: false, error: 'bad-param', detail: 'action' };
		let dr;
		try { dr = run(actCmd + ' 2>&1'); }
		catch (derr) { return { success: false, error: 'upstream', detail: 'daemon-service failed' }; }
		CACHE = {};
		if (dr.code !== 0)
			return { success: false, error: 'upstream', detail: substr(dr.out != '' ? dr.out : ('mynetd ' + act + ' failed'), 0, 200) };
		return { success: true, data: { action: act, output: dr.out } };
	}
	if (e.localCmd) {
		let lr;
		try { lr = run(e.localCmd); }
		catch (lerr) { return { success: false, error: 'upstream', detail: 'kernel-routes failed' }; }
		if (lr.code !== 0)
			return { success: false, error: 'upstream', detail: 'ip route failed' };
		const lines = lr.out != '' ? split(lr.out, '\n') : [];
		const routes = [];
		const routeTypes = {
			blackhole: true, unreachable: true, prohibit: true, throw: true,
			unicast: true, local: true, broadcast: true, anycast: true, multicast: true, nat: true
		};
		for (let li = 0; li < length(lines); li++) {
			const ln = trim(lines[li]);
			if (ln == '')
				continue;
			const parts = split(ln, /\s+/);
			let startIdx = 1;
			let rtype = '';
			let dest = parts[0] != null ? parts[0] : '';
			if (routeTypes[dest] && length(parts) >= 2) {
				rtype = dest;
				dest = parts[1];
				startIdx = 2;
			}
			const rec = { dest: dest, type: rtype, via: '', dev: '', proto: '', scope: '', metric: '', raw: ln };
			for (let pi = startIdx; pi < length(parts) - 1; pi++) {
				const k = parts[pi];
				if (k == 'via') { rec.via = parts[pi + 1]; pi++; }
				else if (k == 'dev') { rec.dev = parts[pi + 1]; pi++; }
				else if (k == 'proto') { rec.proto = parts[pi + 1]; pi++; }
				else if (k == 'scope') { rec.scope = parts[pi + 1]; pi++; }
				else if (k == 'metric') { rec.metric = parts[pi + 1]; pi++; }
			}
			push(routes, rec);
		}
		const env = { success: true, data: { routes: routes } };
		if (e.ttl > 0)
			CACHE[name] = { ts: now, val: env };
		return env;
	}
	let url = API + e.p;

	if (e.upgradePlanQuery) {
		const qparts = [];
		if (args.channel != null && trim('' + args.channel) != '') {
			const ch = trim('' + args.channel);
			if (ch != 'stable' && ch != 'beta' && ch != 'dev')
				return { success: false, error: 'bad-param', detail: 'channel' };
			push(qparts, 'channel=' + ch);
		}
		if (args.package != null && trim('' + args.package) != '') {
			const pk = trim('' + args.package);
			if (!match(pk, /^[A-Za-z0-9._-]+$/))
				return { success: false, error: 'bad-param', detail: 'package' };
			push(qparts, 'package=' + pk);
		}
		if (background) {
			if (length(qparts))
				return { success: false, error: 'bad-param', detail: 'background' };
			push(qparts, 'background=1');
		}
		if (length(qparts) > 0)
			url += '?' + join('&', qparts);
	}
	if (e.lines && args.lines != null) {
		if (!match(args.lines, /^[0-9]{1,4}$/))
			return { success: false, error: 'bad-param', detail: 'lines' };
		url += '?lines=' + args.lines;
	}

	const timeoutSec = e.timeout != null ? e.timeout : ((e.m == 'post' || e.m == 'put') ? 25 : 10);
	let cmd = "curl -sS -m " + timeoutSec + " -w '\\n%{http_code}' ";

	if (e.m == 'post' || e.m == 'put') {
		let data;

		if (e.fixedArgv) {
			data = { argv: e.fixedArgv };
		}
		else if (e.utcPair) {
			const pid = trim(args.peer_id != null ? args.peer_id : '');
			if (!match(pid, /^[0-9]{1,20}$/))
				return { success: false, error: 'bad-param', detail: 'peer_id' };
			const intent = trim(args.intent != null ? args.intent : '');
			if (intent != 'on' && intent != 'off')
				return { success: false, error: 'bad-param', detail: 'intent' };
			url += pid;
			data = { intent: intent };
		}
		else if (e.routeManage) {
			const act = args.action != null ? args.action : '';
			if (act != 'add' && act != 'del')
				return { success: false, error: 'bad-param', detail: 'action' };
			const dest = trim(args.dest != null ? args.dest : '');
			if (!match(dest, /^[0-9.\/]+$/))
				return { success: false, error: 'bad-param', detail: 'dest' };
			const argv = [ 'route', act, '--dest', dest ];
			const via = trim(args.via != null ? args.via : '');
			const dev = trim(args.dev != null ? args.dev : '');
			if (via != '') {
				if (!match(via, /^[0-9.]+$/))
					return { success: false, error: 'bad-param', detail: 'via' };
				push(argv, '--via', via);
			}
			if (dev != '' && dev != '—') {
				if (!match(dev, /^[A-Za-z0-9._-]+$/))
					return { success: false, error: 'bad-param', detail: 'dev' };
				push(argv, '--dev', dev);
			}
			if (act == 'add' && via == '' && dev == '')
				return { success: false, error: 'bad-param', detail: 'via_or_dev' };
			data = { argv: argv };
		}
		else if (e.service) {
			const act = args.action;
			if (act != 'start' && act != 'stop' && act != 'reload' && act != 'restart')
				return { success: false, error: 'bad-param', detail: 'action' };
			// Legacy callers only supported GNB. New clients always send the active driver.
			const driver = args.driver == null ? 'gnb' : args.driver;
			if (driver != 'gnb' && driver != 'wireguard')
				return { success: false, error: 'bad-param', detail: 'driver' };
			data = { argv: [ 'service', act, driver ] };
		}
		else if (e.rawJsonArg) {
			let d2 = null;
			try { d2 = json(args[e.rawJsonArg]); } catch (je) { d2 = null; }
			if (d2 == null || type(d2) != 'object')
				return { success: false, error: 'bad-param', detail: e.rawJsonArg };
			data = d2;
		}
		else {
			data = {};
			// 用下标遍历数组：ucode 的 `for (k in array)` 取的是元素值而非下标。
			const names = e.body != null ? e.body : [];
			for (let bi = 0; bi < length(names); bi++) {
				const fld = names[bi];
				if (args[fld] == null)
					continue;
				let v = args[fld];
				if (e.omitEmpty && trim('' + v) == '')
					continue;
				if (e.jsonArg == fld) {
					let d2 = null;
					try { d2 = json(v); } catch (je) { d2 = null; }
					if (d2 == null)
						return { success: false, error: 'bad-param', detail: fld };
					if (fld == 'policy' && (type(d2) != 'object' ||
					    (d2.role != null && d2.role != 'client') || d2.acl != null))
						return { success: false, error: 'bad-param', detail: fld };
					v = d2;
				}
				data[fld] = v;
			}
			const reqs = e.required != null ? e.required : [];
			for (let ri = 0; ri < length(reqs); ri++) {
				const rf = reqs[ri];
				if (data[rf] == null || trim(data[rf]) == '')
					return { success: false, error: 'bad-param', detail: rf };
			}
			const bools = e.boolBody != null ? e.boolBody : [];
			for (let b2 = 0; b2 < length(bools); b2++) {
				const bf = bools[b2];
				if (data[bf] != null) {
					const bv = data[bf];
					if (bv === true || bv == 'true' || bv == '1')
						data[bf] = true;
					else if (bv === false || bv == 'false' || bv == '0')
						data[bf] = false;
					else
						return { success: false, error: 'bad-param', detail: bf };
				}
			}
			const ints = e.intBody != null ? e.intBody : [];
			for (let i2 = 0; i2 < length(ints); i2++) {
				const inf = ints[i2];
				if (data[inf] != null) {
					const iv = trim('' + data[inf]);
					if (!match(iv, /^[0-9]{1,6}$/))
						return { success: false, error: 'bad-param', detail: inf };
					data[inf] = +iv;
				}
			}
		}

		if (name == 'active' && data.connect === true) {
			if (!data.tenant || !data.node || data.setup_only === true)
				return { success: false, error: 'bad-param', detail: 'tenant/node' };
			url = API + '/api/v1/config/activate-connect';
		}
		if (e.requireConfirmed && data.confirmed !== true)
			return { success: false, error: 'bad-param', detail: 'confirmed' };
		if (e.requireOperatorToken) {
			const tr = run("cat /etc/mynet/var/upgrade-operator.token 2>/dev/null");
			const tok = tr.code === 0 ? trim(tr.out) : '';
			if (length(tok) < 32)
				return { success: false, error: 'session-rejected', detail: 'operator-token-unavailable' };
			cmd += "-H " + shellquote('Authorization: Bearer ' + tok) + " ";
		}
		const verb = (e.m == 'put') ? 'PUT' : 'POST';
		cmd += "-X " + verb + " -H 'Content-Type: application/json' --data " + shellquote(sprintf('%J', data)) + " ";
		// A failed response does not prove the operation left the router unchanged.
		CACHE = {};
	}

	let result;
	try { result = run(cmd + shellquote(url)); }
	catch (err) { return { success: false, error: 'daemon-unavailable' }; }
	if (result.code !== 0)
		return { success: false, error: result.code == 28 ? 'timeout' : 'daemon-unavailable' };
	const out = result.out;
	const idx = rindex(out, '\n');
	if (idx < 0)
		return { success: false, error: 'daemon-unavailable' };

	const code = trim(substr(out, idx + 1));
	const body = substr(out, 0, idx);

	if (code == '000')
		return { success: false, error: 'timeout' };
	if (code == '401' || code == '403')
		return { success: false, error: 'session-rejected', status: +code };
	if (substr(code, 0, 1) != '2') {
		// A conflict can also be a rejected setting. Do not echo raw response bodies.
		let failure = null;
		try { failure = json(body); } catch (err) {}
		if (type(failure) != 'object' || !failure)
			failure = {};
		if (code == '409' && (failure.code == 'operation_in_progress' ||
		    failure.reason_code == 'UTC_BUSY' || (!failure.code && !failure.reason_code && !failure.message)))
			return { success: false, error: 'operation-in-progress', status: 409 };
		const result = { success: false, error: 'upstream', status: +code };
		if (name != 'runtime' && name != 'keys' && name != 'wizard-login' && type(failure.message) == 'string')
			result.detail = substr(failure.message, 0, 200);
		return result;
	}

	let envelope;
	try { envelope = json(body); }
	catch (e2) { return { success: false, error: 'bad-json' }; }
	if (substr(trim(body), 0, 1) != '{' ||
	    (envelope.success !== true && envelope.success !== false))
		return { success: false, error: 'invalid-envelope' };
	// Never send raw driver files (including wg.conf) to LuCI or its cache.
	if (name == 'runtime') {
		const rt = envelope.data;
		if (!envelope.success || !rt || type(rt) != 'object')
			return { success: false, error: 'invalid-envelope' };
		envelope = { success: true, data: {
			node_id: rt.node_id, virtual_ip: rt.virtual_ip, interface: rt.interface, vpn_type: rt.vpn_type,
			peer_count: rt.peer_count, network_count: rt.network_count, endpoint_count: rt.endpoint_count
		} };
	}
	if (e.m == 'get' && e.ttl > 0 && envelope.success === true &&
	    !(background && envelope.data && envelope.data.checking === true))
		CACHE[cacheKey] = { ts: now, val: envelope };
	return envelope;
}

const methods = {
	status:               { call: (req) => call('status', req) },
	'node-status':        { call: (req) => call('node-status', req) },
	nodes:                { call: (req) => call('nodes', req) },
	'cloud-nodes':        { call: (req) => call('cloud-nodes', req) },
	identity:             { call: (req) => call('identity', req) },
	runtime:              { call: (req) => call('runtime', req) },
	tenants:              { call: (req) => call('tenants', req) },
	'wizard-state':       { call: (req) => call('wizard-state', req) },
	'experience-state':   { call: (req) => call('experience-state', req) },
	metrics:              { call: (req) => call('metrics', req) },
	'proxy-status':       { call: (req) => call('proxy-status', req) },
	'smart-gateway-state': { call: (req) => call('smart-gateway-state', req) },
	'proxy-gateway-dns-status': { call: (req) => call('proxy-gateway-dns-status', req) },
	'remote-monitor':     { call: (req) => call('remote-monitor', req) },
	'peer-names':         { call: (req) => call('peer-names', req) },
	'utc-status':         { call: (req) => call('utc-status', req) },
	'utc-pairs':          { call: (req) => call('utc-pairs', req) },
	'utc-relay-status':   { call: (req) => call('utc-relay-status', req) },
	'kernel-routes':      { call: (req) => call('kernel-routes', req) },
	'upgrade-plan':       { args: { channel: 'channel', package: 'package', background: 'background' }, call: (req) => call('upgrade-plan', req) },
	'upgrade-status':     { call: (req) => call('upgrade-status', req) },
	logs:                 { args: { lines: 'lines' }, call: (req) => call('logs', req) },
	'wizard-login':       { args: { email: 'email', password: 'password' }, call: (req) => call('wizard-login', req) },
	'wizard-logout':      { call: (req) => call('wizard-logout', req) },
	connect:              { call: (req) => call('connect', req) },
	'route-apply':        { call: (req) => call('route-apply', req) },
	'route-manage':       { args: { action: 'action', dest: 'dest', via: 'via', dev: 'dev' }, call: (req) => call('route-manage', req) },
	apply:                { args: { start: 'start' }, call: (req) => call('apply', req) },
	keys:                 { args: { generate: 'generate', private_hex: 'private_hex', public_hex: 'public_hex', node_id: 'node_id', vpn_type: 'vpn_type' }, call: (req) => call('keys', req) },
	active:               { args: { tenant: 'tenant', node: 'node', setup_only: 'setup_only', vpn_type: 'vpn_type', connect: 'connect' }, call: (req) => call('active', req) },
	prepare:              { call: (req) => call('prepare', req) },
	'switch-node':        { args: { node_id: 'node_id' }, call: (req) => call('switch-node', req) },
	'proxy-set':          { args: { policy: 'policy' }, call: (req) => call('proxy-set', req) },
	'smart-gateway-plan': { args: { config: 'config' }, call: (req) => call('smart-gateway-plan', req) },
	'smart-gateway-trial': { args: { config: 'config' }, call: (req) => call('smart-gateway-trial', req) },
	'smart-gateway-confirm': { args: { config: 'config' }, call: (req) => call('smart-gateway-confirm', req) },
	'smart-gateway-revert': { args: { config: 'config' }, call: (req) => call('smart-gateway-revert', req) },
	'smart-gateway-explain': { args: { config: 'config' }, call: (req) => call('smart-gateway-explain', req) },
	'smart-gateway-dns-check': { args: { config: 'config' }, call: (req) => call('smart-gateway-dns-check', req) },
	'proxy-gateway-dns-set': { args: { config: 'config' }, call: (req) => call('proxy-gateway-dns-set', req) },
	'remote-monitor-set': { args: { enabled: 'enabled' }, call: (req) => call('remote-monitor-set', req) },
	'utc-accel-set':      { args: { enabled: 'enabled' }, call: (req) => call('utc-accel-set', req) },
	'utc-pair-set':       { args: { peer_id: 'peer_id', intent: 'intent' }, call: (req) => call('utc-pair-set', req) },
	'utc-relay-toggle':   { args: { enabled: 'enabled' }, call: (req) => call('utc-relay-toggle', req) },
	'utc-relay-config':   { args: { listen_port: 'listen_port', bandwidth_mbps: 'bandwidth_mbps', max_pairs: 'max_pairs', ipv4_external_port: 'ipv4_external_port', ipv4_host_override: 'ipv4_host_override' }, call: (req) => call('utc-relay-config', req) },
	service:              { args: { action: 'action', driver: 'driver' }, call: (req) => call('service', req) },
	'daemon-service':     { args: { action: 'action' }, call: (req) => call('daemon-service', req) },
	'upgrade-run':        { args: { plan_id: 'plan_id', generation: 'generation', idempotency_key: 'idempotency_key', channel: 'channel', package: 'package', confirmed: 'confirmed' }, call: (req) => call('upgrade-run', req) },
	'upgrade-rollback':   { args: { generation: 'generation', idempotency_key: 'idempotency_key', confirmed: 'confirmed' }, call: (req) => call('upgrade-rollback', req) },
	'luci-native-upgrade': { args: { confirmed: 'confirmed' }, call: (req) => call('luci-native-upgrade', req) }
};

return { mynet: methods };
