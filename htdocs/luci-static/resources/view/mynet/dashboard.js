'use strict';
'require view';
'require dom';
'require poll';
'require ui';
'require mynet.rpc as mynet';

function stateTone(state) {
	const s = String(state || '').toUpperCase();
	if (s === 'RUNNING' || s === 'READY' || s === 'CONNECTED' || s === 'ONLINE')
		return 'ok';
	if (s === 'DEGRADED' || s === 'NEEDS_CONFIGURATION' || s === 'NEEDS_LOGIN' || s === 'INITIALIZING')
		return 'warn';
	if (s === 'STOPPED' || s === 'OFFLINE' || s === 'UNAVAILABLE' || s === 'ERROR')
		return 'err';
	return 'info';
}

function renderStatusContent(res) {
	if (!res.exp.ok && !res.status.ok)
		return mynet.daemonAlert(res.exp.error || res.status.error);

	const exp = res.exp.ok ? (res.exp.data || {}) : {};
	const wizard = exp.wizard || {};
	const nodeSt = exp.node || {};
	const status = res.status.ok ? (res.status.data || {}) : {};
	const id = res.identity.ok ? (res.identity.data || {}) : {};
	const rt = res.runtime.ok ? (res.runtime.data || {}) : {};
	const metrics = res.metrics.ok ? (res.metrics.data || {}) : {};

	const gw = status.gateway || {};
	const vpnState = String(nodeSt.state || '').toUpperCase();
	const vpnRunning = vpnState === 'RUNNING';
	const overallState = exp.state || nodeSt.state || (gw.connected ? 'ONLINE' : 'STOPPED');
	const children = [];

	if (!wizard.logged_in || !wizard.node_configured) {
		const wizardUrl = L.url('admin', 'services', 'mynet', 'wizard');
		children.push(E('div', { 'class': 'alert-message warning' }, [
			E('strong', {}, !wizard.logged_in ? _('Not signed in: ') : _('Node not configured: ')),
			E('span', {}, !wizard.logged_in
				? _('Sign in with your MyNet account to bind this router. ')
				: _('Select a tenant and node to complete initial setup. ')),
			E('a', { 'class': 'btn cbi-button cbi-button-action', href: wizardUrl, style: 'margin-left:8px;' }, _('Open Setup Wizard'))
		]));
	}

	children.push(mynet.section(_('Overview'), mynet.kvTable([
		[_('Overall State'), mynet.badge(overallState, stateTone(overallState))],
		[_('VPN Service'), mynet.badge(vpnRunning ? _('Running') : (vpnState || _('Stopped')), stateTone(vpnState || 'STOPPED'))],
		[_('Gateway'), E('span', {}, [
			mynet.badge(gw.connected ? _('Connected') : _('Disconnected'), gw.connected ? 'ok' : 'warn'),
			gw.gateway ? E('span', { style: 'margin-left:8px;color:#666;' }, String(gw.gateway)) : ''
		])],
		[_('Account'), wizard.user_email || id.user_email || _('Not signed in')],
		[_('Tenant / Zone'), id.tenant_name || wizard.tenant_name || id.tenant_id || '—'],
		[_('Active Node'), id.node_id || wizard.node_id || '—'],
		[_('Virtual IP'), rt.virtual_ip || nodeSt.virtual_ip || '—'],
		[_('Interface / Driver'), [rt.interface, rt.vpn_type || id.vpn_type].filter(Boolean).join(' / ') || '—'],
		[_('Peers Online'), metrics.online_peers != null
			? (String(metrics.online_peers) + (metrics.total_peers != null ? (' / ' + metrics.total_peers) : ''))
			: '—'],
		[_('Traffic (RX / TX)'), (metrics.rx_bytes != null || metrics.tx_bytes != null)
			? (mynet.formatBytes(metrics.rx_bytes) + ' / ' + mynet.formatBytes(metrics.tx_bytes))
			: '—']
	])));

	return E('div', {}, children);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function() {
		return Promise.all([
			mynet.safe(mynet.raw.experienceState),
			mynet.safe(mynet.raw.status),
			mynet.safe(mynet.raw.identity),
			mynet.safe(mynet.raw.runtime),
			mynet.safe(mynet.raw.metrics)
		]).then(function(r) {
			return { exp: r[0], status: r[1], identity: r[2], runtime: r[3], metrics: r[4] };
		});
	},

	load: function() {
		return this.fetchAll();
	},

	runAction: function(btn, label, fn) {
		btn.disabled = true;
		return Promise.resolve().then(fn).then(() => {
			mynet.notify(label + ': ' + _('succeeded'), 'info');
			return this.refresh();
		}).catch(err => {
			mynet.notify(label + ': ' + mynet.formatError(err), 'error');
		}).finally(() => {
			btn.disabled = false;
		});
	},

	refresh: function() {
		if (!this._body)
			return Promise.resolve();
		return this.fetchAll().then(data => {
			dom.content(this._body, renderStatusContent(data));
		});
	},

	render: function(data) {
		this._body = E('div', {}, renderStatusContent(data));

		const startBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				return this.runAction(ev.currentTarget, _('Start VPN'), () => mynet.service('start'));
			})
		}, _('Start VPN'));

		const stopBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			click: ui.createHandlerFn(this, function(ev) {
				return this.runAction(ev.currentTarget, _('Stop VPN'), () => mynet.service('stop'));
			})
		}, _('Stop VPN'));

		const restartBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				return this.runAction(ev.currentTarget, _('Restart VPN'), () => mynet.service('restart'));
			})
		}, _('Restart VPN'));

		const routeBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				return this.runAction(ev.currentTarget, _('Apply Routes'), () => mynet.routeApply());
			})
		}, _('Apply Routes'));

		const refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function() {
				return this.refresh();
			})
		}, _('Refresh'));

		poll.add(L.bind(this.refresh, this), 15);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Dashboard')),
			E('div', { 'class': 'cbi-map-descr' }, _('VPN status, active node identity, and quick service controls via mynetd local API.')),
			E('div', { 'class': 'cbi-section', style: 'display:flex;flex-wrap:wrap;gap:8px;' }, [
				startBtn, stopBtn, restartBtn, routeBtn, refreshBtn
			]),
			this._body
		]);
	}
});
