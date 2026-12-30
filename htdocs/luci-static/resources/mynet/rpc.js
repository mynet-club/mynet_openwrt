'use strict';
'require baseclass';
'require rpc';
'require ui';

// ── 暴露给 check_bridge_acl.sh 的方法清单（与 mynet.uc / acl.d 三方逐一对齐）──
const METHODS = Object.freeze([
	'status',
	'node-status',
	'nodes',
	'cloud-nodes',
	'identity',
	'runtime',
	'tenants',
	'wizard-state',
	'experience-state',
	'metrics',
	'logs',
	'proxy-status',
	'smart-gateway-state',
	'proxy-gateway-dns-status',
	'remote-monitor',
	'peer-names',
	'utc-status',
	'utc-pairs',
	'utc-relay-status',
	'kernel-routes',
	'wizard-login',
	'wizard-logout',
	'connect',
	'apply',
	'keys',
	'active',
	'prepare',
	'switch-node',
	'proxy-set',
	'smart-gateway-plan',
	'smart-gateway-trial',
	'smart-gateway-confirm',
	'smart-gateway-revert',
	'smart-gateway-explain',
	'smart-gateway-dns-check',
	'proxy-gateway-dns-set',
	'service',
	'daemon-service',
	'route-apply',
	'remote-monitor-set',
	'route-manage',
	'utc-accel-set',
	'utc-pair-set',
	'utc-relay-toggle',
	'utc-relay-config',
	'upgrade-plan',
	'upgrade-status',
	'upgrade-run',
	'upgrade-rollback',
	'luci-native-upgrade'
]);

const ERROR_TEXT = {
	'daemon-unavailable': _('mynetd daemon is not reachable on 127.0.0.1:8096. Check service mynetd.'),
	'timeout': _('Request to mynetd timed out.'),
	'operation-in-progress': _('Another operation is already in progress. Please retry shortly.'),
	'session-rejected': _('Session expired or unauthorized. Please sign in again via Setup Wizard.'),
	'bad-json': _('mynetd returned invalid JSON.'),
	'invalid-envelope': _('mynetd returned an unexpected response envelope.'),
	'bad-param': _('Invalid parameter.'),
	'upstream': _('Upstream request failed.')
};

function ensureStyles() {
	if (typeof document === 'undefined' || !document.head)
		return;
	if (document.getElementById('mynet-theme-css'))
		return;
	const baseHref = (typeof L !== 'undefined' && typeof L.resource === 'function')
		? L.resource('mynet/css/mynet.css')
		: '/luci-static/resources/mynet/css/mynet.css';
	const href = baseHref + (baseHref.indexOf('?') >= 0 ? '&' : '?') + 'v=883fcf28';
	const link = document.createElement('link');
	link.id = 'mynet-theme-css';
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}
ensureStyles();

function declare(method, params) {
	const spec = { object: 'mynet', method: method };
	if (params && params.length)
		spec.params = params;
	return rpc.declare(spec);
}

