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
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
		]).then(function(r) {
			return { identity: r[0], exp: r[1], nodes: r[2], peerNames: r[3] };
		});
	},

	load: function() {
		return this.fetchAll();
	},

	refresh: function(opts) {
		if (!this._container)
			return Promise.resolve();
		const request = this._refreshRequest = this.fetchAll(opts);
		return request.then(data => {
			if (request !== this._refreshRequest)
				return;
			dom.content(this._container, this.buildContent(data));
		});
	},

	buildContent: function(data) {
		const id = data.identity.ok ? (data.identity.data || {}) : {};
		const exp = data.exp && data.exp.ok ? data.exp.data || {} : {};
		const snapshot = mynet.tunnelSnapshot(id, exp, {});
		const nodeSt = snapshot.node;
		const activeNodeId = snapshot.active;
		const cloud = data.nodes.ok && data.nodes.data;
		const inventory = Array.isArray(cloud) ? cloud : cloud && cloud.nodes;
		const cloudAvailable = Array.isArray(inventory) && !cloud.error;
		const peers = (Array.isArray(nodeSt.peers) ? nodeSt.peers : []).filter(peer =>
			peer && peer.node_id && (!peer.local_node_id || String(peer.local_node_id) === activeNodeId));
		const cloudRows = cloudAvailable ? inventory.filter(Boolean) : [];
		const cloudIds = new Set(cloudRows.map(n => String(n.node_id || n.id || '')));
		// Routes may include peers outside the account's inventory. Never offer
		// an activation action for those observations, even if both lists exist.
		const observed = peers.filter(p => !cloudIds.has(String(p.node_id))).map(p => ({
			node_id: p.node_id, overlay_ip: p.overlay
		}));
		const nodes = cloudRows.concat(observed);
		const localOnly = new Set(observed);
		const onlineCount = cloudRows.filter(n =>
			(n.device_status || (n.device_presence && n.device_presence.device_status)) === 'online').length;
		const isActive = n => String(n.node_id || n.id || '') === activeNodeId;
		nodes.sort((a, b) => Number(isActive(b)) - Number(isActive(a)));
		const peerMap = mynet.extractPeerNames(data.peerNames);

		const nodeNameById = Object.assign({}, peerMap);
		const nodeIpById = {};
		nodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nname = String(n.node_name || n.name || n.hostname || '').trim();
			const nip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
			if (nid && nname)
				nodeNameById[nid] = nname;
			if (nid && nip)
				nodeIpById[nid] = nip;
		});

		const activeNodeName = String(id.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '');
		const activeNodeIp = mynet.formatIp(nodeSt.overlay_ip || (activeNodeId && nodeIpById[activeNodeId]) || '');

		// Tab 1: Active Node Identity & Config Sync
		const canEdit = !!(data.identity.ok && id.node_id && !snapshot.mismatch && ['gnb', 'wireguard'].includes(snapshot.driver));
		const expired = mynet.sessionExpired(exp.wizard, data.nodes);
		const prepareBtn = E('button', {
			disabled: canEdit && !expired ? null : 'disabled',
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				return mynet.withBusy(ev.currentTarget, () => mynet.prepare().then(() => {
					mynet.notify(_('Configuration bundle synced.'), 'info');
					return this.refresh({ force: true });
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}));
			})
		}, _('Sync Config Bundle'));

		const wizardLink = E('a', {
			'class': 'btn cbi-button cbi-button-neutral',
			href: L.url('admin', 'services', 'mynet', 'wizard')
		}, _('Open Setup Wizard'));

		const identityPanel = [
			!data.identity.ok ? mynet.daemonAlert(data.identity.error)
				: snapshot.mismatch ? E('div', { 'class': 'alert-message warning' }, _('The running node differs from the active profile. Refresh before making changes.')) : '',
			mynet.kvTable([
				[_('Active Node'), mynet.nodeDisplay(activeNodeName, activeNodeId, '')],
				[_('Tenant'), id.tenant_name || id.tenant_id || '—'],
				[_('VPN Type'), mynet.mono(snapshot.driver)],
				[_('Virtual IP'), mynet.mono(activeNodeIp)],
				[_('Interface'), mynet.mono(nodeSt.tun_iface)],
				[_('MTU'), mynet.mono(nodeSt.mtu ? String(nodeSt.mtu) : '')]
			]),
			expired ? E('div', { 'class': 'mn-selection-hint', role: 'status' }, _('Your account session expired. Sign in again without removing the current node binding.')) : '',
			mynet.actionBar([prepareBtn, wizardLink], true)
		];

		// Tab 2: Nodes list + switch (name & IP separated into left-aligned columns)
		const links = new Map();
		for (const peer of peers) {
			const link = peer.connection_status || peer.link;
			links.set(String(peer.node_id), peer.transport === 'utc_tcp' && (link === 'direct' || link === 'relay') ? 'utc_tcp' : link);
		}
		const searchable = [];
		const headers = [
			E('div', { 'class': 'th left' }, _('Node Name')),
			E('div', { 'class': 'th left mn-col-ip' }, _('Virtual IP')),
			E('div', { 'class': 'th left' }, _('Connection'))
		];
		// Device presence and switching require inventory. Avoid two empty
		// columns (or two extra rows per card on mobile) in local-only mode.
		if (cloudAvailable) {
			headers.push(E('div', { 'class': 'th left' }, _('Device status')),
				E('div', { 'class': 'th left mn-col-md' }, _('Action')));
		}
		const nodeRows = [E('div', { 'class': 'tr table-titles' }, headers)];
		if (!nodes.length) {
			nodeRows.push(mynet.emptyRow(headers.length, cloudAvailable ? _('No nodes available.') : _('Unavailable')));
		} else {
			nodes.forEach(n => {
				const nid = String(n.node_id || n.id || '');
				const nname = String(n.node_name || n.name || n.hostname || (nid === activeNodeId && activeNodeName) || peerMap[nid] || '').trim();
				const nip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
				const isCurrent = nid && nid === String(activeNodeId || '');
				const link = links.get(nid);
				const observedOnly = localOnly.has(n);
				const connection = isCurrent
					? mynet.badge(_('Local'), 'muted')
					: link === 'utc_tcp' ? mynet.badge(_('UTC · TCP'), 'ok')
					: link === 'direct'
						? mynet.badge(_('Direct'), 'ok')
						: link === 'relay'
							? mynet.badge(_('Relay'), 'info')
							: link === 'connecting'
								? mynet.badge(_('Connecting'), 'warn')
								: link === 'disconnected'
									? mynet.badge(_('Disconnected'), 'muted')
									: mynet.badge(_('Connection unconfirmed'), 'warn');
				const cells = [
					E('div', { 'class': 'td left' }, mynet.nodeDisplay(nname || (observedOnly && !isCurrent ? _('Peer') : ''), nid, '')),
					E('div', { 'class': 'td left' }, mynet.mono(nip)),
					E('div', { 'class': 'td left' }, connection)
				];
				const addRow = () => {
					const row = E('div', { 'class': isCurrent ? 'tr mn-row-active' : 'tr' }, cells);
					nodeRows.push(row);
					searchable.push({ row, observedOnly, text: [nname, nid, nip].join(' ').toLowerCase() });
				};
				if (!cloudAvailable)
					return addRow();

				if (observedOnly) {
					cells.push(E('div', { 'class': 'td left' }, mynet.badge(_('Local observation'), 'muted')),
						E('div', { 'class': 'td left' }, '—'));
					return addRow();
				}
				const presence = n.device_status || (n.device_presence && n.device_presence.device_status);
				const device = presence === 'online' ? mynet.badge(_('Online'), 'ok')
					: presence === 'offline' ? mynet.badge(_('Offline'), 'muted')
					: mynet.badge(presence === 'unmanaged' ? _('Unmanaged') : _('Unknown'), 'muted');
				const targetTenant = String(n.tenant_id || n.zone_id || id.tenant_id || '');
				const drivers = mynet.nodeDrivers(n);
				const targetVpn = drivers.includes(snapshot.driver) ? snapshot.driver : drivers[0];
				const canSwitch = !expired && data.identity.ok && !snapshot.mismatch && nid && targetTenant && targetVpn && !isCurrent;
				const switchBtn = E('button', {
					'class': isCurrent ? 'btn cbi-button cbi-button-neutral mn-btn-sm' : 'btn cbi-button cbi-button-action mn-btn-sm',
					disabled: canSwitch ? null : 'disabled',
					click: ui.createHandlerFn(this, function(ev) {
						if (!canSwitch || this._switching)
							return;
						const btn = ev.currentTarget;
						return mynet.confirmAction(
							_('Switch Active Node'),
							_('Switching to node ') + mynet.nodeOptionLabel(nname, nid, nip) +
								' (' + (targetVpn === 'gnb' ? 'GNB' : 'WireGuard') + ')' + _(' will update active configuration and reconnect the VPN tunnel. Continue?'),
							_('Switch Node'),
							'action'
						).then(ok => {
							if (!ok || this._switching)
								return null;
							this._switching = true;
							return mynet.withBusy(btn, () => {
								return mynet.active({ tenant: targetTenant, node: nid, setup_only: false, vpn_type: targetVpn, connect: true }).then(() => {
									mynet.notify(_('Switched active node to ') + (nname || nid), 'info');
									return this.refresh({ force: true });
								}).catch(err => {
									mynet.notify(mynet.formatError(err), 'error');
								});
							}).finally(() => { this._switching = false; });
						});
					})
				}, isCurrent ? _('Active') : _('Switch Node'));

				cells.push(E('div', { 'class': 'td left' }, device), E('div', { 'class': 'td left' }, [switchBtn]));
				addRow();
			});
		}
		const nodesPanel = [];
		if (searchable.length && (searchable.length > 6 || this._nodeQuery || (cloudAvailable && observed.length))) {
			const empty = mynet.emptyRow(headers.length, _('No matching nodes.'));
			nodeRows.push(empty);
			const search = mynet.rowFilter(searchable, empty, _('Search name, ID or virtual IP'),
				this._nodeQuery, value => { this._nodeQuery = value; },
				item => !cloudAvailable || !item.observedOnly || this._showLocalPeers);
			const tools = [search.element];
			if (cloudAvailable && observed.length) {
				tools.push(E('label', { 'class': 'mn-check-label' }, [
					E('input', { type: 'checkbox', id: 'mn-show-local',
						checked: this._showLocalPeers ? 'checked' : null,
						change: ev => { this._showLocalPeers = ev.currentTarget.checked; search.update(); }
					}),
					E('span', {}, [_('Include locally observed peers') + ' (' + observed.length + ')'])
				]));
			}
			if (cloudAvailable) {
				nodesPanel.push(E('div', { 'class': 'mn-toolbar' }, [
					E('div', { 'class': 'mn-inline' }, [
						mynet.badge(_('Cloud nodes') + ' ' + cloudRows.length, 'info'),
						mynet.badge(_('Online') + ' ' + onlineCount, 'muted')
					]),
					E('span', { 'class': 'mn-muted' }, _('Connection is observed locally. Device status comes from the cloud.'))
				]));
			}
			nodesPanel.push(E('div', { 'class': 'mn-toolbar' }, tools));
		}
		nodesPanel.push(mynet.tableWrap(nodeRows));
		if (!cloudAvailable) {
			nodesPanel.unshift(E('div', { 'class': 'mn-selection-hint mn-inline', role: 'status' }, [
				E('span', {}, [expired ? _('Your session expired. Showing locally observed peers only.') :
					_('Cloud devices are unavailable. Showing locally observed peers only.')]),
				expired ? E('a', { 'class': 'btn cbi-button cbi-button-action', href: L.url('admin', 'services', 'mynet', 'wizard') }, _('Sign In')) : ''
			]));
		}
		if (data.exp && !data.exp.ok)
			nodesPanel.unshift(mynet.daemonAlert(data.exp.error));
		if (snapshot.mismatch)
			nodesPanel.unshift(E('div', { 'class': 'alert-message warning' }, _('The running node differs from the active profile. Refresh before making changes.')));

		// Tab 3: Key management (write-only for private key; never echoed back)
		const pubInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: _('Optional public key hex') });
		const privInput = E('input', { type: 'password', autocomplete: 'new-password', 'class': 'cbi-input-password', placeholder: _('Private key hex (required for import)') });

		const genKeyBtn = E('button', {
			disabled: canEdit ? null : 'disabled',
			'class': 'btn cbi-button cbi-button-reset',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Generate New Keypair'),
					_('Generating a new keypair will replace the current private key and require peers to sync the new public key. Continue?'),
					_('Generate Keypair'),
					'danger'
				).then(ok => {
					if (!ok || !canEdit || this._switching)
						return null;
					return mynet.withBusy(btn, () => mynet.keys({
						generate: true,
						node_id: activeNodeId,
						vpn_type: snapshot.driver
					}).then(() => {
						mynet.notify(_('New keypair generated and saved.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}));
				});
			})
		}, _('Generate Keypair'));

		const saveKeyBtn = E('button', {
			disabled: canEdit ? null : 'disabled',
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				if (!canEdit || this._switching)
					return;
				const priv = (privInput.value || '').trim();
				const pub = (pubInput.value || '').trim();
				if (!priv) {
					mynet.notify(_('Enter the private key to import. The public key is optional.'), 'warning');
					return;
				}
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Import Node Keys'),
					_('Importing keys will overwrite the current node keypair and may interrupt tunnel connections until peers sync. Continue?'),
					_('Import Keys'),
					'danger'
				).then(ok => {
					if (!ok || !canEdit || this._switching)
						return null;
					return mynet.withBusy(btn, () => mynet.keys({
						generate: false,
						private_hex: priv,
						public_hex: pub,
						node_id: activeNodeId,
						vpn_type: snapshot.driver
					}).then(() => {
						privInput.value = '';
						pubInput.value = '';
						mynet.notify(_('Keys imported successfully.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}));
				});
			})
		}, _('Import Keys'));

		const keysPanel = [
			canEdit ? mynet.nodeDisplay(activeNodeName, activeNodeId, activeNodeIp)
				: E('div', { 'class': 'alert-message warning' }, _('Confirm the active node before changing keys.')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Public Key Hex')),
				E('div', { 'class': 'cbi-value-field' }, [pubInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Private Key Hex')),
				E('div', { 'class': 'cbi-value-field' }, [privInput])
			]),
			mynet.actionBar([saveKeyBtn, genKeyBtn], true)
		];

		return mynet.tabs([
			{ key: 'identity', label: _('Active Node Identity'), content: identityPanel },
			{ key: 'nodes', label: _('Nodes'), content: nodesPanel },
			{ key: 'keys', label: _('Node Keys'), content: keysPanel }
		], this._activeTab || 'identity', key => { this._activeTab = key; });
	},

	render: function(data) {
		this._activeTab = 'identity';
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Node')),
			E('div', { 'class': 'cbi-map-descr' }, _('Inspect node identity, switch nodes, sync configuration bundles, and manage node keys.')),
			E('div', { 'class': 'mn-page-toolbar' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					click: ui.createHandlerFn(this, function(ev) {
						return mynet.withBusy(ev.currentTarget, () => this.refresh({ force: true }));
					})
				}, _('Refresh'))
			]),
			this._container
		]);
	}
});
