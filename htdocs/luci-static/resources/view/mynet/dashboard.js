'use strict';
'require view';
'require dom';
'require poll';
'require ui';
'require mynet.rpc as mynet';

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
	const status = res.status.ok ? (res.status.data || {}) : {};
	const id = res.identity.ok ? (res.identity.data || {}) : {};
	const metrics = res.metrics.ok ? (res.metrics.data || {}) : {};
	const snapshot = mynet.tunnelSnapshot(id, exp, metrics);
	const nodeSt = snapshot.node;
	const vpn0 = snapshot.metric;
	const peerMap = mynet.extractPeerNames(res.peerNames);
	const vpnAddr = Array.isArray(vpn0.addrs) && vpn0.addrs.length ? mynet.formatIp(vpn0.addrs[0]) : '';

	const gw = status.gateway || {};
	const vpnState = snapshot.state;
	const overallState = snapshot.mismatch ? 'DEGRADED'
		: exp.node && exp.node.driver && exp.node.driver !== snapshot.driver ? vpnState : exp.state || vpnState;
	const activeNodeId = snapshot.active;
	const activeNodeName = id.node_name || wizard.node_name || (activeNodeId && peerMap[activeNodeId]) || '';
	const virtualIp = mynet.formatIp(nodeSt.overlay_ip || vpnAddr || '');
	const activeNodeDisplay = mynet.nodeDisplay(activeNodeName, activeNodeId, '');
	const ifaceName = nodeSt.tun_iface || vpn0.interface || '';
	const ifaceDriver = [ifaceName, snapshot.driver].filter(Boolean).join(' / ') || '—';

	let peersText = '—';
	if (nodeSt.peers_total != null || nodeSt.peers_routed != null) {
		peersText = String(nodeSt.peers_routed || 0) + ' / ' + String(nodeSt.peers_total || 0);
	}

	const hasNodeTraffic = nodeSt.tun_up || (nodeSt.rx_bytes != null && nodeSt.rx_bytes > 0) || (nodeSt.tx_bytes != null && nodeSt.tx_bytes > 0);
	const rxBytes = hasNodeTraffic ? (nodeSt.rx_bytes || 0) : (vpn0.rx_bytes != null ? vpn0.rx_bytes : null);
	const txBytes = hasNodeTraffic ? (nodeSt.tx_bytes || 0) : (vpn0.tx_bytes != null ? vpn0.tx_bytes : null);
	const trafficText = (rxBytes != null || txBytes != null)
		? (mynet.formatBytes(rxBytes || 0) + ' / ' + mynet.formatBytes(txBytes || 0))
		: '—';

	const children = [];

	if (!res.exp.ok || !res.status.ok)
		children.push(mynet.daemonAlert(!res.exp.ok ? res.exp.error : res.status.error));
	if (snapshot.mismatch)
		children.push(E('div', { 'class': 'alert-message warning' }, _('The running node differs from the active profile. Refresh before making changes.')));
	const expired = wizard.logged_in && mynet.sessionExpired(wizard);
	if (expired || wizard.logged_in === false || (wizard.logged_in === true && wizard.node_configured === false &&
		!['RUNNING', 'DEGRADED', 'STOPPED', 'CONFIGURED'].includes(vpnState))) {
		const wizardUrl = L.url('admin', 'services', 'mynet', 'wizard');
		children.push(E('div', { 'class': 'alert-message warning mn-inline' }, [
			E('strong', {}, expired ? _('Session expired') : !wizard.logged_in ? _('Not signed in: ') : _('Node not configured: ')),
			E('span', {}, expired ? _('Sign in again to load cloud devices. Local tunnel status is shown below.') : !wizard.logged_in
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
			mynet.stateBadge(vpnState),
			mynet.mono(ifaceDriver)
		),
		kpiCard(
			_('Gateway'),
			mynet.gatewayBadge(gw),
			gw.gateway ? mynet.mono(gw.gateway) : '—'
		),
		kpiCard(
			_('Peer Routes & Traffic'),
			E('span', { 'class': 'mn-mono' }, peersText),
			mynet.mono(trafficText)
		)
	]));

	children.push(mynet.section(_('Overview'), mynet.kvTable([
		[_('Overall State'), mynet.stateBadge(overallState)],
		[_('Running mynetd version'), mynet.mono(status.version && /^[a-f0-9]{8}$/.test(status.release_build) ? status.version + ' · ' + status.release_build : status.version)],
		[_('Account'), expired ? mynet.badge(_('Session expired'), 'warn') : wizard.logged_in === false ? _('Not signed in') : wizard.user_email || id.user_email || '—'],
		[_('Tenant / Zone'), id.tenant_name || wizard.tenant_name || id.tenant_id || '—'],
		[_('Active Node'), activeNodeDisplay],
		[_('Virtual IP'), mynet.mono(virtualIp)],
		[_('Interface / Driver'), mynet.mono(ifaceDriver)],
		[_('Peer Routes Ready'), mynet.mono(peersText)],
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
			mynet.cachedSafe('metrics', mynet.raw.metrics, 5000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
		]).then(function(r) {
			return { exp: r[0], status: r[1], identity: r[2], metrics: r[3], peerNames: r[4] };
		});
	},

	load: function() {
		return this.fetchAll();
	},

	refresh: function(opts) {
		if (!this._body)
			return Promise.resolve();
		const request = this._refreshRequest = this.fetchAll(opts);
		return request.then(data => {
			if (request !== this._refreshRequest)
				return;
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

		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Dashboard')),
			E('div', { 'class': 'cbi-map-descr' }, _('Live overview of mynetd daemon, VPN tunnel state, active node identity, and traffic.')),
			E('div', { 'class': 'mn-page-toolbar' }, [refreshBtn, opsLink]),
			this._body
		]);
	}
});