const raw = {
	status:             declare('status'),
	nodeStatus:         declare('node-status'),
	nodes:              declare('nodes'),
	cloudNodes:         declare('cloud-nodes'),
	identity:           declare('identity'),
	runtime:            declare('runtime'),
	tenants:            declare('tenants'),
	wizardState:        declare('wizard-state'),
	experienceState:    declare('experience-state'),
	metrics:            declare('metrics'),
	logs:               declare('logs', ['lines']),
	proxyStatus:        declare('proxy-status'),
	smartGatewayState: declare('smart-gateway-state'),
	proxyGatewayDnsStatus: declare('proxy-gateway-dns-status'),
	remoteMonitor:      declare('remote-monitor'),
	peerNames:          declare('peer-names'),
	utcStatus:          declare('utc-status'),
	utcPairs:           declare('utc-pairs'),
	utcRelayStatus:     declare('utc-relay-status'),
	kernelRoutes:       declare('kernel-routes'),
	wizardLogin:        declare('wizard-login', ['email', 'password']),
	wizardLogout:       declare('wizard-logout'),
	connect:            declare('connect'),
	apply:              declare('apply', ['start']),
	keys:               declare('keys', ['generate', 'private_hex', 'public_hex', 'node_id', 'vpn_type']),
	active:             declare('active', ['tenant', 'node', 'setup_only', 'vpn_type', 'connect']),
	prepare:            declare('prepare'),
	switchNode:         declare('switch-node', ['node_id']),
	proxySet:           declare('proxy-set', ['policy']),
	smartGatewayPlan: declare('smart-gateway-plan', ['config']),
	smartGatewayTrial: declare('smart-gateway-trial', ['config']),
	smartGatewayConfirm: declare('smart-gateway-confirm', ['config']),
	smartGatewayRevert: declare('smart-gateway-revert', ['config']),
	smartGatewayExplain: declare('smart-gateway-explain', ['config']),
	smartGatewayDnsCheck: declare('smart-gateway-dns-check', ['config']),
	proxyGatewayDnsSet: declare('proxy-gateway-dns-set', ['config']),
	service:            declare('service', ['action', 'driver']),
	daemonService:      declare('daemon-service', ['action']),
	routeApply:         declare('route-apply'),
	remoteMonitorSet:   declare('remote-monitor-set', ['enabled']),
	routeManage:        declare('route-manage', ['action', 'dest', 'via', 'dev']),
	utcAccelSet:        declare('utc-accel-set', ['enabled']),
	utcPairSet:         declare('utc-pair-set', ['peer_id', 'intent']),
	utcRelayToggle:     declare('utc-relay-toggle', ['enabled']),
	utcRelayConfig:     declare('utc-relay-config', ['listen_port', 'bandwidth_mbps', 'max_pairs', 'ipv4_external_port', 'ipv4_host_override']),
	upgradePlan:        declare('upgrade-plan', ['channel', 'package', 'background']),
	upgradeStatus:      declare('upgrade-status'),
	upgradeRun:         declare('upgrade-run', ['plan_id', 'generation', 'idempotency_key', 'channel', 'package', 'confirmed']),
	upgradeRollback:    declare('upgrade-rollback', ['generation', 'idempotency_key', 'confirmed']),
	luciNativeUpgrade:  declare('luci-native-upgrade', ['confirmed'])
};

// ── L1 浏览器多级缓存（内存 + sessionStorage + 并发去重，写后自动失效）──
const CACHE_PREFIX = 'mynet_cache_v1:';
const memCache = {};
const inflight = {};
// Older builds persisted raw driver configuration in the tab.
invalidateCache(['runtime']);

function cacheRead(key, ttlMs) {
	const now = Date.now();
	const m = memCache[key];
	if (m && (now - m.ts) < ttlMs)
		return m.data;
	try {
		if (typeof sessionStorage !== 'undefined') {
			const s = sessionStorage.getItem(CACHE_PREFIX + key);
			if (s) {
				const parsed = JSON.parse(s);
				if (parsed && (now - parsed.ts) < ttlMs) {
					memCache[key] = parsed;
					return parsed.data;
				}
			}
		}
	} catch (e) { /* ignore storage quota / private mode */ }
	return undefined;
}

function cacheWrite(key, data) {
	const entry = { ts: Date.now(), data: data };
	memCache[key] = entry;
	try {
		if (typeof sessionStorage !== 'undefined')
			sessionStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
	} catch (e) { /* ignore */ }
}

function invalidateCache(keys) {
	if (Array.isArray(keys) && keys.length) {
		keys.forEach(function(k) {
			delete memCache[k];
			delete inflight[k];
			try {
				if (typeof sessionStorage !== 'undefined')
					sessionStorage.removeItem(CACHE_PREFIX + k);
			} catch (e) { /* ignore */ }
		});
		return;
	}
	Object.keys(memCache).forEach(function(k) { delete memCache[k]; });
	Object.keys(inflight).forEach(function(k) { delete inflight[k]; });
	try {
		if (typeof sessionStorage !== 'undefined') {
			const toDel = [];
			for (let i = 0; i < sessionStorage.length; i++) {
				const k = sessionStorage.key(i);
				if (k && k.indexOf(CACHE_PREFIX) === 0)
					toDel.push(k);
			}
			toDel.forEach(function(k) { sessionStorage.removeItem(k); });
		}
	} catch (e) { /* ignore */ }
}

function formatError(res) {
	if (!res)
		return ERROR_TEXT['daemon-unavailable'];
	if (res instanceof Error)
		return res.message || String(res);
	if (typeof res === 'string')
		return res;
	if (res.message)
		return String(res.message);
	if (res.error === 'upstream' && res.status === 404 && !res.detail)
		return _('The requested mynetd endpoint was not found (HTTP 404). Check the installed MyNet Agent version.');
	const base = ERROR_TEXT[res.error] || res.error || _('Operation failed');
	return res.detail ? (base + ' (' + String(res.detail) + ')') : base;
}

