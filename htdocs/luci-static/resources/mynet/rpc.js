'use strict';
'require baseclass';
'require rpc';
'require ui';

// ── 暴露给 check_bridge_acl.sh 的方法清单（与 mynet.uc / acl.d 三方逐一对齐）──
const METHODS = Object.freeze([
	'status',
	'node-status',
	'nodes',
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

function safe(fn, ...args) {
	return invoke(fn, ...args).then(
		data => ({ ok: true, data: data, error: null }),
		err => ({ ok: false, data: null, error: err })
	);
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
	notify: notify,
	formatBytes: formatBytes,
	badge: badge,
	kvTable: kvTable,
	section: section,
	daemonAlert: daemonAlert,

	status:           () => invoke(raw.status),
	nodeStatus:       () => invoke(raw.nodeStatus),
	nodes:            () => invoke(raw.nodes),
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

	wizardLogin:      (email, password) => invoke(raw.wizardLogin, String(email || ''), String(password || '')),
	wizardLogout:     () => invoke(raw.wizardLogout),
	connect:          () => invoke(raw.connect),
	apply:            (start) => invoke(raw.apply, start ? 'true' : 'false'),
	keys:             (opts) => invoke(raw.keys,
		opts && opts.generate ? 'true' : 'false',
		(opts && opts.private_hex) || '',
		(opts && opts.public_hex) || '',
		(opts && opts.node_id) || '',
		(opts && opts.vpn_type) || ''
	),
	active:           (opts) => invoke(raw.active,
		(opts && opts.tenant) || '',
		(opts && opts.node) || '',
		opts && opts.setup_only ? 'true' : 'false',
		(opts && opts.vpn_type) || ''
	),
	prepare:          () => invoke(raw.prepare),
	switchNode:       (nodeId) => invoke(raw.switchNode, String(nodeId || '')),
	proxySet:         (policyObj) => invoke(raw.proxySet, typeof policyObj === 'string' ? policyObj : JSON.stringify(policyObj || {})),
	service:          (action) => invoke(raw.service, String(action || '')),
	routeApply:       () => invoke(raw.routeApply),
	remoteMonitorSet: (enabled) => invoke(raw.remoteMonitorSet, enabled ? 'true' : 'false'),
	routeManage:      (opts) => invoke(raw.routeManage,
		(opts && opts.action) || '',
		(opts && opts.dest) || '',
		(opts && opts.via) || '',
		(opts && opts.dev) || ''
	),
	utcAccelSet:      (enabled) => invoke(raw.utcAccelSet, enabled ? 'true' : 'false'),
	utcPairSet:       (peerId, intent) => invoke(raw.utcPairSet, String(peerId || ''), String(intent || ''))
});
