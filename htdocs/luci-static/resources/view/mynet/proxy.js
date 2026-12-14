'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

// ── 统一分流模式（把本机区域 + 黑白名单 + 全局隧道收敛为 5 个互斥业务模式）──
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

function routingModeFromPolicy(eff) {
	if (eff && eff.full_tunnel)
		return 'full_tunnel';
	const region = eff && eff.region === 'international' ? 'international' : 'domestic';
	const policy = eff && eff.policy === 'blacklist' ? 'blacklist' : 'whitelist';
	return region + '_' + policy;
}

function routingModeToFields(mode) {
	switch (mode) {
	case 'full_tunnel':
		return { full_tunnel: true, region: 'domestic', policy: 'whitelist', split: resolveProxySplit('domestic', 'whitelist') };
	case 'domestic_blacklist':
		return { full_tunnel: false, region: 'domestic', policy: 'blacklist', split: resolveProxySplit('domestic', 'blacklist') };
	case 'international_whitelist':
		return { full_tunnel: false, region: 'international', policy: 'whitelist', split: resolveProxySplit('international', 'whitelist') };
	case 'international_blacklist':
		return { full_tunnel: false, region: 'international', policy: 'blacklist', split: resolveProxySplit('international', 'blacklist') };
	default:
		return { full_tunnel: false, region: 'domestic', policy: 'whitelist', split: resolveProxySplit('domestic', 'whitelist') };
	}
}

function routingModeLabel(mode) {
	const map = {
		domestic_whitelist: _('Smart Split: Domestic Direct, International via Exit (Recommended)'),
		domestic_blacklist: _('Domestic Direct, All Other Traffic via Exit'),
		international_whitelist: _('Return Acceleration: Overseas Direct, Domestic via Exit'),
		international_blacklist: _('Overseas Direct, All Other Traffic via Exit'),
		full_tunnel: _('Full Tunnel: All Traffic via Exit')
	};
	return map[mode] || map.domestic_whitelist;
}

function routingModeDesc(mode) {
	const map = {
		domestic_whitelist: _('This router is in mainland China: domestic IPs connect directly, international traffic routes through the selected exit.'),
		domestic_blacklist: _('This router is in mainland China: domestic IPs connect directly, all non-domestic traffic routes through the selected exit.'),
		international_whitelist: _('This router is overseas: overseas IPs connect directly, mainland China traffic routes through a domestic exit.'),
		international_blacklist: _('This router is overseas: overseas IPs connect directly, all other traffic routes through the selected exit.'),
		full_tunnel: _('Mutually exclusive with split lists: all outbound traffic routes through the selected exit node.')
	};
	return map[mode] || map.domestic_whitelist;
}

function roleLabel(role) {
	if (role === 'server')
		return _('Exit Node Only (Server)');
	if (role === 'both')
		return _('Gateway + Exit Node (Both)');
	return _('Transparent Gateway (Client)');
}