function unwrap(res) {
	if (!res || res.success !== true) {
		const err = new Error(formatError(res));
		err.code = res && res.error ? res.error : 'error';
		err.raw = res;
		throw err;
	}
	return res.data !== undefined ? res.data : res;
}

function invoke(fn, ...args) {
	return Promise.resolve().then(() => fn.apply(null, args)).then(unwrap, function(err) {
		if (err && !err.code && /timed?\s*out|ubus code 7/i.test(String(err.message || err)))
			err.code = 'timeout';
		throw err;
	});
}

function mutate(fn, ...args) {
	// A timed-out operation may already have changed the active profile.
	return invoke(fn, ...args).finally(() => invalidateCache());
}

function safe(fn, ...args) {
	return invoke(fn, ...args).then(
		data => ({ ok: true, data: data, error: null }),
		err => ({ ok: false, data: null, error: err })
	);
}

function cachedSafe(key, fn, ttlMs, opts) {
	const force = !!(opts && opts.force);
	const ttl = ttlMs != null ? ttlMs : 30000;
	if (!force && inflight[key])
		return inflight[key];
	if (force)
		invalidateCache([key]);
	if (!force && ttl > 0) {
		const hit = cacheRead(key, ttl);
		if (hit !== undefined)
			return Promise.resolve({ ok: true, data: hit, error: null });
	}
	const p = safe(fn).then(function(res) {
		// A mutation or a newer refresh superseded this read.
		if (inflight[key] !== p)
			return res;
		delete inflight[key];
		if (res.ok && ttl > 0 && key !== 'runtime')
			cacheWrite(key, res.data);
		return res;
	});
	inflight[key] = p;
	return p;
}

// LuCI treats a scalar string as HTML. Arrays append strings as text nodes.
function notify(msg, type) {
	const tone = type || 'info';
	const timeout = tone === 'error' ? 6000 : 3500;
	if (typeof ui.addTimeLimitedNotification === 'function') {
		ui.addTimeLimitedNotification(null, E('p', {}, [String(msg)]), timeout, tone);
		return;
	}
	const node = ui.addNotification(null, E('p', {}, [String(msg)]), tone);
	if (node && typeof setTimeout === 'function') {
		setTimeout(function() {
			if (node.parentNode)
				node.parentNode.removeChild(node);
		}, timeout);
	}
}

function confirmAction(title, message, confirmLabel, tone) {
	return new Promise(function(resolve) {
		if (typeof ui.showModal !== 'function') {
			resolve(typeof confirm === 'function' && !!confirm(String(title || '') + '\n' + String(message || '')));
			return;
		}
		let settled = false;
		const done = function(ok) {
			if (settled)
				return;
			settled = true;
			if (typeof ui.hideModal === 'function')
				ui.hideModal();
			resolve(ok);
		};
		const btnClass = tone === 'danger'
			? 'btn cbi-button cbi-button-reset'
			: 'btn cbi-button cbi-button-action';
		ui.showModal(String(title || _('Confirm')), [
			E('p', { 'class': 'mn-modal-msg' }, [String(message || '')]),
			E('div', { 'class': 'right mn-modal-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					click: function() { done(false); }
				}, _('Cancel')),
				E('button', {
					'class': btnClass,
					click: function() { done(true); }
				}, [String(confirmLabel || _('OK'))])
			])
		]);
	});
}

function withBusy(btn, fn, busyLabel) {
	if (btn && btn.mynetPending)
		return Promise.resolve();
	const origText = btn ? btn.textContent : '';
	if (btn) {
		btn.mynetPending = true;
		btn.disabled = true;
		btn.textContent = busyLabel || _('Working...');
	}
	return Promise.resolve().then(fn).finally(function() {
		if (btn) {
			delete btn.mynetPending;
			btn.disabled = false;
			btn.textContent = origText;
		}
	});
}

function formatBytes(n) {
	const v = Number(n);
	if (!isFinite(v) || v < 0)
		return '—';
	if (v < 1024)
		return v + ' B';
	const units = ['KB', 'MB', 'GB', 'TB'];
	let u = -1, x = v;
	do {
		x /= 1024;
		u++;
	} while (x >= 1024 && u < units.length - 1);
	return x.toFixed(1) + ' ' + units[u];
}

