'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

function resolveProxySplit(region, policy) {
	if (region === 'international') {
		return policy === 'blacklist'
			? { list_source: 'international', match_mode: 'inverted' }
			: { list_source: 'china', match_mode: 'normal' };
	}
	return policy === 'blacklist'
		? { list_source: 'china', match_mode: 'inverted' }
		: { list_source: 'international', match_mode: 'normal' };
}

function splitHintText(region, policy) {
	if (region === 'international') {
		return policy === 'blacklist'
			? _('International IPs direct, all other traffic via exit.')
			: _('Domestic IPs via exit (return acceleration), others direct.');
	}
	return policy === 'blacklist'
		? _('Domestic IPs direct, all other traffic via exit.')
		: _('Domestic IPs direct, international traffic via exit.');
}

function parseServerList(text, source) {
	return String(text || '')
		.split(/[\s,;]+/)
		.map(s => s.trim())
		.filter(Boolean)
		.map(addr => ({ source: source, addr: addr }));
}

function formatServerList(list) {
	if (!Array.isArray(list))
		return '';
	return list.map(s => (typeof s === 'string' ? s : (s && s.addr) || '')).filter(Boolean).join(', ');
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		return Promise.all([
			mynet.cachedSafe('proxy-status', mynet.raw.proxyStatus, 5000, opts),
			mynet.cachedSafe('utc-status', mynet.raw.utcStatus, 5000, opts),
			mynet.cachedSafe('utc-pairs', mynet.raw.utcPairs, 10000, opts),
			mynet.cachedSafe('remote-monitor', mynet.raw.remoteMonitor, 10000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts)
		]).then(function(r) {
			return {
				proxy: r[0],
				utc: r[1],
				utcPairs: r[2],
				remoteMonitor: r[3],
				peerNames: r[4],
				cloudNodes: r[5],
				identity: r[6]
			};
		});
	},

	load: function() {
		return this.fetchAll();
	},

	refresh: function(opts) {
		if (!this._container)
			return Promise.resolve();
		return this.fetchAll(opts).then(data => {
			dom.content(this._container, this.buildContent(data));
		});
	},

	buildProxyPanel: function(data, peerMap) {
		const proxyWrap = data.proxy.ok ? (data.proxy.data || {}) : {};
		const effective = (proxyWrap.effective && proxyWrap.effective.policy)
			|| (proxyWrap.local && proxyWrap.local.policy)
			|| proxyWrap.policy
			|| {};
		const wbStatus = proxyWrap.status || {};
		const pluginExits = Array.isArray(proxyWrap.plugin_exits) ? proxyWrap.plugin_exits : [];
		const activeExits = (Array.isArray(effective.exits) && effective.exits.length) ? effective.exits : pluginExits;

		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const selfNodeId = String(id.node_id || '');
		const cloudNodes = data.cloudNodes && data.cloudNodes.ok
			? (Array.isArray(data.cloudNodes.data) ? data.cloudNodes.data : (data.cloudNodes.data && data.cloudNodes.data.nodes) || [])
			: [];

		const proxyEnabled = !!effective.enabled;
		const curRole = String(effective.role || '');
		const allowExitInit = curRole === 'both' || curRole === 'server';
		const curRegion = effective.region === 'international' ? 'international' : 'domestic';
		const curPolicy = effective.policy === 'blacklist' ? 'blacklist' : 'whitelist';
		const curDns = effective.dns || {};
		const curDnsMode = ['off', 'peer', 'smart', 'peer_smart'].indexOf(curDns.mode) >= 0 ? curDns.mode : 'off';
		const curHijack = curDns.hijack === 'lan' ? 'lan' : 'off';
		const curDoh = ['allow', 'block', 'tunnel'].indexOf(effective.doh_mode) >= 0 ? effective.doh_mode : 'allow';

		// Build exit candidate map: cloud nodes (excluding self) + any existing configured exits
		const existingExitMap = {};
		activeExits.forEach(e => {
			if (e && e.node_id)
				existingExitMap[String(e.node_id)] = e;
		});

		const candidateList = [];
		const seenIds = {};
		cloudNodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			if (!nid || nid === selfNodeId || seenIds[nid])
				return;
			seenIds[nid] = true;
			const vip = String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '').split('/')[0];
			const name = String(n.node_name || n.name || n.hostname || peerMap[nid] || '').trim();
			candidateList.push({ node_id: nid, name: name, via: vip });
		});
		activeExits.forEach(e => {
			const nid = String((e && e.node_id) || '');
			if (!nid || nid === selfNodeId || seenIds[nid])
				return;
			seenIds[nid] = true;
			candidateList.push({ node_id: nid, name: String(peerMap[nid] || '').trim(), via: String(e.via || '').split('/')[0] });
		});

		// Summary status rows
		const enabledExitCount = activeExits.filter(e => e && e.enabled !== false && e.node_id).length;
		const syncBadge = wbStatus.dirty
			? mynet.badge(_('Pending Cloud Sync'), 'warn')
			: mynet.badge(_('Synced'), 'ok');
		const summaryRows = [
			[_('Status'), mynet.badge(proxyEnabled ? _('Enabled') : _('Disabled'), proxyEnabled ? 'ok' : 'info')],
			[_('Active Exits'), enabledExitCount > 0 ? String(enabledExitCount) : _('None selected')],
			[_('Cloud Sync'), E('span', {}, [
				syncBadge,
				wbStatus.last_error ? E('span', { style: 'margin-left:8px;color:#c5221f;' }, String(wbStatus.last_error)) : ''
			])]
		];
		if (proxyWrap.describe)
			summaryRows.push([_('Summary'), String(proxyWrap.describe)]);

		// 1. Switches
		const enabledChk = E('input', { type: 'checkbox', checked: proxyEnabled });
		const allowExitChk = E('input', { type: 'checkbox', checked: allowExitInit });
		const fullTunnelChk = E('input', { type: 'checkbox', checked: !!effective.full_tunnel });
		const localOnlyChk = E('input', { type: 'checkbox', checked: !!effective.local_only });

		// 2. Region x Policy
		const regionSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'domestic', selected: curRegion === 'domestic' }, _('Domestic (China)')),
			E('option', { value: 'international', selected: curRegion === 'international' }, _('International'))
		]);
		const policySel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'whitelist', selected: curPolicy === 'whitelist' }, _('Whitelist')),
			E('option', { value: 'blacklist', selected: curPolicy === 'blacklist' }, _('Blacklist'))
		]);
		const hintEl = E('div', { 'class': 'cbi-value-description', style: 'margin-top:4px;color:#555;' },
			splitHintText(curRegion, curPolicy));
		const updateHint = () => { hintEl.textContent = splitHintText(regionSel.value, policySel.value); };
		regionSel.addEventListener('change', updateHint);
		policySel.addEventListener('change', updateHint);

		// 3. Exit Nodes selection table
		const exitControls = [];
		const exitRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th', style: 'width:56px;' }, _('Select')),
				E('div', { 'class': 'th' }, _('Node')),
				E('div', { 'class': 'th', style: 'width:90px;' }, _('Order')),
				E('div', { 'class': 'th', style: 'width:90px;' }, _('Weight'))
			])
		];
		if (!candidateList.length) {
			exitRows.push(E('div', { 'class': 'tr' }, [
				E('div', { 'class': 'td', style: 'padding:10px;' }, _('No remote exit nodes available.'))
			]));
		} else {
			candidateList.forEach((cand, idx) => {
				const prev = existingExitMap[cand.node_id];
				const isChecked = !!(prev && prev.enabled !== false);
				const exitIp = cand.via || (prev && prev.via) || '';
				const chk = E('input', { type: 'checkbox', checked: isChecked });
				const orderInput = E('input', {
					type: 'number',
					min: '0',
					max: '99',
					'class': 'cbi-input-text',
					style: 'width:70px;',
					value: String(prev && prev.order != null ? prev.order : (idx + 1))
				});
				const weightInput = E('input', {
					type: 'number',
					min: '1',
					max: '100',
					'class': 'cbi-input-text',
					style: 'width:70px;',
					value: String(prev && prev.weight > 0 ? prev.weight : 10)
				});
				exitControls.push({
					node_id: cand.node_id,
					via: exitIp,
					chk: chk,
					orderInput: orderInput,
					weightInput: weightInput
				});
				exitRows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td' }, [chk]),
					E('div', { 'class': 'td' }, mynet.nodeDisplay(cand.name, cand.node_id, exitIp)),
					E('div', { 'class': 'td' }, [orderInput]),
					E('div', { 'class': 'td' }, [weightInput])
				]));
			});
		}

		// 4. Gateway DNS & DoH
		const dnsModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'off', selected: curDnsMode === 'off' }, _('Off (Do Not Manage)')),
			E('option', { value: 'peer', selected: curDnsMode === 'peer' }, _('Peer Tunnel DNS')),
			E('option', { value: 'smart', selected: curDnsMode === 'smart' }, _('Smart DNS')),
			E('option', { value: 'peer_smart', selected: curDnsMode === 'peer_smart' }, _('Peer Primary + Smart Fallback'))
		]);
		const peerDnsInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '10.182.236.180',
			value: formatServerList(curDns.peer_servers)
		});
		const smartDnsInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '223.5.5.5, 119.29.29.29',
			value: formatServerList(curDns.smart_servers)
		});
		const hijackSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'off', selected: curHijack === 'off' }, _('Off')),
			E('option', { value: 'lan', selected: curHijack === 'lan' }, _('Hijack LAN Port 53'))
		]);
		const dohSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'allow', selected: curDoh === 'allow' }, _('Allow')),
			E('option', { value: 'block', selected: curDoh === 'block' }, _('Block (Force Port 53)')),
			E('option', { value: 'tunnel', selected: curDoh === 'tunnel' }, _('Route via Tunnel'))
		]);

		const peerDnsRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Peer DNS Servers')),
			E('div', { 'class': 'cbi-value-field' }, [peerDnsInput])
		]);
		const smartDnsRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Smart DNS Servers')),
			E('div', { 'class': 'cbi-value-field' }, [smartDnsInput])
		]);
		const updateDnsRows = () => {
			const m = dnsModeSel.value;
			peerDnsRow.style.display = (m === 'peer' || m === 'peer_smart') ? '' : 'none';
			smartDnsRow.style.display = (m === 'smart' || m === 'peer_smart') ? '' : 'none';
		};
		dnsModeSel.addEventListener('change', updateDnsRows);
		updateDnsRows();

		// Build & save structured policy
		const saveFormBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const enabled = !!enabledChk.checked;
				const allowExit = !!allowExitChk.checked;
				const region = regionSel.value;
				const policy = policySel.value;
				const splitResolved = resolveProxySplit(region, policy);

				const exits = [];
				exitControls.forEach(item => {
					if (!item.chk.checked)
						return;
					const w = Math.max(1, Math.min(100, parseInt(item.weightInput.value, 10) || 10));
					const o = Math.max(0, Math.min(99, parseInt(item.orderInput.value, 10) || 0));
					const entry = { node_id: item.node_id, weight: w, order: o, enabled: true };
					if (item.via)
						entry.via = item.via;
					exits.push(entry);
				});

				const dnsObj = { mode: dnsModeSel.value, hijack: hijackSel.value };
				const peerServers = parseServerList(peerDnsInput.value, 'self');
				const smartServers = parseServerList(smartDnsInput.value, 'self');
				if (peerServers.length)
					dnsObj.peer_servers = peerServers;
				if (smartServers.length)
					dnsObj.smart_servers = smartServers;

				const nextPolicy = Object.assign({}, effective, {
					enabled: enabled,
					role: allowExit ? 'both' : 'client',
					region: region,
					policy: policy,
					split: Object.assign(
						(effective.split && effective.split.list_source === splitResolved.list_source && effective.split.ip_list)
							? { ip_list: effective.split.ip_list }
							: {},
						splitResolved
					),
					exits: exits,
					dns: dnsObj,
					doh_mode: dohSel.value,
					full_tunnel: !!fullTunnelChk.checked,
					local_only: !!localOnlyChk.checked
				});

				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.proxySet(nextPolicy).then(() => {
					mynet.notify(_('Proxy policy applied.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Save & Apply Proxy Policy'));

		// Advanced collapsible raw JSON editor
		const proxyArea = E('textarea', {
			rows: 8,
			style: 'width:100%;font-family:monospace;font-size:12px;'
		}, JSON.stringify(effective, null, 2));
		const saveJsonBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			style: 'margin-top:8px;',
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

		return [
			mynet.kvTable(summaryRows),
			E('h4', { style: 'margin-top:16px;' }, _('1. Basic Settings')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Enable Proxy Split-Routing')),
				E('div', { 'class': 'cbi-value-field' }, [enabledChk])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Allow as Exit Node')),
				E('div', { 'class': 'cbi-value-field' }, [
					E('label', { style: 'display:inline-flex;align-items:center;gap:6px;font-weight:normal;' }, [
						allowExitChk,
						E('span', {}, _('Also forward proxy traffic for other peers (role: both)'))
					])
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Node Region')),
				E('div', { 'class': 'cbi-value-field' }, [regionSel])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Split Policy')),
				E('div', { 'class': 'cbi-value-field' }, [policySel, hintEl])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Full Tunnel')),
				E('div', { 'class': 'cbi-value-field' }, [fullTunnelChk])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Local Only')),
				E('div', { 'class': 'cbi-value-field' }, [
					E('label', { style: 'display:inline-flex;align-items:center;gap:6px;font-weight:normal;' }, [
						localOnlyChk,
						E('span', {}, _('Apply locally without writing back to cloud'))
					])
				])
			]),
			E('h4', { style: 'margin-top:16px;' }, _('2. Exit Nodes')),
			E('div', { 'class': 'table' }, exitRows),
			E('h4', { style: 'margin-top:16px;' }, _('3. Gateway DNS & Bypass')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('DNS Mode')),
				E('div', { 'class': 'cbi-value-field' }, [dnsModeSel])
			]),
			peerDnsRow,
			smartDnsRow,
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('LAN DNS Hijack')),
				E('div', { 'class': 'cbi-value-field' }, [hijackSel])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('DoH / DoT Handling')),
				E('div', { 'class': 'cbi-value-field' }, [dohSel])
			]),
			E('div', { style: 'margin-top:14px;' }, [saveFormBtn]),
			E('details', { style: 'margin-top:18px;' }, [
				E('summary', { style: 'cursor:pointer;font-weight:600;' }, _('Advanced: Raw Policy JSON')),
				E('div', { style: 'margin-top:8px;' }, [proxyArea, E('div', {}, [saveJsonBtn])])
			])
		];
	},

	buildContent: function(data) {
		if (!data.proxy.ok && !data.utc.ok && !data.remoteMonitor.ok)
			return mynet.daemonAlert(data.proxy.error || data.utc.error || data.remoteMonitor.error);

		const peerMap = data.peerNames.ok ? (data.peerNames.data || {}) : {};
		const cloudList = data.cloudNodes && data.cloudNodes.ok
			? (Array.isArray(data.cloudNodes.data) ? data.cloudNodes.data : (data.cloudNodes.data && data.cloudNodes.data.nodes) || [])
			: [];
		const nodeIpById = {};
		cloudList.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nip = String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '').split('/')[0].trim();
			if (nid && nip)
				nodeIpById[nid] = nip;
		});
		const proxyPanel = this.buildProxyPanel(data, peerMap);

		// Tab 2: UTC Acceleration
		const utc = data.utc.ok ? (data.utc.data || {}) : {};
		const utcEnabled = !!utc.enabled;
		const pairs = data.utcPairs.ok ? (Array.isArray(data.utcPairs.data) ? data.utcPairs.data : (data.utcPairs.data && data.utcPairs.data.pairs) || []) : [];

		const utcToggleBtn = E('button', {
			'class': utcEnabled ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.utcAccelSet(!utcEnabled).then(() => {
					mynet.notify(_('UTC acceleration updated.'), 'info');
					return this.refresh({ force: true });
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
				const peerIp = String(nodeIpById[pid] || p.overlay_ip || p.virtual_ip || p.vip || '').split('/')[0].trim();
				const isOn = String(p.intent || '').toLowerCase() === 'on';
				const nextIntent = isOn ? 'off' : 'on';
				const pairBtn = E('button', {
					'class': isOn ? 'btn cbi-button cbi-button-reset' : 'btn cbi-button cbi-button-action',
					click: ui.createHandlerFn(this, function(ev) {
						const btn = ev.currentTarget;
						btn.disabled = true;
						return mynet.utcPairSet(pid, nextIntent).then(() => {
							mynet.notify(_('Updated UTC peer ') + (pname || pid) + ' -> ' + nextIntent, 'info');
							return this.refresh({ force: true });
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}).finally(() => { btn.disabled = false; });
					})
				}, isOn ? _('Turn Off') : _('Turn On'));

				pairRows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td' }, mynet.nodeDisplay(pname, pid, peerIp)),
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
