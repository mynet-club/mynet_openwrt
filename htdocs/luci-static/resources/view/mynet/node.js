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
			mynet.safe(mynet.raw.identity),
			mynet.safe(mynet.raw.runtime),
			mynet.safe(mynet.raw.experienceState),
			mynet.safe(mynet.raw.nodes),
			mynet.safe(mynet.raw.peerNames)
		]).then(function(r) {
			return { identity: r[0], runtime: r[1], exp: r[2], nodes: r[3], peerNames: r[4] };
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
		if (!data.identity.ok && !data.nodes.ok)
			return mynet.daemonAlert(data.identity.error || data.nodes.error);

		const id = data.identity.ok ? (data.identity.data || {}) : {};
		const rt = data.runtime.ok ? (data.runtime.data || {}) : {};
		const nodeSt = (data.exp && data.exp.ok && data.exp.data && data.exp.data.node) || {};
		const nodes = data.nodes.ok ? (Array.isArray(data.nodes.data) ? data.nodes.data : (data.nodes.data && data.nodes.data.nodes) || []) : [];
		const peerMap = data.peerNames.ok ? (data.peerNames.data || {}) : {};
		const blocks = [];

		// 1. Identity & Config Sync
		const prepareBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.prepare().then(() => {
					mynet.notify(_('Configuration bundle synced.'), 'info');
					return this.refresh();
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Sync Config Bundle'));

		blocks.push(mynet.section(_('Active Node Identity'), [
			mynet.kvTable([
				[_('Node ID'), id.node_id || nodeSt.node_id || '—'],
				[_('Tenant'), id.tenant_name || id.tenant_id || '—'],
				[_('VPN Type'), id.driver || id.vpn_type || rt.vpn_type || '—'],
				[_('Virtual IP'), nodeSt.overlay_ip || rt.virtual_ip || '—'],
				[_('Interface'), nodeSt.tun_iface || rt.interface || '—'],
				[_('MTU'), nodeSt.mtu ? String(nodeSt.mtu) : '—']
			]),
			E('div', { style: 'margin-top:10px;' }, [prepareBtn])
		]));

		// 2. Nodes list + switch
		const nodeRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th' }, _('Node ID')),
				E('div', { 'class': 'th' }, _('Name')),
				E('div', { 'class': 'th' }, _('Virtual IP')),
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
				const isCurrent = nid && nid === String(id.node_id || '');
				const switchBtn = E('button', {
					'class': isCurrent ? 'btn cbi-button cbi-button-neutral' : 'btn cbi-button cbi-button-action',
					disabled: isCurrent,
					click: ui.createHandlerFn(this, function(ev) {
						const btn = ev.currentTarget;
						btn.disabled = true;
						return mynet.switchNode(nid).then(() => {
							mynet.notify(_('Switched active node to ') + nid, 'info');
							return this.refresh();
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}).finally(() => { btn.disabled = false; });
					})
				}, isCurrent ? _('Active') : _('Switch'));

				nodeRows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td' }, nid || '—'),
					E('div', { 'class': 'td' }, String(n.name || n.node_name || peerMap[nid] || '—')),
					E('div', { 'class': 'td' }, String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || '—')),
					E('div', { 'class': 'td' }, [switchBtn])
				]));
			});
		}
		blocks.push(mynet.section(_('Nodes'), E('div', { 'class': 'table' }, nodeRows)));

		// 3. Key management (write-only for private key; never echoed back)
		const pubInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: _('Optional public key hex') });
		const privInput = E('input', { type: 'password', 'class': 'cbi-input-password', placeholder: _('Optional private key hex (write-only)') });

		const genKeyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.keys({
					generate: true,
					node_id: id.node_id || '',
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
					node_id: id.node_id || '',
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

		blocks.push(mynet.section(_('Node Keys'), [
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
		]));

		return E('div', {}, blocks);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Node')),
			E('div', { 'class': 'cbi-map-descr' }, _('Inspect node identity, switch nodes, sync configuration bundles, and manage node keys.')),
			this._container
		]);
	}
});