function badge(label, tone) {
	const valid = ['ok', 'warn', 'err', 'info', 'muted'];
	const cls = valid.indexOf(tone) >= 0 ? tone : 'info';
	return E('span', { 'class': 'mn-badge mn-badge-' + cls }, [String(label)]);
}

function mono(text) {
	const s = text == null ? '' : String(text).trim();
	if (!s || s === '—')
		return '—';
	return E('span', { 'class': 'mn-mono' }, [s]);
}

function kvTable(rows) {
	return E('div', { 'class': 'table mn-kv' }, rows.map(function(row) {
		return E('div', { 'class': 'tr' }, [
			E('div', { 'class': 'td left mn-kv-key' }, [row[0]]),
			E('div', { 'class': 'td left mn-kv-val' }, [(row[1] == null || row[1] === '') ? '—' : row[1]])
		]);
	}));
}

function tableWrap(rows) {
	// Narrow LuCI themes hide column headings. Keep the translated label on each cell.
	const header = rows[0].children;
	for (let i = 1; i < rows.length; i++) {
		const cells = rows[i].children;
		for (let j = 0; j < cells.length && j < header.length; j++)
			cells[j].setAttribute('data-mn-label', header[j].textContent);
	}
	return E('div', { 'class': 'mn-table-wrap' }, [
		E('div', { 'class': 'table' }, rows)
	]);
}

// Keep search local so a long peer or route list doesn't need an RPC per keystroke.
function rowFilter(entries, empty, label, initial, onQuery, include) {
	const count = E('span', { 'class': 'mn-muted mn-mono', 'aria-live': 'polite' });
	const input = E('input', {
		type: 'search', 'class': 'cbi-input-text', placeholder: label, 'aria-label': label,
		value: initial || '', autocomplete: 'off',
		input: ev => { onQuery(ev.currentTarget.value); update(); }
	});
	function update() {
		const query = input.value.trim().toLowerCase();
		let visible = 0, total = 0;
		for (const item of entries) {
			const eligible = !include || include(item);
			if (eligible) total++;
			const match = eligible && (!query || item.text.includes(query));
			item.row.style.display = match ? '' : 'none';
			if (match)
				visible++;
		}
		empty.style.display = visible ? 'none' : '';
		count.textContent = visible + ' / ' + total;
	}
	update();
	return { update, element: E('div', { 'class': 'mn-search' }, [input, count]) };
}

function emptyRow(colCount, message) {
	const cells = [E('div', { 'class': 'td left mn-empty' }, [String(message || '')])];
	for (let i = 1; i < colCount; i++)
		cells.push(E('div', { 'class': 'td left' }, ''));
	return E('div', { 'class': 'tr' }, cells);
}

function actionBar(buttons, isFormFooter) {
	return E('div', { 'class': isFormFooter ? 'mn-form-actions' : 'mn-actions' }, buttons);
}

function groupTitle(title, isFirst) {
	return E('h4', { 'class': isFirst ? 'mn-group-title mn-group-title-first' : 'mn-group-title' }, title);
}

function section(title, children) {
	const rawBody = Array.isArray(children) ? children : (children ? [children] : []);
	const body = rawBody.filter(function(c) { return c !== null && c !== undefined && c !== ''; });
	return E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, title),
		E('div', { 'class': 'mn-section-body' }, body)
	]);
}

function fallbackCopy(str) {
	if (typeof document === 'undefined')
		return false;
	const ta = document.createElement('textarea');
	ta.value = str;
	ta.setAttribute('readonly', '');
	ta.style.position = 'fixed';
	ta.style.top = '-9999px';
	document.body.appendChild(ta);
	ta.select();
	let ok = false;
	try {
		ok = document.execCommand('copy');
	} catch (e) {
		ok = false;
	}
	document.body.removeChild(ta);
	return ok;
}

function copyText(text) {
	const str = String(text || '');
	if (!str)
		return Promise.resolve(false);
	if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
		return navigator.clipboard.writeText(str).then(() => true, () => fallbackCopy(str));
	}
	return Promise.resolve(fallbackCopy(str));
}

