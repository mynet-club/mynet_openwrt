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
			mynet.cachedSafe('runtime', mynet.raw.runtime, 15000, opts),
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
		]).then(function(r) {
			return { identity: r[0], runtime: r[1], exp: r[2], nodes: r[3], peerNames: r[4] };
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
		if (!data.identity.ok && !data.nodes.ok)
			return mynet.daemonAlert(data.identity.error || data.nodes.error);

		const id = data.identity.ok ? (data.identity.data || {}) : {};
		const rt = data.runtime.ok ? (data.runtime.data || {}) : {};
		const nodeSt = (data.exp && data.exp.ok && data.exp.data && data.exp.data.node) || {};
		const nodes = data.nodes.ok ? (Array.isArray(data.nodes.data) ? data.nodes.data : (data.nodes.data && data.nodes.data.nodes) || []) : [];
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

		const activeNodeId = String(id.node_id || nodeSt.node_id || '');
		const activeNodeName = String(id.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '');
		const activeNodeIp = mynet.formatIp(nodeSt.overlay_ip || rt.virtual_ip || (activeNodeId && nodeIpById[activeNodeId]) || '');

		// Tab 1: Active Node Identity & Config Sync
		const prepareBtn = E('button', {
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
			mynet.kvTable([
				[_('Active Node'), mynet.nodeDisplay(activeNodeName, activeNodeId, '')],
				[_('Tenant'), id.tenant_name || id.tenant_id || '—'],
				[_('VPN Type'), mynet.mono(id.driver || id.vpn_type || rt.vpn_type)],
				[_('Virtual IP'), mynet.mono(activeNodeIp)],
				[_('Interface'), mynet.mono(nodeSt.tun_iface || rt.interface)],
				[_('MTU'), mynet.mono(nodeSt.mtu ? String(nodeSt.mtu) : '')]
			]),
			mynet.actionBar([prepareBtn, wizardLink], true)
		];

		// Tab 2: Nodes list + switch (name & IP separated into left-aligned columns)
		const links = new Map();
		for (const peer of Array.isArray(nodeSt.peers) ? nodeSt.peers : []) {
			if (peer.node_id)
				links.set(String(peer.node_id), peer.connection_status || peer.link);
		}
		const nodeRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left' }, _('Node Name')),
				E('div', { 'class': 'th left mn-col-ip' }, _('Virtual IP')),
				E('div', { 'class': 'th left' }, _('Connection')),
				E('div', { 'class': 'th left mn-col-md' }, _('Action'))
			])
		];
		if (!nodes.length) {
			nodeRows.push(mynet.emptyRow(4, _('No nodes available.')));
		} else {
			nodes.forEach(n => {
				const nid = String(n.node_id || n.id || '');
				const nname = String(n.node_name || n.name || n.hostname || peerMap[nid] || '').trim();
				const nip = mynet.formatIp(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '');
				const isCurrent = nid && nid === String(activeNodeId || '');
				const link = links.get(nid);
				const connection = isCurrent
					? mynet.badge(_('Local'), 'muted')
					: link === 'direct'
						? mynet.badge(_('Direct'), 'ok')
						: link === 'relay'
							? mynet.badge(_('Relay'), 'info')
							: link === 'connecting'
								? mynet.badge(_('Connecting'), 'warn')
								: link === 'disconnected'
									? mynet.badge(_('Disconnected'), 'muted')
									: mynet.badge(_('Connection unconfirmed'), 'warn');
				const targetTenant = String(n.tenant_id || n.zone_id || id.tenant_id || '');
				const targetVpn = String(n.vpn_type || n.driver || id.driver || 'gnb');
				const switchBtn = E('button', {
					'class': isCurrent ? 'btn cbi-button cbi-button-neutral mn-btn-sm' : 'btn cbi-button cbi-button-action mn-btn-sm',
					disabled: isCurrent ? 'disabled' : null,
					click: ui.createHandlerFn(this, function(ev) {
						const btn = ev.currentTarget;
						return mynet.confirmAction(
							_('Switch Active Node'),
							_('Switching to node ') + (nname || nid) + _(' will update active configuration and reconnect the VPN tunnel. Continue?'),
							_('Switch Node'),
							'action'
						).then(ok => {
							if (!ok)
								return null;
							return mynet.withBusy(btn, () => {
								const req = targetTenant
									? mynet.active({ tenant: targetTenant, node: nid, setup_only: false, vpn_type: targetVpn })
									: mynet.switchNode(nid);
								return req.then(() => {
									mynet.notify(_('Switched active node to ') + (nname || nid), 'info');
									return this.refresh({ force: true });
								}).catch(err => {
									mynet.notify(mynet.formatError(err), 'error');
								});
							});
						});
					})
				}, isCurrent ? _('Active') : _('Switch Node'));

				nodeRows.push(E('div', { 'class': isCurrent ? 'tr mn-row-active' : 'tr' }, [
					E('div', { 'class': 'td left' }, mynet.nodeDisplay(nname, nid, '')),
					E('div', { 'class': 'td left' }, mynet.mono(nip)),
					E('div', { 'class': 'td left' }, connection),
					E('div', { 'class': 'td left' }, [switchBtn])
				]));
			});
		}
		const nodesPanel = [mynet.tableWrap(nodeRows)];

		// Tab 3: Key management (write-only for private key; never echoed back)
		const pubInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: _('Optional public key hex') });
		const privInput = E('input', { type: 'password', 'class': 'cbi-input-password', placeholder: _('Optional private key hex (write-only)') });

		const genKeyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Generate New Keypair'),
					_('Generating a new keypair will replace the current private key and require peers to sync the new public key. Continue?'),
					_('Generate Keypair'),
					'danger'
				).then(ok => {
					if (!ok)
						return null;
					return mynet.withBusy(btn, () => mynet.keys({
						generate: true,
						node_id: activeNodeId,
						vpn_type: id.driver || id.vpn_type || 'gnb'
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
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				const priv = (privInput.value || '').trim();
				const pub = (pubInput.value || '').trim();
				if (!priv && !pub) {
					mynet.notify(_('Provide a private or public key hex to import.'), 'warning');
					return;
				}
				const btn = ev.currentTarget;
				return mynet.confirmAction(
					_('Import Node Keys'),
					_('Importing keys will overwrite the current node keypair and may interrupt tunnel connections until peers sync. Continue?'),
					_('Import Keys'),
					'danger'
				).then(ok => {
					if (!ok)
						return null;
					return mynet.withBusy(btn, () => mynet.keys({
						generate: false,
						private_hex: priv,
						public_hex: pub,
						node_id: activeNodeId,
						vpn_type: id.driver || id.vpn_type || 'gnb'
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
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Node')),
			E('div', { 'class': 'cbi-map-descr' }, _('Inspect node identity, switch nodes, sync configuration bundles, and manage node keys.')),
			this._container
		]);
	}
});
