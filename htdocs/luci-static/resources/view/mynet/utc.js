'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		return Promise.all([
			mynet.cachedSafe('utc-status', mynet.raw.utcStatus, 5000, opts),
			mynet.cachedSafe('utc-pairs', mynet.raw.utcPairs, 10000, opts),
			mynet.cachedSafe('utc-relay-status', mynet.raw.utcRelayStatus, 5000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts)
		]).then(function(r) {
			return {
				utc: r[0],
				utcPairs: r[1],
				utcRelay: r[2],
				peerNames: r[3],
				cloudNodes: r[4]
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

	buildContent: function(data) {
		if (!data.utc.ok)
			return mynet.daemonAlert(data.utc.error);

		const peerMap = mynet.extractPeerNames(data.peerNames);
		const cloudList = data.cloudNodes && data.cloudNodes.ok
			? (Array.isArray(data.cloudNodes.data) ? data.cloudNodes.data : (data.cloudNodes.data && data.cloudNodes.data.nodes) || [])
			: [];
		const nodeNameById = Object.assign({}, peerMap);
		const nodeIpById = {};
		cloudList.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nname = String(n.node_name || n.name || n.hostname || '').trim();
			const nip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
			if (nid && nname)
				nodeNameById[nid] = nname;
			if (nid && nip)
				nodeIpById[nid] = nip;
		});

		const utc = data.utc.data || {};
		const utcEnabled = !!utc.enabled;
		const pairs = data.utcPairs.ok
			? (Array.isArray(data.utcPairs.data) ? data.utcPairs.data : (data.utcPairs.data && data.utcPairs.data.pairs) || [])
			: [];

		const pairControls = [];
		const pairRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left' }, _('Node Name')),
				E('div', { 'class': 'th left mn-col-ip' }, _('Virtual IP')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Intent')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Enabled'))
			])
		];
		if (!pairs.length) {
			pairRows.push(mynet.emptyRow(4, _('No UTC peers reported.')));
		} else {
			pairs.forEach(p => {
				const pid = String(p.peer_id || p.node_id || '');
				const pname = String(nodeNameById[pid] || p.name || p.node_name || '').trim();
				const peerIp = mynet.formatIp(nodeIpById[pid] || p.overlay_ip || p.virtual_ip || p.vip || '');
				const isOn = String(p.intent || '').toLowerCase() === 'on';
				const pairChk = E('input', {
					type: 'checkbox',
					checked: isOn ? 'checked' : null
				});
				pairControls.push({ pid: pid, pname: pname, initialOn: isOn, chk: pairChk });

				pairRows.push(E('div', { 'class': isOn ? 'tr mn-row-active' : 'tr' }, [
					E('div', { 'class': 'td left' }, mynet.nodeDisplay(pname, pid, '')),
					E('div', { 'class': 'td left' }, mynet.mono(peerIp)),
					E('div', { 'class': 'td left' }, mynet.badge(isOn ? 'on' : 'off', isOn ? 'ok' : 'muted')),
					E('div', { 'class': 'td left' }, [pairChk])
				]));
			});
		}

		const relayOk = !!(data.utcRelay && data.utcRelay.ok);
		const relay = relayOk ? (data.utcRelay.data || {}) : {};
		const relayEnabled = !!relay.enabled;
		const relayRunning = !!relay.running;
		const relayEndpoint = relay.current_endpoint || relay.detected_ipv6 || relay.detected_ipv4 || '';

		const initRelayPort = relay.listen_port ? String(relay.listen_port) : '';
		const initRelayBw = relay.bandwidth_mbps != null ? String(relay.bandwidth_mbps) : '';
		const initRelayMaxPairs = relay.max_pairs != null ? String(relay.max_pairs) : '';
		const initRelayExtPort = relay.ipv4_external_port ? String(relay.ipv4_external_port) : '';

		const relayPortInput = E('input', {
			type: 'number',
			min: '1',
			max: '65535',
			'class': 'cbi-input-text',
			placeholder: '4433',
			value: initRelayPort
		});
		const relayBwInput = E('input', {
			type: 'number',
			min: '0',
			max: '10000',
			'class': 'cbi-input-text',
			placeholder: '0',
			value: initRelayBw
		});
		const relayMaxPairsInput = E('input', {
			type: 'number',
			min: '0',
			max: '1000',
			'class': 'cbi-input-text',
			placeholder: '0',
			value: initRelayMaxPairs
		});
		const relayExtPortInput = E('input', {
			type: 'number',
			min: '0',
			max: '65535',
			'class': 'cbi-input-text',
			placeholder: _('Optional external IPv4 port'),
			value: initRelayExtPort
		});

		const relayConfigBlock = E('div', { style: relayEnabled ? '' : 'display:none;' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Listen Port')),
				E('div', { 'class': 'cbi-value-field' }, [relayPortInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Bandwidth Limit (Mbps)')),
				E('div', { 'class': 'cbi-value-field' }, [relayBwInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Max Concurrent Pairs')),
				E('div', { 'class': 'cbi-value-field' }, [relayMaxPairsInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('External IPv4 Port')),
				E('div', { 'class': 'cbi-value-field' }, [relayExtPortInput])
			])
		]);

		const relayEnableChk = E('input', {
			type: 'checkbox',
			checked: relayEnabled ? 'checked' : null,
			disabled: relayOk ? null : 'disabled',
			change: function(ev) {
				relayConfigBlock.style.display = ev.currentTarget.checked ? '' : 'none';
			}
		});

		const relayRows = [
			[_('Relay Edge Sharing'), E('span', { 'class': 'mn-inline' }, [
				mynet.badge(relayEnabled ? _('Enabled') : _('Disabled'), relayEnabled ? 'ok' : 'muted'),
				relayRunning ? mynet.badge(_('Running'), 'ok') : ''
			])],
			[_('Relay Endpoint'), mynet.mono(relayEndpoint)]
		];
		if (relay.last_error)
			relayRows.push([_('Last Error'), E('span', { 'class': 'mn-err-text' }, String(relay.last_error))]);

		const utcDetailsBlock = E('div', { style: utcEnabled ? '' : 'display:none;' }, [
			E('div', { 'class': 'mn-gap-top' }, [mynet.tableWrap(pairRows)]),
			mynet.groupTitle(_('Share My UTC Acceleration (Relay Edge)')),
			E('div', { 'class': 'cbi-section-descr' }, _('Share idle bandwidth as a personal UTC Data Relay Edge (isolated from Proxy Exit).')),
			!relayOk ? E('div', { 'class': 'alert-message warning' }, _('Personal UTC Relay runtime is not available on this mynetd version.')) : '',
			mynet.kvTable(relayRows),
			E('div', { 'class': 'cbi-value mn-gap-top' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Share My UTC as Relay Edge')),
				E('div', { 'class': 'cbi-value-field' }, [relayEnableChk])
			]),
			relayConfigBlock
		]);

		const utcEnableChk = E('input', {
			type: 'checkbox',
			checked: utcEnabled ? 'checked' : null,
			change: function(ev) {
				utcDetailsBlock.style.display = ev.currentTarget.checked ? '' : 'none';
			}
		});

		const utcSaveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const nextUtcEnabled = !!utcEnableChk.checked;
				const tasks = [];
				if (nextUtcEnabled !== utcEnabled)
					tasks.push(() => mynet.utcAccelSet(nextUtcEnabled));
				if (nextUtcEnabled) {
					pairControls.forEach(item => {
						const nextOn = !!item.chk.checked;
						if (nextOn !== item.initialOn)
							tasks.push(() => mynet.utcPairSet(item.pid, nextOn ? 'on' : 'off'));
					});
					if (relayOk) {
						const nextRelayEnabled = !!relayEnableChk.checked;
						if (nextRelayEnabled !== relayEnabled)
							tasks.push(() => mynet.utcRelayToggle(nextRelayEnabled));
						if (nextRelayEnabled) {
							const curPort = (relayPortInput.value || '').trim();
							const curBw = (relayBwInput.value || '').trim();
							const curMaxPairs = (relayMaxPairsInput.value || '').trim();
							const curExtPort = (relayExtPortInput.value || '').trim();
							if (curPort !== initRelayPort || curBw !== initRelayBw || curMaxPairs !== initRelayMaxPairs || curExtPort !== initRelayExtPort) {
								tasks.push(() => mynet.utcRelayConfig({
									listen_port: curPort,
									bandwidth_mbps: curBw,
									max_pairs: curMaxPairs,
									ipv4_external_port: curExtPort
								}));
							}
						}
					}
				}
				if (!tasks.length)
					tasks.push(() => mynet.utcAccelSet(nextUtcEnabled));
				return mynet.withBusy(ev.currentTarget, () =>
					tasks.reduce((p, fn) => p.then(fn), Promise.resolve()).then(() => {
						mynet.notify(_('UTC acceleration updated.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					})
				);
			})
		}, _('Save & Apply'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				mynet.kvTable([
					[_('Global Acceleration'), mynet.badge(utcEnabled ? _('Enabled') : _('Disabled'), utcEnabled ? 'ok' : 'muted')],
					[_('Daemon State'), utc.state || (utc.running ? _('Running') : '—')]
				]),
				E('div', { 'class': 'cbi-value mn-gap-top' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Enable UTC Acceleration')),
					E('div', { 'class': 'cbi-value-field' }, [utcEnableChk])
				]),
				utcDetailsBlock,
				mynet.actionBar([utcSaveBtn], true)
			])
		]);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet UTC Acceleration')),
			E('div', { 'class': 'cbi-map-descr' }, _('Configure global UTC TCP acceleration, per-peer acceleration intents, and personal UTC Relay Edge bandwidth sharing.')),
			this._container
		]);
	}
});