function formatIp(val) {
	if (val == null || val === '')
		return '';
	const s = String(val).split('/')[0].trim();
	if (!s)
		return '';
	if (/^[0-9]+$/.test(s)) {
		const n = Number(s);
		if (isFinite(n) && n > 0 && n <= 4294967295) {
			return ((n >>> 24) & 255) + '.' + ((n >>> 16) & 255) + '.' + ((n >>> 8) & 255) + '.' + (n & 255);
		}
	}
	return s;
}

function extractPeerNames(res) {
	if (!res || !res.ok || !res.data || typeof res.data !== 'object')
		return {};
	if (res.data.names && typeof res.data.names === 'object')
		return res.data.names;
	return res.data;
}

// A local profile can stay connected after its account session has expired.
// The access token alone may renew, so check the refresh deadline or an actual rejection.
function sessionExpired(wizard, nodes) {
	const err = nodes && !nodes.ok && nodes.error;
	const until = Date.parse((wizard && wizard.refresh_token_expires_at) || '');
	return !!(err && err.code === 'session-rejected' && (!err.raw || err.raw.status !== 403)) ||
		(Number.isFinite(until) && until > 0 && until <= Date.now());
}

function nodeDrivers(node) {
	const value = node.vpn_type || node.driver;
	const drivers = Array.isArray(value) ? value : (value ? [value] : ['gnb', 'wireguard']);
	return drivers.map(d => String(d).toLowerCase()).filter(d => d === 'gnb' || d === 'wireguard');
}

// The node-status probe may describe GNB even on a WireGuard profile.
// Never attach another observer's peers, interface or actions to the active node.
function tunnelSnapshot(id, exp, metrics) {
	const node = exp.node || {};
	const wiz = exp.wizard || {};
	const active = String(id.node_id || node.active_node_id || wiz.node_id || node.node_id || '');
	const driver = String(id.driver || id.vpn_type || (wiz.identity && wiz.identity.driver) || node.driver || '').toLowerCase();
	const mismatch = node.config_mismatch || [node.node_id, node.active_node_id].some(n => n && String(n) !== active);
	const matches = !mismatch && (!node.driver || node.driver === driver);
	// Older bridges return the CLI envelope, newer ones return the metrics directly.
	if (typeof metrics.stdout === 'string') {
		try { metrics = JSON.parse(metrics.stdout) || {}; }
		catch (err) { metrics = {}; }
	}
	const vpn = Array.isArray(metrics.vpn) ? metrics.vpn : [];
	const metric = (!mismatch && driver && vpn.find(v => v && v.driver === driver)) || {};
	const current = matches ? node : {};
	const state = current.state || (metric.up === true ? 'RUNNING' : metric.up === false ? 'STOPPED' : 'UNKNOWN');
	return { active, driver, node: current, metric, state: String(state).toUpperCase(), mismatch: !!mismatch };
}

function observedPeerIps(id, exp) {
	const ips = Object.create(null);
	const snapshot = tunnelSnapshot(id, exp, {});
	const peers = snapshot.node.peers;
	if (Array.isArray(peers)) {
		peers.forEach(p => {
			if (p && p.node_id && (!p.local_node_id || String(p.local_node_id) === snapshot.active))
				ips[String(p.node_id)] = formatIp(p.overlay);
		});
	}
	return ips;
}

function stateBadge(state) {
	const labels = {
		READY: _('Ready'), READY_OFFLINE: _('Ready to start'), NEEDS_INSTALL: _('Installation required'),
		RUNNING: _('Running'), CONNECTED: _('Connected'), ONLINE: _('Online'),
		DEGRADED: _('Degraded'), NEEDS_CONFIGURATION: _('Needs Configuration'),
		NEEDS_LOGIN: _('Needs Sign In'), INITIALIZING: _('Initializing'), STOPPED: _('Stopped'),
		OFFLINE: _('Offline'), UNAVAILABLE: _('Unavailable'), ERROR: _('Error'), FAILED: _('Failed'),
		CONFIGURED: _('Configured'), INSTALLED: _('Installed'), UNINSTALLED: _('Uninstalled')
	};
	const s = String(state || '').toUpperCase();
	const tone = ['RUNNING', 'READY', 'CONNECTED', 'ONLINE'].includes(s) ? 'ok'
		: ['DEGRADED', 'NEEDS_CONFIGURATION', 'NEEDS_LOGIN', 'INITIALIZING', 'NEEDS_INSTALL'].includes(s) ? 'warn'
		: ['ERROR', 'FAILED', 'UNAVAILABLE'].includes(s) ? 'err' : 'muted';
	return badge(labels[s] || _('Unknown'), tone);
}

