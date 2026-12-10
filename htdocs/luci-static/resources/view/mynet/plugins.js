'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function() {
		return Promise.all([
			mynet.safe(mynet.raw.proxyStatus),
			mynet.safe(mynet.raw.utcStatus),
			mynet.safe(mynet.raw.utcPairs),
			mynet.safe(mynet.raw.remoteMonitor),
			mynet.safe(mynet.raw.peerNames)
		]).then(function(r) {
			return { proxy: r[0], utc: r[1], utcPairs: r[2], remoteMonitor: r[3], peerNames: r[4] };
		});
	},

	load: function() {
		return this.fetchAll();
	},

	refresh: function() {
		if (!this._container)
			return Promise.resolve();
		return this.fetchAll().then(data => {
			dom.content(this._container, this.buildContent(data));
		});
	},

	buildContent: function(data) {
		if (!data.proxy.ok && !data.utc.ok && !data.remoteMonitor.ok)
			return mynet.daemonAlert(data.proxy.error || data.utc.error || data.remoteMonitor.error);

		// Tab 1: Proxy Split-Routing Policy
		const proxy = data.proxy.ok ? (data.proxy.data || {}) : {};
		const proxyPolicy = proxy.policy || proxy;
		const proxyEnabled = !!proxyPolicy.enabled;
		const proxyArea = E('textarea', {
			rows: 6,
			style: 'width:100%;font-family:monospace;font-size:12px;'
		}, JSON.stringify(proxyPolicy, null, 2));

		const toggleProxyBtn = E('button', {
			'class': proxyEnabled ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				const next = Object.assign({}, proxyPolicy, { enabled: !proxyEnabled });
				return mynet.proxySet(next).then(() => {
					mynet.notify(_('Proxy policy updated.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, proxyEnabled ? _('Disable Proxy') : _('Enable Proxy'));

		const saveProxyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			style: 'margin-left:8px;',
			click: ui.createHandlerFn(this, function(ev) {
				let parsed;
				try {
					parsed = JSON.parse(proxyArea.value);
				} catch (e) {
					mynet.notify(_('Invalid JSON in proxy policy: ') + e.message, 'error');
					return;
				}
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.proxySet(parsed).then(() => {
					mynet.notify(_('Proxy policy saved.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Save Policy JSON'));

		const proxyPanel = [
			mynet.kvTable([
				[_('Status'), mynet.badge(proxyEnabled ? _('Enabled') : _('Disabled'), proxyEnabled ? 'ok' : 'info')]
			]),
			E('div', { style: 'margin:10px 0;' }, [proxyArea]),
			E('div', {}, [toggleProxyBtn, saveProxyBtn])
		];

		// Tab 2: UTC Acceleration
		const utc = data.utc.ok ? (data.utc.data || {}) : {};
		const utcEnabled = !!utc.enabled;
		const pairs = data.utcPairs.ok ? (Array.isArray(data.utcPairs.data) ? data.utcPairs.data : (data.utcPairs.data && data.utcPairs.data.pairs) || []) : [];
		const peerMap = data.peerNames.ok ? (data.peerNames.data || {}) : {};

		const utcToggleBtn = E('button', {
			'class': utcEnabled ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.utcAccelSet(!utcEnabled).then(() => {
					mynet.notify(_('UTC acceleration updated.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, utcEnabled ? _('Disable UTC Acceleration') : _('Enable UTC Acceleration'));

		const pairRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th' }, _('Peer')),
				E('div', { 'class': 'th' }, _('Intent')),
				E('div', { 'class': 'th' }, _('Action'))
			])
		];
		if (!pairs.length) {
			pairRows.push(E('div', { 'class': 'tr' }, [
				E('div', { 'class': 'td', style: 'padding:10px;' }, _('No UTC peers reported.'))
			]));
		} else {
			pairs.forEach(p => {
				const pid = String(p.peer_id || p.node_id || '');
				const pname = String(peerMap[pid] || p.name || p.node_name || '').trim();
				const isOn = String(p.intent || '').toLowerCase() === 'on';
				const nextIntent = isOn ? 'off' : 'on';
				const pairBtn = E('button', {
					'class': isOn ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-action',
					click: ui.createHandlerFn(this, function(ev) {
						const btn = ev.currentTarget;
						btn.disabled = true;
						return mynet.utcPairSet(pid, nextIntent).then(() => {
							mynet.notify(_('Updated UTC peer ') + (pname || pid) + ' -> ' + nextIntent, 'info');
							return this.refresh();
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}).finally(() => { btn.disabled = false; });
					})
				}, isOn ? _('Turn Off') : _('Turn On'));

				pairRows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td' }, mynet.nodeDisplay(pname, pid)),
					E('div', { 'class': 'td' }, mynet.badge(isOn ? 'on' : 'off', isOn ? 'ok' : 'info')),
					E('div', { 'class': 'td' }, [pairBtn])
				]));
			});
		}

		const utcPanel = [
			mynet.kvTable([
				[_('Global Acceleration'), mynet.badge(utcEnabled ? _('Enabled') : _('Disabled'), utcEnabled ? 'ok' : 'info')],
				[_('Daemon State'), utc.state || (utc.running ? _('Running') : '—')]
			]),
			E('div', { style: 'margin:10px 0;' }, [utcToggleBtn]),
			E('div', { 'class': 'table' }, pairRows)
		];

		// Tab 3: Remote Monitor Policy
		const rm = data.remoteMonitor.ok ? (data.remoteMonitor.data || {}) : {};
		const rmEnabled = !!rm.enabled;
		const rmBtn = E('button', {
			'class': rmEnabled ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.remoteMonitorSet(!rmEnabled).then(() => {
					mynet.notify(_('Remote monitor policy updated.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, rmEnabled ? _('Disable Remote Monitor') : _('Enable Remote Monitor'));

		const remotePanel = [
			mynet.kvTable([
				[_('Policy'), mynet.badge(rmEnabled ? _('Allowed') : _('Disabled'), rmEnabled ? 'ok' : 'warn')]
			]),
			E('div', { style: 'margin-top:10px;' }, [rmBtn])
		];

		return mynet.tabs([
			{ key: 'proxy', label: _('Proxy Split-Routing'), content: proxyPanel },
			{ key: 'utc', label: _('UTC Acceleration'), content: utcPanel },
			{ key: 'remote', label: _('Remote Monitor & Cloud Command Policy'), content: remotePanel }
		], this._activeTab || 'proxy', key => { this._activeTab = key; });
	},

	render: function(data) {
		this._activeTab = 'proxy';
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Plugins & Policies')),
			E('div', { 'class': 'cbi-map-descr' }, _('Configure split-routing proxy policy, UTC TCP acceleration, and remote monitoring policy.')),
			this._container
		]);
	}
});
