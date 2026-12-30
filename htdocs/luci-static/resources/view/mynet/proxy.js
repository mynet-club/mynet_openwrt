'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

// ── 统一分流模式（把本机区域 + 黑白名单 + 全局隧道收敛为 5 个互斥业务模式）──
// Recovery is directional. Keep the active share and device status independent.
function exitRecoveryLabel(wrap, id) {
	const summary = wrap && wrap.exit_runtime && wrap.exit_runtime.summary;
	const rows = summary && summary.entries;
	if (!Array.isArray(rows)) return '';
	const row = rows.find(item => item && String(item.node_id) === String(id));
	return row && row.reachable === true && row.recovering === true ? _('Confirming recovery') : '';
}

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

function routingModeFromPolicy(pol) {
	if (pol && pol.full_tunnel)
		return 'full_tunnel';
	const region = pol && pol.region === 'international' ? 'international' : 'domestic';
	const policy = pol && pol.policy === 'blacklist' ? 'blacklist' : 'whitelist';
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

function parseStringList(text) {
	return String(text || '')
		.split(/[\s,;]+/)
		.map(s => s.trim())
		.filter(Boolean);
}

function gwDnsModeDesc(mode) {
	return mode === 'passthrough'
		? _('MyNet does not modify dnsmasq upstream. Your existing dnsmasq / SmartDNS setup stays untouched.')
		: _('dnsmasq forwards queries to mynet:1953, which enforces domain rules and populates nftables dynamic sets.');
}

function gwUpstreamModeDesc(mode) {
	return mode === 'all'
		? _('All queries are forwarded to the unified upstream list (supports local SmartDNS e.g. 127.0.0.1:6553 or DoH).')
		: _('Force-proxy domains use clean upstreams; direct and smart domains use domestic upstreams.');
}

function cloneJson(val) {
	if (val == null || typeof val !== 'object')
		return {};
	try {
		return JSON.parse(JSON.stringify(val));
	} catch (e) {
		return Object.assign({}, val);
	}
}

function buildLocalBase(rawLocal, pluginExits) {
	const hasLocal = !!(rawLocal && typeof rawLocal === 'object');
	if (hasLocal) {
		const copy = cloneJson(rawLocal);
		// Local router editing must never grant server/both exit capability or carry cloud-only ACL.
		if (copy.role === 'server')
			copy.enabled = false;
		copy.role = 'client';
		if (!copy.exits || !copy.exits.length)
			copy.exits = cloneJson(pluginExits);
		delete copy.acl;
		return copy;
	}
	return {
		enabled: false, role: 'client', region: 'domestic', policy: 'whitelist',
		split: resolveProxySplit('domestic', 'whitelist'),
		exits: cloneJson(pluginExits), dns: { mode: 'off', hijack: 'off' },
		doh_mode: 'allow', full_tunnel: false, local_only: false
	};
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		const gwDnsPromise = (mynet.raw && typeof mynet.raw.proxyGatewayDnsStatus === 'function')
			? mynet.cachedSafe('proxy-gateway-dns', mynet.raw.proxyGatewayDnsStatus, 5000, opts)
			: Promise.resolve({ ok: false, data: null });
		return Promise.all([
			mynet.cachedSafe('proxy-status', mynet.raw.proxyStatus, 5000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
			gwDnsPromise,
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts)
		]).then(function(r) {
			return {
				proxy: r[0],
				peerNames: r[1],
				cloudNodes: r[2],
				identity: r[3],
				gwDns: r[4],
				exp: r[5]
			};
		});
	},

	load: function() {
		this._showAllExitCandidates = false;
		return mynet.smartGatewayState().catch(() => null).then(state => {
			const compat = state && state.gateway && state.gateway.compatibility_editor === true;
			const editing = compat && window.location.hash === '#compatibility';
			if ((state && state.trial) || (!editing && mynet.unifiedGateway(state))) {
				window.location.replace(L.url('admin', 'services', 'mynet', 'smart-gateway'));
				return { redirected: true };
			}
			this.baseline = state && state.gateway && state.gateway.baseline_id;
			return this.fetchAll({ force: true });
		});
	},

	checkOriginal: function() {
		if (!this.baseline) return Promise.resolve();
		return mynet.smartGatewayState().then(state => {
			if (state.trial || !state.gateway || state.gateway.baseline_id !== this.baseline ||
				state.gateway.migration === 'blocked' || (mynet.unifiedGateway(state) && !state.gateway.compatibility_editor))
				throw new Error(_('Original settings changed. Refresh before editing.'));
		});
	},

	refresh: function(opts) {
		if (!this._container)
			return Promise.resolve();
		const read = this.baseline ? mynet.smartGatewayState().then(state => {
			if (!state.gateway || !state.gateway.baseline_id || state.trial ||
				(mynet.unifiedGateway(state) && !state.gateway.compatibility_editor)) {
				window.location.replace(L.url('admin', 'services', 'mynet', 'smart-gateway'));
				return null;
			}
			return this.fetchAll(opts).then(data => {
				if (data.proxy && data.proxy.ok) this.baseline = state.gateway.baseline_id;
				return data;
			});
		}) : this.fetchAll(opts);
		return read.then(data => {
			if (!data) return;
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
		const rawLocal = (proxyWrap.local && proxyWrap.local.policy) || null;
		const wbStatus = proxyWrap.status || {};
		const pluginExits = Array.isArray(proxyWrap.plugin_exits) ? proxyWrap.plugin_exits : [];
		const localBase = buildLocalBase(rawLocal, pluginExits);

		// Summary reflects effective (applied) runtime policy.
		const effActiveExits = (Array.isArray(effective.exits) && effective.exits.length) ? effective.exits : pluginExits;
		const effEnabled = !!effective.enabled;
		const effRole = ['client', 'server', 'both'].indexOf(effective.role) >= 0 ? effective.role : 'client';
		const effRoutingMode = routingModeFromPolicy(effective);

		// Edit form reflects local policy baseline (never cloud-only acl or server/both role).
		const localExits = Array.isArray(localBase.exits) ? localBase.exits : [];
		const localEnabled = !!localBase.enabled;
		const localRoutingMode = routingModeFromPolicy(localBase);
		const localDns = (localBase.dns && typeof localBase.dns === 'object') ? localBase.dns : {};
		const localHijack = localDns.hijack === 'lan' ? 'lan' : 'off';
		const localDoh = ['allow', 'block', 'tunnel'].indexOf(localBase.doh_mode) >= 0 ? localBase.doh_mode : 'allow';
		const localOnly = !!localBase.local_only;

		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const selfNodeId = String(id.node_id || '');
		const exp = data.exp && data.exp.ok ? data.exp.data || {} : {};
		// Observed IPs are hints for display only. Never persist them into the exit policy.
		const observedIps = mynet.observedPeerIps(id, exp);

		const existingLocalExitMap = {};
		localExits.forEach(e => {
			if (e && e.node_id)
				existingLocalExitMap[String(e.node_id)] = e;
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
			const capable = hasProxyExitCapability(n) || !!existingLocalExitMap[nid];
			const entry = { node_id: nid, name: name, via: vip, capable: capable };
			if (capable)
				capableCandidates.push(entry);
			else
				otherCandidates.push(entry);
		});
		localExits.forEach(e => {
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

		const enabledExits = effActiveExits
			.filter(e => e && e.enabled !== false && e.node_id)
			.slice()
			.sort((a, b) => (a.order || 0) - (b.order || 0) || (b.weight || 10) - (a.weight || 10));

		const runtime = proxyWrap.exit_runtime && proxyWrap.exit_runtime.summary;
		const entries = runtime && Array.isArray(runtime.entries) ? runtime.entries : [];
		const probeFor = id => entries.find(row => row && String(row.node_id) === String(id));
		const probes = enabledExits.map(e => probeFor(e.node_id));
		const confirmed = probes.filter(p => p && p.reachable === true).length;
		const missingTime = probes.filter(p => p && p.error === 'no lastping').length;
		const activeExitsNode = enabledExits.length
			? E('div', { 'class': 'mn-stack' }, enabledExits.map(e => {
				const eid = String(e.node_id);
				const recovery = exitRecoveryLabel(proxyWrap, eid);
				const ename = recovery ? (nodeNameById[eid] || eid) + ' · ' + recovery : (nodeNameById[eid] || '');
				const eip = mynet.formatIp(e.via || nodeIpById[eid] || observedIps[eid] || '');
				const probe = probeFor(eid);
				const share = probe && probe.effective_weight_share;
				const active = probe && probe.active_tier === true && probe.reachable === true;
				const info = probe && probe.reachable === false && probe.error === 'no lastping'
					? _('Receive time unavailable')
					: active && Number.isFinite(share) && share >= 0 && share <= 1
					? _('Estimated share') + ' ' + Math.round(share * 100) + '%'
					: active ? _('Active') : probe && probe.reachable === true ? _('Standby')
					: probe && probe.reachable === false ? _('Unreachable') : _('Not monitored');
				return E('div', { 'class': 'mn-inline' }, [mynet.nodeDisplay(ename, eid, eip),
					mynet.badge('L' + (e.order || 0) + ' · W' + (e.weight || 10), 'info'),
					probe && probe.link === 'direct' ? mynet.badge(_('Direct'), 'info')
						: probe && probe.link === 'relay' ? mynet.badge(_('Relay'), 'info') : '',
					mynet.badge(info, active ? 'ok' : probe && probe.reachable === false ? 'warn' : 'muted')]);
			}))
			: E('span', { 'class': 'mn-muted' }, _('None selected'));

		const syncBadge = effective.local_only
			? mynet.badge(_('Local Config Only'), 'info')
			: wbStatus.dirty ? mynet.badge(_('Pending Cloud Sync'), 'warn')
			: mynet.sessionExpired(exp.wizard, data.cloudNodes) ? mynet.badge(_('Session expired'), 'warn')
			: mynet.badge(_('Synced'), 'ok');

		const summaryRows = [
			[_('Status'), E('span', { 'class': 'mn-inline' }, [
				mynet.badge(effEnabled ? _('Enabled') : _('Disabled'), effEnabled ? 'ok' : 'muted'),
				effEnabled ? mynet.badge(roleLabel(effRole), 'info') : ''
			])]
		];
		const gwDnsWrap = (data.gwDns && data.gwDns.ok && data.gwDns.data && typeof data.gwDns.data === 'object') ? data.gwDns.data : null;
		const gwCfg = (gwDnsWrap && gwDnsWrap.config && typeof gwDnsWrap.config === 'object')
			? gwDnsWrap.config
			: ((localDns.gateway && typeof localDns.gateway === 'object') ? localDns.gateway : {});
		const gwChainSummary = (gwDnsWrap && gwDnsWrap.chain && gwDnsWrap.chain.summary) ? String(gwDnsWrap.chain.summary) : '';

		if (effEnabled && effRole !== 'server') {
			summaryRows.push([_('Traffic Routing Mode'), routingModeLabel(effRoutingMode)]);
			summaryRows.push([_('Configured exits'), activeExitsNode]);
			if (enabledExits.length) {
				const hints = [
					mynet.badge(_('Tunnel reachable') + ' ' + confirmed + ' / ' + enabledExits.length,
						confirmed ? 'ok' : 'warn')
				];
				if (missingTime)
					hints.push(E('span', {}, _('The tunnel reports no receive time. A direct link alone cannot confirm exit availability.')));
				else if (probes.some(p => !p || typeof p.reachable !== 'boolean'))
					hints.push(E('span', {}, _('Some exits have no probe data.')));
				else if (confirmed)
					hints.push(E('span', {}, _('Tunnel heartbeats confirm the link. Internet forwarding depends on each exit.')));
				summaryRows.push([_('Exit health'), E('span', { 'class': 'mn-inline' }, hints)]);
			}
		}
		if (gwChainSummary) {
			summaryRows.push([_('DNS Chain'), mynet.mono(gwChainSummary)]);
		}
		const lastErrStr = wbStatus.last_error ? String(wbStatus.last_error) : '';
		summaryRows.push([_('Cloud Sync'), E('span', { 'class': 'mn-inline' }, [
			syncBadge,
			lastErrStr ? E('span', { 'class': 'mn-warn-text' }, [lastErrStr]) : ''
		])]);

		const routingModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'domestic_whitelist', selected: localRoutingMode === 'domestic_whitelist' ? 'selected' : null }, _('Smart Split: Domestic Direct, International via Exit (Recommended)')),
			E('option', { value: 'domestic_blacklist', selected: localRoutingMode === 'domestic_blacklist' ? 'selected' : null }, _('Domestic Direct, All Other Traffic via Exit')),
			E('option', { value: 'international_whitelist', selected: localRoutingMode === 'international_whitelist' ? 'selected' : null }, _('Return Acceleration: Overseas Direct, Domestic via Exit')),
			E('option', { value: 'international_blacklist', selected: localRoutingMode === 'international_blacklist' ? 'selected' : null }, _('Overseas Direct, All Other Traffic via Exit')),
			E('option', { value: 'full_tunnel', selected: localRoutingMode === 'full_tunnel' ? 'selected' : null }, _('Full Tunnel: All Traffic via Exit'))
		]);
		const routingDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' },
			routingModeDesc(localRoutingMode));

		const localOnlyChk = E('input', { type: 'checkbox', checked: localOnly ? 'checked' : null });

		const exitControls = [];
		const selectedCount = E('span', { 'class': 'mn-muted', 'aria-live': 'polite', id: 'mn-exit-count' });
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
			const prev = existingLocalExitMap[cand.node_id];
			const isChecked = !!(prev && prev.enabled !== false);
			const initOrder = String(prev ? (prev.order || 0) : Math.min(idx, 99));
			const initWeight = String(prev && prev.weight > 0 ? prev.weight : 10);
			const configuredIp = mynet.formatIp(cand.via || (prev && prev.via) || '');
			const exitIp = configuredIp || observedIps[cand.node_id] || '';
			const exitLabel = mynet.nodeOptionLabel(cand.name, cand.node_id, exitIp);
			const chk = E('input', { type: 'checkbox', 'aria-label': _('Select') + ' ' + exitLabel, checked: isChecked ? 'checked' : null });
			const orderInput = E('input', {
				type: 'number', 'aria-label': _('Order') + ' · ' + exitLabel,
				min: '0',
				max: '99',
				'class': 'cbi-input-text mn-num-input',
				value: initOrder
			});
			const weightInput = E('input', {
				type: 'number', 'aria-label': _('Weight') + ' · ' + exitLabel,
				min: '1',
				max: '100',
				'class': 'cbi-input-text mn-num-input',
				value: initWeight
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
			exitControls.push({
				node_id: cand.node_id,
				via: configuredIp,
				capable: cand.capable,
				initChecked: isChecked,
				initOrder: initOrder,
				initWeight: initWeight,
				chk: chk,
				orderInput: orderInput,
				weightInput: weightInput,
				rowEl: rowEl
			});
			exitRows.push(rowEl);
		});
		const syncExitRows = () => {
			// Collapsing optional candidates must never hide a selection that
			// will be submitted on save.
			let visible = 0, checked = 0;
			exitControls.forEach(item => {
				const show = item.capable || item.chk.checked || this._showAllExitCandidates;
				item.rowEl.style.display = show ? '' : 'none';
				item.orderInput.disabled = !item.chk.checked;
				item.weightInput.disabled = !item.chk.checked;
				if (show) visible++;
				if (item.chk.checked) checked++;
			});
			emptyExitRow.style.display = visible ? 'none' : '';
			selectedCount.textContent = _('Selected exits') + ' ' + checked + ' / 8';
		};
		syncExitRows();
		exitRows.push(emptyExitRow);

		const showAllChk = E('input', {
			type: 'checkbox', id: 'mn-show-exits',
			checked: this._showAllExitCandidates ? 'checked' : null,
			change: ev => {
				this._showAllExitCandidates = !!ev.currentTarget.checked;
				syncExitRows();
			}
		});

		const initGwMode = gwCfg.mode === 'passthrough' ? 'passthrough' : 'takeover';
		const initGwUpstreamMode = gwCfg.upstream_mode === 'all' ? 'all' : 'smart';
		const initGwListen = String(gwCfg.listen_addr || '127.0.0.1:1953');
		const initGwDirect = formatServerList(gwCfg.direct_upstreams);
		const initGwClean = formatServerList(gwCfg.clean_upstreams);
		const initGwUnified = formatServerList(gwCfg.unified_upstreams);

		const gwDnsModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'takeover', selected: initGwMode === 'takeover' ? 'selected' : null }, _('Takeover via mynet:1953 (Recommended)')),
			E('option', { value: 'passthrough', selected: initGwMode === 'passthrough' ? 'selected' : null }, _('Passthrough (Keep Existing dnsmasq / SmartDNS)'))
		]);
		const gwDnsModeDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' }, gwDnsModeDesc(initGwMode));

		const gwUpstreamModeSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'smart', selected: initGwUpstreamMode === 'smart' ? 'selected' : null }, _('Smart Split (Domestic Direct + Clean Proxy)')),
			E('option', { value: 'all', selected: initGwUpstreamMode === 'all' ? 'selected' : null }, _('Forward All to Unified Upstream'))
		]);
		const gwUpstreamDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' }, gwUpstreamModeDesc(initGwUpstreamMode));

		const gwDirectInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '223.5.5.5, 119.29.29.29',
			value: initGwDirect
		});
		const gwCleanInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '1.1.1.1, https://1.1.1.1/dns-query',
			value: initGwClean
		});
		const gwUnifiedInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '127.0.0.1:6553, https://dns.quad9.net/dns-query',
			value: initGwUnified
		});
		const gwListenInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '127.0.0.1:1953',
			value: initGwListen
		});

		const gwUpstreamModeRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Upstream Dispatch Mode')),
			E('div', { 'class': 'cbi-value-field' }, [gwUpstreamModeSel, gwUpstreamDescEl])
		]);
		const gwDirectRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Direct Upstreams')),
			E('div', { 'class': 'cbi-value-field' }, [
				gwDirectInput,
				E('div', { 'class': 'cbi-value-description mn-field-desc' }, _('Leave blank to use built-in domestic DNS defaults.'))
			])
		]);
		const gwCleanRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Clean Upstreams')),
			E('div', { 'class': 'cbi-value-field' }, [
				gwCleanInput,
				E('div', { 'class': 'cbi-value-description mn-field-desc' }, _('Supports IP, IP:Port, or https:// DoH URL. Leave blank to use built-in clean DNS.'))
			])
		]);
		const gwUnifiedRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Unified Upstreams')),
			E('div', { 'class': 'cbi-value-field' }, [
				gwUnifiedInput,
				E('div', { 'class': 'cbi-value-description mn-field-desc' }, _('Supports local SmartDNS (e.g. 127.0.0.1:6553) or DoH URL. Cannot point to port 53 or self listen address.'))
			])
		]);
		const gwListenRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Forwarder Listen Address')),
			E('div', { 'class': 'cbi-value-field' }, [gwListenInput])
		]);

		const hijackSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'off', selected: localHijack === 'off' ? 'selected' : null }, _('Off')),
			E('option', { value: 'lan', selected: localHijack === 'lan' ? 'selected' : null }, _('Hijack LAN Port 53'))
		]);
		const hijackDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' },
			_('Controls whether MyNet redirects LAN UDP/TCP port 53 traffic to this router. Independent from DNS Mode above.'));
		const dohSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'allow', selected: localDoh === 'allow' ? 'selected' : null }, _('Allow')),
			E('option', { value: 'block', selected: localDoh === 'block' ? 'selected' : null }, _('Block (Force Port 53)')),
			E('option', { value: 'tunnel', selected: localDoh === 'tunnel' ? 'selected' : null }, _('Route via Tunnel'))
		]);
		const dohDescEl = E('div', { 'class': 'cbi-value-description mn-field-desc' },
			_('Controls how encrypted DNS-over-HTTPS / DNS-over-TLS traffic from LAN clients is handled.'));

		const updateDnsRows = () => {
			const gm = gwDnsModeSel.value;
			const um = gwUpstreamModeSel.value;
			gwDnsModeDescEl.textContent = gwDnsModeDesc(gm);
			gwUpstreamDescEl.textContent = gwUpstreamModeDesc(um);
			const isTakeover = gm === 'takeover';
			gwUpstreamModeRow.style.display = isTakeover ? '' : 'none';
			gwDirectRow.style.display = (isTakeover && um === 'smart') ? '' : 'none';
			gwCleanRow.style.display = (isTakeover && um === 'smart') ? '' : 'none';
			gwUnifiedRow.style.display = (isTakeover && um === 'all') ? '' : 'none';
			gwListenRow.style.display = isTakeover ? '' : 'none';
		};
		updateDnsRows();
		if (!gwDnsWrap)
			[gwDnsModeSel, gwUpstreamModeSel, gwDirectInput, gwCleanInput, gwUnifiedInput, gwListenInput]
				.forEach(el => { el.disabled = true; });

		const clientConfigBlock = E('div', {}, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Traffic Routing Mode')),
				E('div', { 'class': 'cbi-value-field' }, [routingModeSel, routingDescEl])
			]),
			mynet.groupTitle(_('Exit Nodes')),
			E('div', { 'class': 'mn-toolbar' }, [
				E('span', { 'class': 'cbi-section-descr' }, data.cloudNodes && !data.cloudNodes.ok
					? _('Cloud devices are unavailable. Showing configured exits only.')
					: _('Filtered to cloud nodes with gateway/proxy exit capability.')),
				selectedCount,
				otherCandidates.length
					? E('label', { 'class': 'mn-check-label mn-muted' }, [
						showAllChk,
						E('span', {}, _('Show other non-exit nodes') + ' (' + otherCandidates.length + ')')
					])
					: ''
			]),
			mynet.tableWrap(exitRows),
			mynet.groupTitle(_('Gateway DNS & Bypass')),
			!gwDnsWrap ? E('div', { 'class': 'alert-message warning' }, _('Gateway DNS settings are unavailable. Refresh before editing DNS.')) : '',
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('DNS Takeover Mode')),
				E('div', { 'class': 'cbi-value-field' }, [gwDnsModeSel, gwDnsModeDescEl])
			]),
			gwUpstreamModeRow,
			gwUnifiedRow,
			E('details', { 'class': 'mn-details mn-gap-top' }, [
				E('summary', { 'class': 'mn-summary' }, _('Advanced DNS Settings')),
				E('div', { 'class': 'mn-details-body' }, [
					gwDirectRow,
					gwCleanRow,
					gwListenRow,
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, _('LAN DNS Hijack')),
						E('div', { 'class': 'cbi-value-field' }, [hijackSel, hijackDescEl])
					]),
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, _('DoH / DoT Handling')),
						E('div', { 'class': 'cbi-value-field' }, [dohSel, dohDescEl])
					])
				])
			])
		]);

		const proxyDetailsBlock = E('div', { style: localEnabled ? '' : 'display:none;' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Proxy Role')),
				E('div', { 'class': 'cbi-value-field' }, _('Transparent Gateway (Client)'))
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
			checked: localEnabled ? 'checked' : null
		});

		const dirtyBadge = E('span', {
			'class': 'mn-badge mn-badge-warn mn-proxy-dirty-badge',
			style: 'display:none;'
		}, _('Unsaved changes'));

		const serializeGwDnsState = () => JSON.stringify({
			mode: gwDnsModeSel.value,
			upstreamMode: gwUpstreamModeSel.value,
			listen: String(gwListenInput.value || '').trim(),
			direct: String(gwDirectInput.value || '').trim(),
			clean: String(gwCleanInput.value || '').trim(),
			unified: String(gwUnifiedInput.value || '').trim()
		});
		const baselineGwDnsSnapshot = serializeGwDnsState();

		const serializeFormState = () => JSON.stringify({
			enabled: !!enabledChk.checked,
			routingMode: routingModeSel.value,
			exits: exitControls.map(it => ({
				id: it.node_id,
				c: !!it.chk.checked,
				// Disabled exits keep their stored settings. Ignore any draft
				// priority/weight when comparing against the saved policy.
				o: it.chk.checked ? String(it.orderInput.value || '') : null,
				w: it.chk.checked ? String(it.weightInput.value || '') : null
			})),
			gwDns: serializeGwDnsState(),
			hijack: hijackSel.value,
			doh: dohSel.value,
			localOnly: !!localOnlyChk.checked
		});

		const baselineSnapshot = serializeFormState();
		let isSaving = false;

		const resetFormBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			disabled: 'disabled',
			click: () => {
				if (isSaving)
					return;
				enabledChk.checked = localEnabled;
				proxyDetailsBlock.style.display = localEnabled ? '' : 'none';
				routingModeSel.value = localRoutingMode;
				routingDescEl.textContent = routingModeDesc(localRoutingMode);
				exitControls.forEach(it => {
					it.chk.checked = it.initChecked;
					it.orderInput.value = it.initOrder;
					it.weightInput.value = it.initWeight;
					if (it.rowEl)
						it.rowEl.className = it.initChecked ? 'tr mn-row-active' : 'tr';
				});
				gwDnsModeSel.value = initGwMode;
				gwUpstreamModeSel.value = initGwUpstreamMode;
				gwListenInput.value = initGwListen;
				gwDirectInput.value = initGwDirect;
				gwCleanInput.value = initGwClean;
				gwUnifiedInput.value = initGwUnified;
				hijackSel.value = localHijack;
				dohSel.value = localDoh;
				localOnlyChk.checked = localOnly;
				updateDnsRows();
				syncExitRows();
				updateDirtyState();
			}
		}, _('Reset Changes'));

		const updateDirtyState = () => {
			const dirty = serializeFormState() !== baselineSnapshot;
			dirtyBadge.style.display = dirty ? '' : 'none';
			resetFormBtn.disabled = !dirty || isSaving;
			saveFormBtn.disabled = isSaving;
			saveJsonBtn.disabled = isSaving;
		};

		const bindDirty = (el, onChangeExtra) => {
			if (!el || typeof el.addEventListener !== 'function')
				return;
			const handler = ev => {
				if (onChangeExtra)
					onChangeExtra(ev);
				updateDirtyState();
			};
			el.addEventListener('change', handler);
			if (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'number'))
				el.addEventListener('input', handler);
		};

		bindDirty(enabledChk, ev => {
			proxyDetailsBlock.style.display = ev.currentTarget.checked ? '' : 'none';
		});
		bindDirty(routingModeSel, () => {
			routingDescEl.textContent = routingModeDesc(routingModeSel.value);
		});
		bindDirty(localOnlyChk);
		bindDirty(gwDnsModeSel, updateDnsRows);
		bindDirty(gwUpstreamModeSel, updateDnsRows);
		bindDirty(gwDirectInput);
		bindDirty(gwCleanInput);
		bindDirty(gwUnifiedInput);
		bindDirty(gwListenInput);
		bindDirty(hijackSel);
		bindDirty(dohSel);
		exitControls.forEach(it => {
			bindDirty(it.chk, () => {
				syncExitRows();
				if (it.rowEl)
					it.rowEl.className = it.chk.checked ? 'tr mn-row-active' : 'tr';
			});
			bindDirty(it.orderInput);
			bindDirty(it.weightInput);
		});

		const notifySaveResult = (res, localOnlyFlag, fullSuccessMsg) => {
			const st = (res && res.status) || {};
			if (st.dirty && !localOnlyFlag) {
				const errDetail = st.last_error ? String(st.last_error) : _('pending retry');
				mynet.notify(_('Saved locally, but cloud sync failed: ') + errDetail, 'warning');
			} else {
				mynet.notify(fullSuccessMsg, 'info');
			}
		};

		const saveFormBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				if (isSaving)
					return null;
				if (serializeFormState() === baselineSnapshot) {
					mynet.notify(_('No changes to save.'), 'info');
					return;
				}
				const enabled = !!enabledChk.checked;
				const rm = routingModeToFields(routingModeSel.value);

				const checked = exitControls.filter(item => item.chk.checked);
				const invalid = (value, min, max) => !/^\d+$/.test(value) || Number(value) < min || Number(value) > max;
				if (checked.length > 8 || checked.some(item => invalid(item.weightInput.value, 1, 100) || invalid(item.orderInput.value, 0, 99))) {
					mynet.notify(_('Use up to 8 exits, order 0–99 and weight 1–100.'), 'warning');
					return null;
				}
				const exits = [];
				// Keep original order and metadata when editing unrelated fields.
				const controls = new Map(exitControls.map(item => [item.node_id, item]));
				const ordered = [];
				localExits.forEach(prev => {
					const id = String(prev.node_id || '');
					if (controls.has(id)) {
						ordered.push(controls.get(id));
						controls.delete(id);
					}
				});
				ordered.concat(Array.from(controls.values())).forEach(item => {
					const prevEntry = existingLocalExitMap[item.node_id];
					if (prevEntry && item.chk.checked === item.initChecked &&
						String(item.weightInput.value) === item.initWeight && String(item.orderInput.value) === item.initOrder) {
						exits.push(cloneJson(prevEntry));
						return;
					}
					if (!item.chk.checked) {
						if (prevEntry) exits.push(Object.assign({}, prevEntry, { enabled: false }));
						return;
					}
					const w = Math.max(1, Math.min(100, parseInt(item.weightInput.value, 10) || 10));
					const o = Math.max(0, Math.min(99, parseInt(item.orderInput.value, 10) || 0));
					const entry = Object.assign({}, prevEntry ? cloneJson(prevEntry) : {}, {
						node_id: item.node_id,
						weight: w,
						order: o,
						enabled: true
					});
					if (item.via && !entry.via)
						entry.via = item.via;
					exits.push(entry);
				});

				const dnsObj = Object.assign({}, cloneJson(localDns), {
					hijack: hijackSel.value
				});

				const prevSplit = cloneJson(localBase.split);
				if (prevSplit.list_source && prevSplit.list_source !== rm.split.list_source)
					delete prevSplit.ip_list;
				const nextSplit = Object.assign(prevSplit, rm.split);

				const gwDnsDirty = serializeGwDnsState() !== baselineGwDnsSnapshot;
				const gwPayload = {
					mode: gwDnsModeSel.value,
					listen_addr: String(gwListenInput.value || '').trim() || '127.0.0.1:1953',
					upstream_mode: gwUpstreamModeSel.value,
					direct_upstreams: parseStringList(gwDirectInput.value),
					clean_upstreams: parseStringList(gwCleanInput.value),
					unified_upstreams: parseStringList(gwUnifiedInput.value)
				};
				if (gwDnsDirty) {
					dnsObj.gateway = gwPayload;
				}

				const nextPolicy = Object.assign(cloneJson(localBase), {
					enabled: enabled,
					role: localBase.role,
					region: rm.region,
					policy: rm.policy,
					split: nextSplit,
					exits: exits,
					dns: dnsObj,
					doh_mode: dohSel.value,
					full_tunnel: rm.full_tunnel,
					local_only: !!localOnlyChk.checked
				});
				delete nextPolicy.acl;

				isSaving = true;
				updateDirtyState();
				return mynet.withBusy(ev.currentTarget, () => {
					let dnsApplied = false;
					const preStep = this.checkOriginal().then(() => gwDnsDirty ? mynet.proxyGatewayDnsSet(gwPayload) : null);
					return preStep.then(() => {
						dnsApplied = gwDnsDirty;
						return mynet.proxySet(nextPolicy);
					}).then(res => {
						notifySaveResult(res, nextPolicy.local_only, _('Proxy policy applied.'));
						return this.refresh({ force: true });
					}, err => {
						const prefix = dnsApplied ? _('Gateway DNS was saved, but the proxy policy failed. ') : '';
						mynet.notify(prefix + mynet.formatError(err), 'error');
					});
				}).finally(() => {
					isSaving = false;
					updateDirtyState();
				});
			})
		}, _('Save & Apply Proxy Policy'));

		const stickyActionBar = E('div', { 'class': 'mn-proxy-sticky-bar' }, [
			E('div', { 'class': 'mn-proxy-sticky-status' }, [dirtyBadge]),
			E('div', { 'class': 'mn-actions' }, [resetFormBtn, saveFormBtn])
		]);

		const proxyArea = E('textarea', {
			rows: 8,
			'class': 'cbi-input-textarea mn-code-area'
		}, [JSON.stringify(localBase, null, 2)]);
		const initialJson = proxyArea.value;
		const refreshBtn = E('button', {
			type: 'button', 'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function() {
				if (isSaving) return;
				if (serializeFormState() === baselineSnapshot && proxyArea.value === initialJson)
					return this.refresh({ force: true });
				return mynet.confirmAction(_('Refresh'), _('Discard unsaved changes and reload?'), _('Refresh'))
					.then(ok => ok && !isSaving ? this.refresh({ force: true }) : null);
			})
		}, _('Refresh'));
		const saveJsonBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				if (isSaving)
					return null;
				let parsed;
				try {
					parsed = JSON.parse(proxyArea.value);
				} catch (e) {
					// Browser parser errors can echo fragments of a pasted policy.
					mynet.notify(_('Invalid policy JSON. Check the syntax and retry.'), 'error');
					return;
				}
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
					(parsed.role != null && parsed.role !== 'client') || parsed.acl != null) {
					mynet.notify(_('Only local client settings can be saved here.'), 'error');
					return;
				}
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Apply Raw Policy JSON'),
					_('Saving raw policy JSON will overwrite the current proxy policy directly. Continue?'),
					_('Save Policy JSON'),
					'action'
				).then(ok => {
					if (!ok || isSaving)
						return null;
					isSaving = true;
					updateDirtyState();
					return mynet.withBusy(btn, () => this.checkOriginal().then(() => mynet.proxySet(parsed)).then(res => {
						notifySaveResult(res, !!(parsed && parsed.local_only), _('Proxy policy saved.'));
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					})).finally(() => {
						isSaving = false;
						updateDirtyState();
					});
				});
			})
		}, _('Save Policy JSON'));

		const proxyFormWrap = E('div', { 'class': 'mn-proxy-form' }, [
			mynet.groupTitle(_('Proxy Mode & Routing')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Enable Proxy')),
				E('div', { 'class': 'cbi-value-field' }, [enabledChk])
			]),
			proxyDetailsBlock,
			stickyActionBar
		]);

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				E('div', { 'class': 'mn-toolbar' }, [
					mynet.groupTitle(_('Runtime Status'), true), refreshBtn
				]),
				mynet.kvTable(summaryRows),
				proxyFormWrap,
				E('details', { 'class': 'mn-details' }, [
					E('summary', { 'class': 'mn-summary' }, _('Advanced: Raw Policy JSON')),
					E('div', { 'class': 'mn-details-body' }, [
						proxyWrap.describe ? E('div', { 'class': 'mn-muted mn-mono mn-gap-bottom' }, [String(proxyWrap.describe)]) : '',
						E('div', { 'class': 'cbi-section-descr' }, _('Edits local router policy JSON directly. Cloud-managed exit permissions are not included here.')),
						proxyArea,
						mynet.actionBar([saveJsonBtn], true)
					])
				])
			])
		]);
	},

	render: function(data) {
		if (data.redirected) return E('p', {}, _('Smart Gateway'));
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Proxy Split-Routing')),
			E('div', { 'class': 'cbi-map-descr' }, _('Configure traffic routing, remote exits and DNS for this router.')),
			this._container
		]);
	}
});