function gatewayBadge(gw) {
	return typeof gw.connected === 'boolean'
		? badge(gw.connected ? _('Connected') : _('Disconnected'), gw.connected ? 'ok' : 'warn')
		: badge(_('Unknown'), 'muted');
}

function shortNodeId(id) {
	const s = String(id || '').trim();
	if (!s)
		return '';
	return '#' + (s.length > 4 ? s.slice(-4) : s);
}

function nodeOptionLabel(name, id, ip) {
	const cleanName = String(name || '').trim() || _('Unnamed Node');
	const cleanIp = formatIp(ip);
	const shortId = shortNodeId(id);
	const parts = [cleanName];
	if (cleanIp)
		parts.push(cleanIp);
	if (shortId)
		parts.push(shortId);
	return parts.join(' · ');
}

function nodeDisplay(name, id, ip) {
	const cleanName = String(name || '').trim();
	const cleanId = String(id || '').trim();
	const cleanIp = formatIp(ip);
	if (!cleanName && !cleanId && !cleanIp)
		return '—';
	const label = cleanName || _('Unnamed Node');
	const children = [E('span', { 'class': 'mn-node-name' }, [label])];
	if (cleanIp) {
		children.push(E('span', { 'class': 'mn-node-ip' }, [cleanIp]));
	}
	if (cleanId) {
		const shortId = shortNodeId(cleanId);
		children.push(E('span', { 'class': 'mn-node-id', title: cleanId }, [shortId]));
		const copyBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-neutral mn-copy-btn',
			title: cleanId,
			click: function(ev) {
				ev.preventDefault();
				const btn = ev.currentTarget;
				copyText(cleanId).then(function(ok) {
					if (ok) {
						const orig = btn.textContent;
						btn.textContent = _('Copied');
						setTimeout(function() { btn.textContent = orig; }, 1500);
						notify(_('Node ID copied.'), 'info');
					} else {
						notify(_('Copy failed.'), 'warning');
					}
				});
			}
		}, _('Copy'));
		children.push(copyBtn);
	}
	return E('span', { 'class': 'mn-node' }, children);
}

function tabs(items, activeKey, onChange) {
	const list = Array.isArray(items) ? items.filter(Boolean) : [];
	if (!list.length)
		return E('div', {});
	let current = list.some(it => it.key === activeKey) ? activeKey : list[0].key;
	const tabEls = [];
	const panelEls = [];

	function activate(key) {
		current = key;
		tabEls.forEach(function(entry) {
			entry.el.className = entry.key === current ? 'cbi-tab' : 'cbi-tab-disabled';
		});
		panelEls.forEach(function(entry) {
			entry.el.style.display = entry.key === current ? '' : 'none';
		});
		if (typeof onChange === 'function')
			onChange(current);
	}

	const menu = E('ul', { 'class': 'cbi-tabmenu' }, list.map(function(it) {
		const li = E('li', {
			'class': it.key === current ? 'cbi-tab' : 'cbi-tab-disabled'
		}, [
			E('a', {
				href: '#',
				click: function(ev) {
					ev.preventDefault();
					activate(it.key);
				}
			}, it.label)
		]);
		tabEls.push({ key: it.key, el: li });
		return li;
	}));

	const panels = list.map(function(it) {
		const body = Array.isArray(it.content) ? it.content : (it.content ? [it.content] : []);
		const panel = E('div', {
			'class': 'cbi-tabcontainer mn-tab-panel',
			style: it.key === current ? '' : 'display:none;'
		}, body);
		panelEls.push({ key: it.key, el: panel });
		return panel;
	});

	return E('div', { 'class': 'cbi-section mn-tabs-section' }, [menu].concat(panels));
}

function daemonAlert(err) {
	const code = err && (err.code || (err.raw && err.raw.error) || err.error);
	const msg = err && err.message ? String(err.message) : '';
	const isTimeout = code === 'timeout' || /timed?\s*out/i.test(msg);
	const title = isTimeout
		? _('Request timed out: ')
		: code === 'daemon-unavailable' ? _('mynetd unavailable: ') : _('Request failed') + ' · ';
	return E('div', { 'class': 'alert-message warning' }, [
		E('strong', {}, title),
		E('span', {}, [formatError(err)])
	]);
}