function hasProxyExitCapability(node) {
	if (!node || typeof node !== 'object')
		return false;
	if (node.can_proxy === true || node.proxy_enabled === true || node.is_exit === true)
		return true;
	const nt = Number(node.node_type || 0);
	// NODE_TYPE_GATEWAY (4) | legacy NODE_TYPE_PROXY (64)
	return (nt & (4 | 64)) !== 0;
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
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts)
		]).then(function(r) {
			return {
				proxy: r[0],
				peerNames: r[1],
				cloudNodes: r[2],
				identity: r[3]
			};
		});
	},

	load: function() {
		this._showAllExitCandidates = false;
		return this.fetchAll();
	},

	refresh: function(opts) {
		if (!this._container)
			return Promise.resolve();
		return this.fetchAll(opts).then(data => {
			dom.content(this._container, this.buildContent(data));
		});
	},

	buildContent: function(data) {
		if (!data.proxy.ok)
			return mynet.daemonAlert(data.proxy.error);

		const peerMap = mynet.extractPeerNames(data.peerNames);
		const cloudNodes = data.cloudNodes && data.cloudNodes.ok
			? (Array.isArray(data.cloudNodes.data) ? data.cloudNodes.data : (data.cloudNodes.data && data.cloudNodes.data.nodes) || [])
			: [];
		const nodeNameById = Object.assign({}, peerMap);
		const nodeIpById = {};
		cloudNodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nname = String(n.node_name || n.name || n.hostname || '').trim();
			const nip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
			if (nid && nname)
				nodeNameById[nid] = nname;
			if (nid && nip)
				nodeIpById[nid] = nip;
		});

		const proxyWrap = data.proxy.data || {};
		const effective = (proxyWrap.effective && proxyWrap.effective.policy)
			|| (proxyWrap.local && proxyWrap.local.policy)
			|| proxyWrap.policy
			|| {};
		const wbStatus = proxyWrap.status || {};
		const pluginExits = Array.isArray(proxyWrap.plugin_exits) ? proxyWrap.plugin_exits : [];
		const activeExits = (Array.isArray(effective.exits) && effective.exits.length) ? effective.exits : pluginExits;

		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const selfNodeId = String(id.node_id || '');

		const proxyEnabled = !!effective.enabled;
		const curRole = ['client', 'server', 'both'].indexOf(effective.role) >= 0 ? effective.role : 'client';
		const curRoutingMode = routingModeFromPolicy(effective);
		const curDns = effective.dns || {};
		const curDnsMode = ['off', 'peer', 'smart', 'peer_smart'].indexOf(curDns.mode) >= 0 ? curDns.mode : 'off';
		const curHijack = curDns.hijack === 'lan' ? 'lan' : 'off';
		const curDoh = ['allow', 'block', 'tunnel'].indexOf(effective.doh_mode) >= 0 ? effective.doh_mode : 'allow';

		const existingExitMap = {};
		activeExits.forEach(e => {
			if (e && e.node_id)
				existingExitMap[String(e.node_id)] = e;
		});

		const capableCandidates = [];
		const otherCandidates = [];
		const seenIds = {};
		cloudNodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			if (!nid || nid === selfNodeId || seenIds[nid])
				return;
			seenIds[nid] = true;
			const vip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
			const name = String(n.node_name || n.name || n.hostname || nodeNameById[nid] || '').trim();
			const capable = hasProxyExitCapability(n) || !!existingExitMap[nid];
			const entry = { node_id: nid, name: name, via: vip, capable: capable };
			if (capable)
				capableCandidates.push(entry);
			else
				otherCandidates.push(entry);
		});
		activeExits.forEach(e => {
			const nid = String((e && e.node_id) || '');
			if (!nid || nid === selfNodeId || seenIds[nid])
				return;
			seenIds[nid] = true;
			capableCandidates.push({
				node_id: nid,
				name: String(nodeNameById[nid] || '').trim(),
				via: mynet.formatIp(e.via || nodeIpById[nid] || ''),
				capable: true
			});
		});

		const allCandidates = capableCandidates.concat(otherCandidates);

		const enabledExits = activeExits
			.filter(e => e && e.enabled !== false && e.node_id)
			.slice()
			.sort((a, b) => (a.order || 999) - (b.order || 999));

		const activeExitsNode = enabledExits.length
			? E('div', { 'class': 'mn-stack' }, enabledExits.map(e => {
				const eid = String(e.node_id);
				const ename = nodeNameById[eid] || '';
				const eip = mynet.formatIp(e.via || nodeIpById[eid] || '');
				return mynet.nodeDisplay(ename, eid, eip);
			}))
			: E('span', { 'class': 'mn-muted' }, _('None selected'));

		const syncBadge = effective.local_only
			? mynet.badge(_('Local Config Only'), 'info')
			: (wbStatus.dirty ? mynet.badge(_('Pending Cloud Sync'), 'warn') : mynet.badge(_('Synced'), 'ok'));

		const summaryRows = [
			[_('Status'), E('span', { 'class': 'mn-inline' }, [
				mynet.badge(proxyEnabled ? _('Enabled') : _('Disabled'), proxyEnabled ? 'ok' : 'muted'),
				proxyEnabled ? mynet.badge(roleLabel(curRole), 'info') : ''
			])]
		];
		if (proxyEnabled && curRole !== 'server') {
			summaryRows.push([_('Traffic Routing Mode'), routingModeLabel(curRoutingMode)]);
			summaryRows.push([_('Active Exits'), activeExitsNode]);
		}
		const lastErrStr = wbStatus.last_error ? String(wbStatus.last_error) : '';
		summaryRows.push([_('Cloud Sync'), E('span', { 'class': 'mn-inline' }, [
			syncBadge,
			lastErrStr ? E('span', { 'class': 'mn-warn-text' }, lastErrStr) : ''
		])]);

		const roleSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'client', selected: curRole === 'client' ? 'selected' : null }, _('Transparent Gateway (Client)')),
			E('option', { value: 'server', selected: curRole === 'server' ? 'selected' : null }, _('Exit Node Only (Server)')),
			E('option', { value: 'both', selected: curRole === 'both' ? 'selected' : null }, _('Gateway + Exit Node (Both)'))
		]);
		const roleDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' });
		const updateRoleDesc = () => {
			const r = roleSel.value;
			if (r === 'server')
				roleDescEl.textContent = _('Accept and forward proxy traffic from other peers only; no split-routing is applied on this router.');
			else if (r === 'both')
				roleDescEl.textContent = _('Route LAN/router traffic via remote exits while also accepting proxy traffic from other peers.');
			else
				roleDescEl.textContent = _('Act as a LAN transparent gateway routing outbound traffic through selected remote exit nodes.');
		};
		updateRoleDesc();

		const routingModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'domestic_whitelist', selected: curRoutingMode === 'domestic_whitelist' ? 'selected' : null }, _('Smart Split: Domestic Direct, International via Exit (Recommended)')),
			E('option', { value: 'domestic_blacklist', selected: curRoutingMode === 'domestic_blacklist' ? 'selected' : null }, _('Domestic Direct, All Other Traffic via Exit')),
			E('option', { value: 'international_whitelist', selected: curRoutingMode === 'international_whitelist' ? 'selected' : null }, _('Return Acceleration: Overseas Direct, Domestic via Exit')),
			E('option', { value: 'international_blacklist', selected: curRoutingMode === 'international_blacklist' ? 'selected' : null }, _('Overseas Direct, All Other Traffic via Exit')),
			E('option', { value: 'full_tunnel', selected: curRoutingMode === 'full_tunnel' ? 'selected' : null }, _('Full Tunnel: All Traffic via Exit'))
		]);
		const routingDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' },
			routingModeDesc(curRoutingMode));
		routingModeSel.addEventListener('change', () => {
			routingDescEl.textContent = routingModeDesc(routingModeSel.value);
		});

		const localOnlyChk = E('input', { type: 'checkbox', checked: effective.local_only ? 'checked' : null });

		const exitControls = [];
		const otherRowEls = [];
		const emptyExitRow = mynet.emptyRow(5, _('No proxy-capable exit nodes found in cloud inventory.'));
		const exitRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left mn-col-xs' }, _('Select')),
				E('div', { 'class': 'th left' }, _('Node Name')),
				E('div', { 'class': 'th left mn-col-ip' }, _('Virtual IP')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Order')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Weight'))
			])
		];
		allCandidates.forEach((cand, idx) => {
			const prev = existingExitMap[cand.node_id];
			const isChecked = !!(prev && prev.enabled !== false);
			const exitIp = mynet.formatIp(cand.via || (prev && prev.via) || '');
			const chk = E('input', { type: 'checkbox', checked: isChecked ? 'checked' : null });
			const orderInput = E('input', {
				type: 'number',
				min: '0',
				max: '99',
				'class': 'cbi-input-text mn-num-input',
				value: String(prev && prev.order != null ? prev.order : (idx + 1))
			});
			const weightInput = E('input', {
				type: 'number',
				min: '1',
				max: '100',
				'class': 'cbi-input-text mn-num-input',
				value: String(prev && prev.weight > 0 ? prev.weight : 10)
			});
			exitControls.push({
				node_id: cand.node_id,
				via: exitIp,
				capable: cand.capable,
				chk: chk,
				orderInput: orderInput,
				weightInput: weightInput
			});
			const rowEl = E('div', {
				'class': isChecked ? 'tr mn-row-active' : 'tr',
				style: (!cand.capable && !this._showAllExitCandidates) ? 'display:none;' : ''
			}, [
				E('div', { 'class': 'td left' }, [chk]),
				E('div', { 'class': 'td left' }, mynet.nodeDisplay(cand.name, cand.node_id, '')),
				E('div', { 'class': 'td left' }, mynet.mono(exitIp)),
				E('div', { 'class': 'td left' }, [orderInput]),
				E('div', { 'class': 'td left' }, [weightInput])
			]);
			if (!cand.capable)
				otherRowEls.push(rowEl);
			exitRows.push(rowEl);
		});
		const syncEmptyExitRow = () => {
			const hasVisible = capableCandidates.length > 0 || (this._showAllExitCandidates && otherCandidates.length > 0);
			emptyExitRow.style.display = hasVisible ? 'none' : '';
		};
		syncEmptyExitRow();
		exitRows.push(emptyExitRow);

		const showAllChk = E('input', {
			type: 'checkbox',
			checked: this._showAllExitCandidates ? 'checked' : null,
			change: ev => {
				this._showAllExitCandidates = !!ev.currentTarget.checked;
				otherRowEls.forEach(r => { r.style.display = this._showAllExitCandidates ? '' : 'none'; });
				syncEmptyExitRow();
			}
		});

		const dnsModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'off', selected: curDnsMode === 'off' ? 'selected' : null }, _('Off (Do Not Manage)')),
			E('option', { value: 'peer', selected: curDnsMode === 'peer' ? 'selected' : null }, _('Peer Tunnel DNS')),
			E('option', { value: 'smart', selected: curDnsMode === 'smart' ? 'selected' : null }, _('Smart DNS')),
			E('option', { value: 'peer_smart', selected: curDnsMode === 'peer_smart' ? 'selected' : null }, _('Peer Primary + Smart Fallback'))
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
			E('option', { value: 'off', selected: curHijack === 'off' ? 'selected' : null }, _('Off')),
			E('option', { value: 'lan', selected: curHijack === 'lan' ? 'selected' : null }, _('Hijack LAN Port 53'))
		]);
		const dohSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'allow', selected: curDoh === 'allow' ? 'selected' : null }, _('Allow')),
			E('option', { value: 'block', selected: curDoh === 'block' ? 'selected' : null }, _('Block (Force Port 53)')),
			E('option', { value: 'tunnel', selected: curDoh === 'tunnel' ? 'selected' : null }, _('Route via Tunnel'))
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

		const clientConfigBlock = E('div', {}, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Traffic Routing Mode')),
				E('div', { 'class': 'cbi-value-field' }, [routingModeSel, routingDescEl])
			]),
			mynet.groupTitle(_('Exit Nodes')),
			E('div', { 'class': 'mn-toolbar' }, [
				E('span', { 'class': 'cbi-section-descr' }, _('Filtered to cloud nodes with gateway/proxy exit capability.')),
				otherCandidates.length
					? E('label', { 'class': 'mn-check-label mn-muted' }, [
						showAllChk,
						E('span', {}, _('Show other non-exit nodes') + ' (' + otherCandidates.length + ')')
					])
					: ''
			]),
			mynet.tableWrap(exitRows),
			mynet.groupTitle(_('Gateway DNS & Bypass')),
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
			])
		]);

		const updateRoleVisibility = () => {
			updateRoleDesc();
			clientConfigBlock.style.display = roleSel.value === 'server' ? 'none' : '';
		};
		roleSel.addEventListener('change', updateRoleVisibility);
		updateRoleVisibility();

		const proxyDetailsBlock = E('div', { style: proxyEnabled ? '' : 'display:none;' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Proxy Role')),
				E('div', { 'class': 'cbi-value-field' }, [roleSel, roleDescEl])
			]),
			clientConfigBlock,
			E('div', { 'class': 'cbi-value mn-gap-top' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Cloud Sync Option')),
				E('div', { 'class': 'cbi-value-field' }, [
					E('label', { 'class': 'mn-check-label' }, [
						localOnlyChk,
						E('span', {}, _('Keep config local on this router (do not push to cloud)'))
					]),
					E('div', { 'class': 'cbi-value-description mn-field-desc' },
						_('Does not affect LAN transparent gateway forwarding; only prevents writing policy back to cloud.'))
				])
			])
		]);

		const enabledChk = E('input', {
			type: 'checkbox',
			checked: proxyEnabled ? 'checked' : null,
			change: ev => {
				proxyDetailsBlock.style.display = ev.currentTarget.checked ? '' : 'none';
			}
		});

		const saveFormBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const enabled = !!enabledChk.checked;
				const role = roleSel.value;
				const rm = routingModeToFields(routingModeSel.value);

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
					role: role,
					region: rm.region,
					policy: rm.policy,
					split: Object.assign(
						(effective.split && effective.split.list_source === rm.split.list_source && effective.split.ip_list)
							? { ip_list: effective.split.ip_list }
							: {},
						rm.split
					),
					exits: exits,
					dns: dnsObj,
					doh_mode: dohSel.value,
					full_tunnel: rm.full_tunnel,
					local_only: !!localOnlyChk.checked
				});

				return mynet.withBusy(ev.currentTarget, () => mynet.proxySet(nextPolicy).then(() => {
					mynet.notify(_('Proxy policy applied.'), 'info');
					return this.refresh({ force: true });
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}));
			})
		}, _('Save & Apply Proxy Policy'));

		const proxyArea = E('textarea', {
			rows: 8,
			'class': 'cbi-input-textarea mn-code-area'
		}, JSON.stringify(effective, null, 2));
		const saveJsonBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				let parsed;
				try {
					parsed = JSON.parse(proxyArea.value);
				} catch (e) {
					mynet.notify(_('Invalid JSON in proxy policy: ') + e.message, 'error');
					return;
				}
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Apply Raw Policy JSON'),
					_('Saving raw policy JSON will overwrite the current proxy policy directly. Continue?'),
					_('Save Policy JSON'),
					'action'
				).then(ok => {
					if (!ok)
						return null;
					return mynet.withBusy(btn, () => mynet.proxySet(parsed).then(() => {
						mynet.notify(_('Proxy policy saved.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}));
				});
			})
		}, _('Save Policy JSON'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				mynet.kvTable(summaryRows),
				mynet.groupTitle(_('Proxy Mode & Routing')),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Enable Proxy')),
					E('div', { 'class': 'cbi-value-field' }, [enabledChk])
				]),
				proxyDetailsBlock,
				mynet.actionBar([saveFormBtn], true),
				E('details', { 'class': 'mn-details' }, [
					E('summary', { 'class': 'mn-summary' }, _('Advanced: Raw Policy JSON')),
					E('div', { 'class': 'mn-details-body' }, [
						proxyWrap.describe ? E('div', { 'class': 'mn-muted mn-mono mn-gap-bottom' }, String(proxyWrap.describe)) : '',
						proxyArea,
						mynet.actionBar([saveJsonBtn], true)
					])
				])
			])
		]);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Proxy Split-Routing')),
			E('div', { 'class': 'cbi-map-descr' }, _('Configure transparent gateway proxy role, traffic split mode, exit nodes, and gateway DNS / DoH handling.')),
			this._container
		]);
	}
});
