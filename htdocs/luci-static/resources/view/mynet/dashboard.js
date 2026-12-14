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
	if (s === 'ERROR' || s === 'FAILED' || s === 'UNAVAILABLE')
		return 'err';
	if (s === 'STOPPED' || s === 'OFFLINE' || s === 'UNINSTALLED')
		return 'muted';
	return 'info';
}

function stateLabel(state) {
	const s = String(state || '').toUpperCase();
	const map = {
		READY: _('Ready'),
		RUNNING: _('Running'),
		CONNECTED: _('Connected'),
		ONLINE: _('Online'),
		DEGRADED: _('Degraded'),
		NEEDS_CONFIGURATION: _('Needs Configuration'),
		NEEDS_LOGIN: _('Needs Sign In'),
		INITIALIZING: _('Initializing'),
		STOPPED: _('Stopped'),
		OFFLINE: _('Offline'),
		UNAVAILABLE: _('Unavailable'),
		ERROR: _('Error'),
		FAILED: _('Failed'),
		CONFIGURED: _('Configured'),
		INSTALLED: _('Installed'),
		UNINSTALLED: _('Uninstalled')
	};
	return map[s] || state || _('Unknown');
}

function kpiCard(label, valueNode, subNode) {
	return E('div', { 'class': 'mn-kpi-card' }, [
		E('div', { 'class': 'mn-kpi-label' }, label),
		E('div', { 'class': 'mn-kpi-value' }, Array.isArray(valueNode) ? valueNode : [valueNode]),
		E('div', { 'class': 'mn-kpi-sub' }, subNode || '—')
	]);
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
	const peerMap = mynet.extractPeerNames(res.peerNames);
	const vpnList = Array.isArray(metrics.vpn) ? metrics.vpn : [];
	const vpn0 = vpnList.find(v => v && v.up) || vpnList[0] || {};
	const vpnAddr = Array.isArray(vpn0.addrs) && vpn0.addrs.length ? mynet.formatIp(vpn0.addrs[0]) : '';

	const gw = status.gateway || {};
	const vpnState = String(nodeSt.state || (vpn0.up ? 'RUNNING' : '')).toUpperCase();
	const vpnRunning = vpnState === 'RUNNING';
	const overallState = exp.state || nodeSt.state || (gw.connected ? 'ONLINE' : 'STOPPED');
	const activeNodeId = id.node_id || wizard.node_id || nodeSt.node_id || '';
	const activeNodeName = id.node_name || wizard.node_name || (activeNodeId && peerMap[activeNodeId]) || '';
	const virtualIp = mynet.formatIp(nodeSt.overlay_ip || vpnAddr || rt.virtual_ip || '');
	const activeNodeDisplay = mynet.nodeDisplay(activeNodeName, activeNodeId, '');
	const ifaceName = nodeSt.tun_iface || vpn0.interface || rt.interface || '';
	const driverName = id.driver || vpn0.driver || id.vpn_type || rt.vpn_type || '';
	const ifaceDriver = [ifaceName, driverName].filter(Boolean).join(' / ') || '—';

	let peersText = '—';
	if (nodeSt.peers_total != null || nodeSt.peers_routed != null) {
		peersText = String(nodeSt.peers_routed || 0) + ' / ' + String(nodeSt.peers_total || 0);
	} else if (vpn0.peers_up != null || vpn0.peers != null) {
		peersText = String(vpn0.peers_up || 0) + (vpn0.peers != null ? (' / ' + vpn0.peers) : '');
	}

	const hasNodeTraffic = nodeSt.tun_up || (nodeSt.rx_bytes != null && nodeSt.rx_bytes > 0) || (nodeSt.tx_bytes != null && nodeSt.tx_bytes > 0);
	const rxBytes = hasNodeTraffic ? (nodeSt.rx_bytes || 0) : (vpn0.rx_bytes != null ? vpn0.rx_bytes : null);
	const txBytes = hasNodeTraffic ? (nodeSt.tx_bytes || 0) : (vpn0.tx_bytes != null ? vpn0.tx_bytes : null);
	const trafficText = (rxBytes != null || txBytes != null)
		? (mynet.formatBytes(rxBytes || 0) + ' / ' + mynet.formatBytes(txBytes || 0))
		: '—';

	const children = [];

	if (!wizard.logged_in || !wizard.node_configured) {
		const wizardUrl = L.url('admin', 'services', 'mynet', 'wizard');
		children.push(E('div', { 'class': 'alert-message warning mn-inline' }, [
			E('strong', {}, !wizard.logged_in ? _('Not signed in: ') : _('Node not configured: ')),
			E('span', {}, !wizard.logged_in
				? _('Sign in with your MyNet account to bind this router. ')
				: _('Select a tenant and node to complete initial setup. ')),
			E('a', { 'class': 'btn cbi-button cbi-button-action', href: wizardUrl }, _('Open Setup Wizard'))
		]));
	}

	const daemonListen = status.listen || '127.0.0.1:8096';
	children.push(E('div', { 'class': 'mn-kpi-grid' }, [
		kpiCard(
			_('mynetd Daemon'),
			mynet.badge(res.status.ok ? _('Running') : _('Unavailable'), res.status.ok ? 'ok' : 'err'),
			mynet.mono(daemonListen)
		),
		kpiCard(
			_('VPN Service'),
			mynet.badge(vpnRunning ? _('Running') : stateLabel(vpnState || 'STOPPED'), stateTone(vpnState || 'STOPPED')),
			mynet.mono(ifaceDriver)
		),
		kpiCard(
			_('Gateway'),
			mynet.badge(gw.connected ? _('Connected') : _('Disconnected'), gw.connected ? 'ok' : 'warn'),
			gw.gateway ? mynet.mono(gw.gateway) : '—'
		),
		kpiCard(
			_('Peers & Traffic'),
			E('span', { 'class': 'mn-mono' }, peersText),
			mynet.mono(trafficText)
		)
	]));

	children.push(mynet.section(_('Overview'), mynet.kvTable([
		[_('Overall State'), mynet.badge(stateLabel(overallState), stateTone(overallState))],
		[_('Account'), wizard.user_email || id.user_email || _('Not signed in')],
		[_('Tenant / Zone'), id.tenant_name || wizard.tenant_name || id.tenant_id || '—'],
		[_('Active Node'), activeNodeDisplay],
		[_('Virtual IP'), mynet.mono(virtualIp)],
		[_('Interface / Driver'), mynet.mono(ifaceDriver)],
		[_('Peers Online'), mynet.mono(peersText)],
		[_('Traffic (RX / TX)'), mynet.mono(trafficText)]
	])));

	return E('div', {}, children);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		return Promise.all([
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
			mynet.cachedSafe('status', mynet.raw.status, 5000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
			mynet.cachedSafe('runtime', mynet.raw.runtime, 15000, opts),
			mynet.cachedSafe('metrics', mynet.raw.metrics, 5000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
		]).then(function(r) {
			return { exp: r[0], status: r[1], identity: r[2], runtime: r[3], metrics: r[4], peerNames: r[5] };
		});
	},

	load: function() {
		return this.fetchAll();
	},

	refresh: function(opts) {
		if (!this._body)
			return Promise.resolve();
		return this.fetchAll(opts).then(data => {
			dom.content(this._body, renderStatusContent(data));
		});
	},

	render: function(data) {
		this._body = E('div', {}, renderStatusContent(data));

		const opsUrl = L.url('admin', 'services', 'mynet', 'operations');
		const opsLink = E('a', {
			'class': 'btn cbi-button cbi-button-action',
			href: opsUrl
		}, _('Open Operations'));

		const refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				return mynet.withBusy(ev.currentTarget, () => this.refresh({ force: true }));
			})
		}, _('Refresh'));

		poll.add(L.bind(this.refresh, this), 15);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Dashboard')),
			E('div', { 'class': 'cbi-map-descr' }, _('Live overview of mynetd daemon, VPN tunnel state, active node identity, and traffic.')),
			E('div', { 'class': 'mn-page-toolbar' }, [refreshBtn, opsLink]),
			this._body
		]);
	}
});