function unifiedGateway(state) {
	const g = state && state.gateway;
	return !!g && g.unified === true && ['fresh', 'compatible'].includes(g.migration);
}

// Keep the dispatcher route and UCI preference intact for bookmarks and downgrades.
// LuCI themes build the menu asynchronously, sometimes after the view has loaded.
function hideProxyMenu(hidden) {
	if (typeof document === 'undefined' || !document.head) return;
	let style = document.getElementById('mynet-gateway-menu');
	if (hidden) {
		if (!style) {
			style = document.createElement('style');
			style.id = 'mynet-gateway-menu';
			document.head.appendChild(style);
		}
		const link = 'a[href$="/services/mynet/proxy-nav"]';
		style.textContent = link + ', li:has(> ' + link + ') { display:none !important }';
	} else if (style) style.remove();
}
let gatewayMenuPending = false;
function smartGatewayState() {
	return invoke(raw.smartGatewayState).then(state => {
		gatewayMenuPending = false;
		hideProxyMenu(unifiedGateway(state));
		return state;
	}, error => {
		// A failed refresh should preserve the last known menu state.
		if (gatewayMenuPending) {
			gatewayMenuPending = false;
			hideProxyMenu(false);
		}
		throw error;
	});
}
if (typeof window !== 'undefined' && window.location &&
	/\/services\/mynet(?:\/|$)/.test(window.location.pathname)) {
	gatewayMenuPending = true;
	hideProxyMenu(true);
	// These views request gateway state themselves during load().
	if (!/\/(smart-gateway|proxy|proxy-nav|plugins)\/?$/.test(window.location.pathname))
		smartGatewayState().catch(() => {});
}

