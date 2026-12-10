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
		const peerMap = data.peerNames.ok ? (data.peerNames.data || {}) : {};

		const nodeNameById = Object.assign({}, peerMap);
		const nodeIpById = {};
		nodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nname = String(n.node_name || n.name || n.hostname || '').trim();
			const nip = String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '').split('/')[0].trim();
			if (nid && nname)
				nodeNameById[nid] = nname;
			if (nid && nip)
				nodeIpById[nid] = nip;
		});

		const activeNodeId = String(id.node_id || nodeSt.node_id || '');
		const activeNodeName = String(id.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '');
		const activeNodeIp = String(nodeSt.overlay_ip || rt.virtual_ip || (activeNodeId && nodeIpById[activeNodeId]) || '').split('/')[0].trim();

		// Tab 1: Active Node Identity & Config Sync
		const prepareBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.prepare().then(() => {
					mynet.notify(_('Configuration bundle synced.'), 'info');
					return this.refresh({ force: true });
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Sync Config Bundle'));

		const identityPanel = [
			mynet.kvTable([
				[_('Active Node'), mynet.nodeDisplay(activeNodeName, activeNodeId, activeNodeIp)],
				[_('Tenant'), id.tenant_name || id.tenant_id || '—'],
				[_('VPN Type'), id.driver || id.vpn_type || rt.vpn_type || '—'],
				[_('Virtual IP'), activeNodeIp || '—'],
				[_('Interface'), nodeSt.tun_iface || rt.interface || '—'],
				[_('MTU'), nodeSt.mtu ? String(nodeSt.mtu) : '—']
			]),
			E('div', { style: 'margin-top:10px;' }, [prepareBtn])
		];

		// Tab 2: Nodes list + switch
		const nodeRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th' }, _('Node')),
				E('div', { 'class': 'th' }, _('Action'))
			])
		];
		if (!nodes.length) {
			nodeRows.push(E('div', { 'class': 'tr' }, [
				E('div', { 'class': 'td', style: 'padding:10px;' }, _('No nodes available.'))
			]));
		} else {
			nodes.forEach(n => {
				const nid = String(n.node_id || n.id || '');
				const nname = String(n.node_name || n.name || n.hostname || peerMap[nid] || '').trim();
				const nip = String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '').split('/')[0].trim();
				const isCurrent = nid && nid === String(activeNodeId || '');
				const targetTenant = String(n.tenant_id || n.zone_id || id.tenant_id || '');
				const targetVpn = String(n.vpn_type || n.driver || id.driver || 'gnb');
				const switchBtn = E('button', {
					'class': isCurrent ? 'btn cbi-button cbi-button-neutral' : 'btn cbi-button cbi-button-action',
					disabled: isCurrent,
					click: ui.createHandlerFn(this, function(ev) {
						const btn = ev.currentTarget;
						btn.disabled = true;
						const req = targetTenant
							? mynet.active({ tenant: targetTenant, node: nid, setup_only: false, vpn_type: targetVpn })
							: mynet.switchNode(nid);
						return req.then(() => {
							mynet.notify(_('Switched active node to ') + (nname || nid), 'info');
							return this.refresh({ force: true });
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}).finally(() => { btn.disabled = false; });
					})
				}, isCurrent ? _('Active') : _('Switch'));

				nodeRows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td' }, mynet.nodeDisplay(nname, nid, nip)),
					E('div', { 'class': 'td' }, [switchBtn])
				]));
			});
		}
		const nodesPanel = [E('div', { 'class': 'table' }, nodeRows)];

		// Tab 3: Key management (write-only for private key; never echoed back)
		const pubInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: _('Optional public key hex') });
		const privInput = E('input', { type: 'password', 'class': 'cbi-input-password', placeholder: _('Optional private key hex (write-only)') });

		const genKeyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.keys({
					generate: true,
					node_id: activeNodeId,
					vpn_type: id.driver || id.vpn_type || 'gnb'
				}).then(() => {
					mynet.notify(_('New keypair generated and saved.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Generate Keypair'));

		const saveKeyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			style: 'margin-left:8px;',
			click: ui.createHandlerFn(this, function(ev) {
				const priv = (privInput.value || '').trim();
				const pub = (pubInput.value || '').trim();
				if (!priv && !pub) {
					mynet.notify(_('Provide a private or public key hex to import.'), 'warning');
					return;
				}
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.keys({
					generate: false,
					private_hex: priv,
					public_hex: pub,
					node_id: activeNodeId,
					vpn_type: id.driver || id.vpn_type || 'gnb'
				}).then(() => {
					privInput.value = '';
					pubInput.value = '';
					mynet.notify(_('Keys imported successfully.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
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
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, ''),
				E('div', { 'class': 'cbi-value-field' }, [genKeyBtn, saveKeyBtn])
			])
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
