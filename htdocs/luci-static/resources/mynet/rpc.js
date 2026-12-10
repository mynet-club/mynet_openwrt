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
	'remote-monitor',
	'peer-names',
	'utc-status',
	'utc-pairs',
	'wizard-login',
	'wizard-logout',
	'connect',
	'apply',
	'keys',
	'active',
	'prepare',
	'switch-node',
	'proxy-set',
	'service',
	'route-apply',
	'remote-monitor-set',
	'route-manage',
	'utc-accel-set',
	'utc-pair-set'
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
	remoteMonitor:      declare('remote-monitor'),
	peerNames:          declare('peer-names'),
	utcStatus:          declare('utc-status'),
	utcPairs:           declare('utc-pairs'),
	wizardLogin:        declare('wizard-login', ['email', 'password']),
	wizardLogout:       declare('wizard-logout'),
	connect:            declare('connect'),
	apply:              declare('apply', ['start']),
	keys:               declare('keys', ['generate', 'private_hex', 'public_hex', 'node_id', 'vpn_type']),
	active:             declare('active', ['tenant', 'node', 'setup_only', 'vpn_type']),
	prepare:            declare('prepare'),
	switchNode:         declare('switch-node', ['node_id']),
	proxySet:           declare('proxy-set', ['policy']),
	service:            declare('service', ['action']),
	routeApply:         declare('route-apply'),
	remoteMonitorSet:   declare('remote-monitor-set', ['enabled']),
	routeManage:        declare('route-manage', ['action', 'dest', 'via', 'dev']),
	utcAccelSet:        declare('utc-accel-set', ['enabled']),
	utcPairSet:         declare('utc-pair-set', ['peer_id', 'intent'])
};

// ── L1 浏览器多级缓存（内存 + sessionStorage + 并发去重，写后自动失效）──
const CACHE_PREFIX = 'mynet_cache_v1:';
const memCache = {};
const inflight = {};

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
	return Promise.resolve().then(() => fn.apply(null, args)).then(unwrap);
}

function mutate(fn, ...args) {
	return invoke(fn, ...args).then(function(res) {
		invalidateCache();
		return res;
	});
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
	if (!force && ttl > 0) {
		const hit = cacheRead(key, ttl);
		if (hit !== undefined)
			return Promise.resolve({ ok: true, data: hit, error: null });
	}
	if (!force && inflight[key])
		return inflight[key];
	const p = safe(fn).then(function(res) {
		delete inflight[key];
		if (res.ok)
			cacheWrite(key, res.data);
		return res;
	});
	inflight[key] = p;
	return p;
}

function notify(msg, type) {
	ui.addNotification(null, E('p', String(msg)), type || 'info');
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
	const colors = {
		ok:   'background:#e6f4ea;color:#137333;border:1px solid #a8dab5;',
		warn: 'background:#fef7e0;color:#b06000;border:1px solid #fdd663;',
		err:  'background:#fce8e6;color:#c5221f;border:1px solid #f28b82;',
		info: 'background:#e8f0fe;color:#1967d2;border:1px solid #aecbfa;'
	};
	return E('span', {
		style: 'display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;' + (colors[tone] || colors.info)
	}, String(label));
}

function kvTable(rows) {
	return E('div', { 'class': 'table' }, rows.map(function(row) {
		return E('div', { 'class': 'tr' }, [
			E('div', { 'class': 'td left', style: 'width:32%;font-weight:600;' }, row[0]),
			E('div', { 'class': 'td left' }, (row[1] == null || row[1] === '') ? '—' : row[1])
		]);
	}));
}

function section(title, children) {
	const nodes = [E('h3', {}, title)];
	if (Array.isArray(children))
		nodes.push.apply(nodes, children);
	else if (children)
		nodes.push(children);
	return E('div', { 'class': 'cbi-section' }, nodes);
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

function shortNodeId(id) {
	const s = String(id || '').trim();
	if (!s)
		return '';
	return '#' + (s.length > 4 ? s.slice(-4) : s);
}

function nodeOptionLabel(name, id, ip) {
	const cleanName = String(name || '').trim() || _('Unnamed Node');
	const cleanIp = String(ip || '').split('/')[0].trim();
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
	const cleanIp = String(ip || '').split('/')[0].trim();
	if (!cleanName && !cleanId && !cleanIp)
		return '—';
	const label = cleanName || _('Unnamed Node');
	const children = [E('span', { style: 'font-weight:500;' }, label)];
	if (cleanIp) {
		children.push(E('span', {
			style: 'padding:1px 6px;border-radius:4px;background:#f1f3f4;color:#3c4043;font-family:monospace;font-size:12px;'
		}, cleanIp));
	}
	if (cleanId) {
		const shortId = shortNodeId(cleanId);
		children.push(E('span', {
			style: 'color:#80868b;font-family:monospace;font-size:12px;',
			title: cleanId
		}, shortId));
		const copyBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			style: 'padding:1px 7px;font-size:11px;line-height:1.4;',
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
	return E('span', { style: 'display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;' }, children);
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
			'class': 'cbi-tabcontainer',
			style: it.key === current ? '' : 'display:none;'
		}, body);
		panelEls.push({ key: it.key, el: panel });
		return panel;
	});

	return E('div', { 'class': 'cbi-section' }, [menu].concat(panels));
}

function daemonAlert(err) {
	return E('div', { 'class': 'alert-message warning' }, [
		E('strong', {}, _('mynetd unavailable: ')),
		E('span', {}, formatError(err))
	]);
}

return baseclass.extend({
	METHODS: METHODS,
	raw: raw,
	formatError: formatError,
	unwrap: unwrap,
	safe: safe,
	cachedSafe: cachedSafe,
	invalidateCache: invalidateCache,
	notify: notify,
	formatBytes: formatBytes,
	badge: badge,
	kvTable: kvTable,
	section: section,
	copyText: copyText,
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
	remoteMonitor:    () => invoke(raw.remoteMonitor),
	peerNames:        () => invoke(raw.peerNames),
	utcStatus:        () => invoke(raw.utcStatus),
	utcPairs:         () => invoke(raw.utcPairs),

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
		(opts && opts.vpn_type) || ''
	),
	prepare:          () => mutate(raw.prepare),
	switchNode:       (nodeId) => mutate(raw.switchNode, String(nodeId || '')),
	proxySet:         (policyObj) => mutate(raw.proxySet, typeof policyObj === 'string' ? policyObj : JSON.stringify(policyObj || {})),
	service:          (action) => mutate(raw.service, String(action || '')),
	routeApply:       () => mutate(raw.routeApply),
	remoteMonitorSet: (enabled) => mutate(raw.remoteMonitorSet, enabled ? 'true' : 'false'),
	routeManage:      (opts) => mutate(raw.routeManage,
		(opts && opts.action) || '',
		(opts && opts.dest) || '',
		(opts && opts.via) || '',
		(opts && opts.dev) || ''
	),
	utcAccelSet:      (enabled) => mutate(raw.utcAccelSet, enabled ? 'true' : 'false'),
	utcPairSet:       (peerId, intent) => mutate(raw.utcPairSet, String(peerId || ''), String(intent || ''))
});