return baseclass.extend({
	unifiedGateway: unifiedGateway,
	METHODS: METHODS,
	raw: raw,
	ensureStyles: ensureStyles,
	formatError: formatError,
	unwrap: unwrap,
	safe: safe,
	cachedSafe: cachedSafe,
	invalidateCache: invalidateCache,
	notify: notify,
	confirmAction: confirmAction,
	withBusy: withBusy,
	formatBytes: formatBytes,
	badge: badge,
	mono: mono,
	kvTable: kvTable,
	tableWrap: tableWrap,
	rowFilter: rowFilter,
	emptyRow: emptyRow,
	actionBar: actionBar,
	groupTitle: groupTitle,
	section: section,
	copyText: copyText,
	formatIp: formatIp,
	extractPeerNames: extractPeerNames,
	sessionExpired: sessionExpired,
	nodeDrivers: nodeDrivers,
	tunnelSnapshot: tunnelSnapshot,
	observedPeerIps: observedPeerIps,
	stateBadge: stateBadge,
	gatewayBadge: gatewayBadge,
	shortNodeId: shortNodeId,
	nodeOptionLabel: nodeOptionLabel,
	nodeDisplay: nodeDisplay,
	tabs: tabs,
	daemonAlert: daemonAlert,

	status:           () => invoke(raw.status),
	nodeStatus:       () => invoke(raw.nodeStatus),
	nodes:            () => invoke(raw.nodes),
	cloudNodes:       () => invoke(raw.cloudNodes),
	identity:         () => invoke(raw.identity),
	runtime:          () => invoke(raw.runtime),
	tenants:          () => invoke(raw.tenants),
	wizardState:      () => invoke(raw.wizardState),
	experienceState:  () => invoke(raw.experienceState),
	metrics:          () => invoke(raw.metrics),
	logs:             (lines) => invoke(raw.logs, String(lines || 100)),
	proxyStatus:      () => invoke(raw.proxyStatus),
	smartGatewayState: smartGatewayState,
	proxyGatewayDnsStatus: () => invoke(raw.proxyGatewayDnsStatus),
	remoteMonitor:    () => invoke(raw.remoteMonitor),
	peerNames:        () => invoke(raw.peerNames),
	utcStatus:        () => invoke(raw.utcStatus),
	utcPairs:         () => invoke(raw.utcPairs),
	utcRelayStatus:   () => invoke(raw.utcRelayStatus),
	kernelRoutes:     () => invoke(raw.kernelRoutes),
	upgradePlan:      (opts) => invoke(raw.upgradePlan, (opts && opts.channel) || '', (opts && opts.package) || ''),
	upgradeStatus:    () => invoke(raw.upgradeStatus),

	wizardLogin:      (email, password) => mutate(raw.wizardLogin, String(email || ''), String(password || '')),
	wizardLogout:     () => mutate(raw.wizardLogout),
	connect:          () => mutate(raw.connect),
	apply:            (start) => mutate(raw.apply, start ? 'true' : 'false'),
	keys:             (opts) => mutate(raw.keys,
		opts && opts.generate ? 'true' : 'false',
		(opts && opts.private_hex) || '',
		(opts && opts.public_hex) || '',
		(opts && opts.node_id) || '',
		(opts && opts.vpn_type) || ''
	),
	active:           (opts) => mutate(raw.active,
		(opts && opts.tenant) || '',
		(opts && opts.node) || '',
		opts && opts.setup_only ? 'true' : 'false',
		(opts && opts.vpn_type) || '',
		opts && opts.connect ? 'true' : 'false'
	),
	prepare:          () => mutate(raw.prepare),
	switchNode:       (nodeId) => mutate(raw.switchNode, String(nodeId || '')),
	proxySet:         (policyObj) => mutate(raw.proxySet, typeof policyObj === 'string' ? policyObj : JSON.stringify(policyObj || {})),
	smartGatewayPlan: (config) => mutate(raw.smartGatewayPlan, JSON.stringify(config || {})),
	smartGatewayTrial: (config) => mutate(raw.smartGatewayTrial, JSON.stringify(config || {})),
	smartGatewayConfirm: (config) => mutate(raw.smartGatewayConfirm, JSON.stringify(config || {})),
	smartGatewayRevert: (config) => mutate(raw.smartGatewayRevert, JSON.stringify(config || {})),
	smartGatewayExplain: (config) => mutate(raw.smartGatewayExplain, JSON.stringify(config || {})),
	smartGatewayDnsCheck: (config) => mutate(raw.smartGatewayDnsCheck, JSON.stringify(config || {})),
	proxyGatewayDnsSet: (cfgObj) => mutate(raw.proxyGatewayDnsSet, typeof cfgObj === 'string' ? cfgObj : JSON.stringify(cfgObj || {})),
	service:          (action, driver) => mutate(raw.service, String(action || ''), String(driver || '')),
	daemonService:    (action) => mutate(raw.daemonService, String(action || '')),
	routeApply:       () => mutate(raw.routeApply),
	remoteMonitorSet: (enabled) => mutate(raw.remoteMonitorSet, enabled ? 'true' : 'false'),
	routeManage:      (opts) => mutate(raw.routeManage,
		(opts && opts.action) || '',
		(opts && opts.dest) || '',
		(opts && opts.via) || '',
		(opts && opts.dev) || ''
	),
	utcAccelSet:      (enabled) => mutate(raw.utcAccelSet, enabled ? 'true' : 'false'),
	utcPairSet:       (peerId, intent) => mutate(raw.utcPairSet, String(peerId || ''), String(intent || '')),
	utcRelayToggle:   (enabled) => mutate(raw.utcRelayToggle, enabled ? 'true' : 'false'),
	utcRelayConfig:   (opts) => mutate(raw.utcRelayConfig,
		opts && opts.listen_port != null && opts.listen_port !== '' ? String(opts.listen_port) : '',
		opts && opts.bandwidth_mbps != null && opts.bandwidth_mbps !== '' ? String(opts.bandwidth_mbps) : '',
		opts && opts.max_pairs != null && opts.max_pairs !== '' ? String(opts.max_pairs) : '',
		opts && opts.ipv4_external_port != null && opts.ipv4_external_port !== '' ? String(opts.ipv4_external_port) : '',
		opts && opts.ipv4_host_override != null ? String(opts.ipv4_host_override) : ''
	),
	upgradeRun:       (opts) => mutate(raw.upgradeRun,
		(opts && opts.plan_id) || '',
		(opts && opts.generation) || '',
		(opts && opts.idempotency_key) || '',
		(opts && opts.channel) || '',
		(opts && opts.package) || '',
		opts && opts.confirmed ? 'true' : 'false'
	),
	upgradeRollback:  (opts) => mutate(raw.upgradeRollback,
		(opts && opts.generation) || '',
		(opts && opts.idempotency_key) || '',
		opts && opts.confirmed ? 'true' : 'false'
	),
	luciNativeUpgrade: (confirmed) => mutate(raw.luciNativeUpgrade, confirmed ? 'true' : 'false')
});
