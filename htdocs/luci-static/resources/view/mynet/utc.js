'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

function tcpReady(pair, running) {
	return running && pair.state === 'tcp' && pair.mode === 2 &&
		pair.bridge_up === true && pair.lease_valid === true &&
		(!pair.expires_at || Number(pair.expires_at) > Date.now() / 1000);
}

function pairStatus(pair, ready) {
	const labels = {
		tcp: [_('TCP accelerated'), 'ok'],
		fallback: [_('UDP fallback'), 'warn'],
		pending: [_('Waiting for pairing'), 'info'],
		degraded: [_('Degraded'), 'warn'],
		rejected: [_('Pairing rejected'), 'err'],
		revoking: [_('Disconnecting'), 'info'],
		off: [_('Disabled'), 'muted']
	};
	const state = pair.state === 'tcp' && !ready ? 'degraded' : String(pair.state || '').toLowerCase();
	const [label, tone] = Object.prototype.hasOwnProperty.call(labels, state)
		? labels[state] : [_('Unknown'), 'muted'];
	const reason = pair.reason === 'lease_expired' ? _('Lease expired')
		: pair.reason === 'bridge_down' ? _('Bridge down') : '';
	return mynet.badge(reason ? label + ' · ' + reason : label, tone);
}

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
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts)
		]).then(function(r) {
			return {
				utc: r[0],
				utcPairs: r[1],
				utcRelay: r[2],
				peerNames: r[3],
				cloudNodes: r[4],
				exp: r[5]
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
		const exp = data.exp && data.exp.ok ? data.exp.data || {} : {};
		const nodeIpById = mynet.observedPeerIps({}, exp);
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

		const pairData = data.utcPairs.ok && data.utcPairs.data;
		const running = !!(utcEnabled && utc.running && pairData &&
			pairData.enabled !== false && pairData.running !== false);
		const pairControls = [];
		const byId = new Map();
		let accelerated = 0;
		let fallback = 0;
		const pairRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left' }, _('Node Name')),
				E('div', { 'class': 'th left mn-col-ip' }, _('Virtual IP')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Intent')),
				E('div', { 'class': 'th left' }, _('Runtime Status')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Enabled'))
			])
		];
		if (!data.utcPairs.ok) {
			pairRows.push(mynet.emptyRow(5, mynet.formatError(data.utcPairs.error)));
		} else if (!pairs.length) {
			pairRows.push(mynet.emptyRow(5, _('No UTC peers reported.')));
		} else {
			pairs.forEach(p => {
				const pid = String(p.peer_id || p.node_id || '');
				const pname = String(nodeNameById[pid] || p.name || p.node_name || '').trim();
				const peerIp = mynet.formatIp(nodeIpById[pid] || p.overlay_ip || p.virtual_ip || p.vip || '');
				const isOn = String(p.intent || '').toLowerCase() === 'on';
				const ready = tcpReady(p, running);
				if (ready) accelerated++;
				if (p.state === 'fallback') fallback++;
				byId.set(pid, p);
				const pairChk = E('input', {
					type: 'checkbox',
					'aria-label': mynet.nodeOptionLabel(pname, pid, peerIp),
					checked: isOn ? 'checked' : null
				});
				pairControls.push({ pid: pid, pname: pname, initialOn: isOn, chk: pairChk });

				pairRows.push(E('div', { 'class': ready ? 'tr mn-row-active' : 'tr' }, [
					E('div', { 'class': 'td left' }, mynet.nodeDisplay(pname, pid, '')),
					E('div', { 'class': 'td left' }, mynet.mono(peerIp)),
					E('div', { 'class': 'td left' }, isOn ? _('Enabled') : _('Disabled')),
					E('div', { 'class': 'td left' }, pairStatus(p, ready)),
					E('div', { 'class': 'td left' }, [pairChk])
				]));
			});
		}

		// Pair requests are explicit. Limit targets to the active observer's peers
		// and keep existing intents on their current controls.
		const snapshot = mynet.tunnelSnapshot({}, exp, {});
		const available = new Map();
		const retries = [];
		const additions = [];
		const observed = snapshot.node.peers;
		if (pairData && snapshot.active && Array.isArray(observed) && !mynet.sessionExpired(exp.wizard, data.cloudNodes)) {
			for (const p of observed) {
				const pid = String(p && p.node_id || '');
				if (!/^[1-9]\d*$/.test(pid) || p.is_self || pid === snapshot.active || available.has(pid) ||
					(p.local_node_id && String(p.local_node_id) !== snapshot.active))
					continue;
				const pair = byId.get(pid);
				if (pair && (pair.intent !== 'on' || !['fallback', 'degraded', 'rejected'].includes(pair.state)))
					continue;
				const text = mynet.nodeOptionLabel(nodeNameById[pid] || _('Peer'), pid, nodeIpById[pid]);
				const label = (pair ? _('Retry pairing') : _('Add UTC peer')) + ' · ' + text;
				available.set(pid, label);
				const group = pair ? retries : additions;
				group.push(E('option', { value: pid }, [label]));
			}
		}
		const targetSelect = E('select', {
			'class': 'cbi-input-select', id: 'mn-utc-peer'
		}, [E('option', { value: '' }, _('Select a peer to add or retry'))].concat(retries, additions));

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
				relayOk ? mynet.badge(relayEnabled ? _('Enabled') : _('Disabled'), relayEnabled ? 'ok' : 'muted') : mynet.badge(_('Unavailable'), 'warn'),
				relayRunning ? mynet.badge(_('Running'), 'ok') : ''
			])],
			[_('Relay Endpoint'), mynet.mono(relayEndpoint)]
		];
		if (relay.last_error)
			relayRows.push([_('Last Error'), E('span', { 'class': 'mn-err-text' }, [String(relay.last_error)])]);

		const utcDetailsBlock = E('div', { style: utcEnabled ? '' : 'display:none;' }, [
			E('div', { 'class': 'mn-gap-top' }, [mynet.tableWrap(pairRows)]),
			available.size ? E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for': 'mn-utc-peer' }, _('Pair a peer')),
				E('div', { 'class': 'cbi-value-field' }, [
					targetSelect,
					E('div', { 'class': 'cbi-value-description mn-field-desc' },
						_('Saving submits a pairing request. TCP acceleration requires a valid lease and a working bridge.'))
				])
			]) : '',
			mynet.groupTitle(_('Share My UTC Acceleration (Relay Edge)')),
			E('div', { 'class': 'cbi-section-descr' }, _('Share idle bandwidth as a personal UTC Data Relay Edge (isolated from Proxy Exit).')),
			!relayOk ? mynet.daemonAlert(data.utcRelay.error) : '',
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

		const fields = [utcEnableChk, targetSelect, relayEnableChk, relayPortInput, relayBwInput,
			relayMaxPairsInput, relayExtPortInput].concat(pairControls.map(item => item.chk));
		const snapshotForm = () => JSON.stringify(fields.map(el => el.type !== 'checkbox' ? el.value : el.checked));
		const original = snapshotForm();
		let saving = false;
		const reload = E('button', {
			type: 'button', 'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function() {
				if (saving) return;
				if (snapshotForm() === original)
					return this.refresh({ force: true });
				return mynet.confirmAction(_('Refresh'), _('Discard unsaved changes and reload?'), _('Refresh'))
					.then(ok => ok && !saving ? this.refresh({ force: true }) : null);
			})
		}, _('Refresh'));

		const utcSaveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				if (saving) return;
				const target = utcEnableChk.checked && targetSelect.value;
				const nextUtcEnabled = !!utcEnableChk.checked;
				const tasks = [];
				if (nextUtcEnabled !== utcEnabled)
					tasks.push(() => mynet.utcAccelSet(nextUtcEnabled));
				if (nextUtcEnabled) {
					if (target) {
						if (!available.has(target) || pairControls.some(item => item.pid === target && !item.chk.checked)) {
							mynet.notify(_('Cannot retry a peer selected for disconnection.'), 'warning');
							return;
						}
						tasks.push(() => mynet.utcPairSet(target, 'on'));
					}
					pairControls.forEach(item => {
						const nextOn = !!item.chk.checked;
						if (nextOn !== item.initialOn)
							tasks.push(() => mynet.utcPairSet(item.pid, nextOn ? 'on' : 'off'));
					});
					if (relayOk) {
						const nextRelayEnabled = !!relayEnableChk.checked;
						if (nextRelayEnabled) {
							const curPort = (relayPortInput.value || '').trim();
							const curBw = (relayBwInput.value || '').trim();
							const curMaxPairs = (relayMaxPairsInput.value || '').trim();
							const curExtPort = (relayExtPortInput.value || '').trim();
							// The local API treats omitted fields and zero as "leave unchanged".
							const fields = [
								[relayPortInput, curPort, initRelayPort, 65535],
								[relayBwInput, curBw, initRelayBw, 10000],
								[relayMaxPairsInput, curMaxPairs, initRelayMaxPairs, 1000],
								[relayExtPortInput, curExtPort, initRelayExtPort, 65535]
							];
							const invalid = fields.find(([el, value, initial, max]) =>
								(el.validity && el.validity.badInput) ||
								(value !== initial && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max)));
							if (invalid) {
								invalid[0].focus();
								mynet.notify(_('Enter a positive whole number within the field limit. Zero or blank cannot clear a saved value.'), 'warning');
								return;
							}
							if (curPort !== initRelayPort || curBw !== initRelayBw || curMaxPairs !== initRelayMaxPairs || curExtPort !== initRelayExtPort) {
								tasks.push(() => mynet.utcRelayConfig({
									listen_port: curPort,
									bandwidth_mbps: curBw,
									max_pairs: curMaxPairs,
									ipv4_external_port: curExtPort
								}));
							}
						}
						if (nextRelayEnabled !== relayEnabled)
							tasks.push(() => mynet.utcRelayToggle(nextRelayEnabled));
					}
				}
				if (!tasks.length) {
					mynet.notify(_('No changes to save.'), 'info');
					return;
				}
				const btn = ev.currentTarget;
				const consent = target ? mynet.confirmAction(_('Pair a peer'), available.get(target) + '\n' +
					_('Submit this UTC pairing request and save the current changes?'), _('Save & Apply')) : Promise.resolve(true);
				return consent.then(ok => {
					if (!ok || saving) return;
					saving = true;
					let completed = 0;
					return mynet.withBusy(btn, () =>
						tasks.reduce((p, fn) => p.then(fn).then(() => { completed++; }), Promise.resolve()).then(() => {
							mynet.notify(_('UTC settings saved. Check the runtime status for each peer.'), 'info');
							return this.refresh({ force: true });
						}).catch(err => {
							if (completed) {
								mynet.notify(_('Some changes were saved. Reloading the current settings. ') + mynet.formatError(err), 'warning');
								return this.refresh({ force: true });
							}
							mynet.notify(mynet.formatError(err), 'error');
						})
					).finally(() => { saving = false; });
				});
			})
		}, _('Save & Apply'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				E('div', { 'class': 'mn-toolbar' }, [
					E('div', { 'class': 'mn-inline' }, pairData ? [
						mynet.badge(_('TCP accelerated') + ' ' + accelerated, accelerated ? 'ok' : 'muted'),
						mynet.badge(_('UDP fallback') + ' ' + fallback, fallback ? 'warn' : 'muted')
					] : [mynet.badge(_('Unavailable'), 'warn')]), reload
				]),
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
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet UTC Acceleration')),
			E('div', { 'class': 'cbi-map-descr' }, _('Configure global UTC TCP acceleration, per-peer acceleration intents, and personal UTC Relay Edge bandwidth sharing.')),
			this._container
		]);
	}
});
