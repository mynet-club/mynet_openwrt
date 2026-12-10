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
			mynet.safe(mynet.raw.wizardState),
			mynet.safe(mynet.raw.tenants),
			mynet.safe(mynet.raw.cloudNodes),
			mynet.safe(mynet.raw.identity),
			mynet.safe(mynet.raw.peerNames)
		]).then(function(r) {
			return { wizard: r[0], tenants: r[1], nodes: r[2], identity: r[3], peerNames: r[4] };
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
		if (!data.wizard.ok)
			return mynet.daemonAlert(data.wizard.error);

		const wiz = data.wizard.data || {};
		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const peerMap = data.peerNames && data.peerNames.ok ? (data.peerNames.data || {}) : {};
		const tenants = data.tenants.ok ? (Array.isArray(data.tenants.data) ? data.tenants.data : (data.tenants.data && data.tenants.data.tenants) || []) : [];
		const nodes = data.nodes.ok ? (Array.isArray(data.nodes.data) ? data.nodes.data : (data.nodes.data && data.nodes.data.nodes) || []) : [];

		const nodeNameById = Object.assign({}, peerMap);
		nodes.forEach(n => {
			const nid = String(n.node_id || n.id || '');
			const nname = String(n.node_name || n.name || n.hostname || '').trim();
			if (nid && nname)
				nodeNameById[nid] = nname;
		});

		const activeNodeId = id.node_id || wiz.node_id || '';
		const activeNodeName = id.node_name || wiz.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '';

		// Tab 1: Account session
		let accountPanel;
		if (wiz.logged_in) {
			const logoutBtn = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					btn.disabled = true;
					return mynet.wizardLogout().then(() => {
						mynet.notify(_('Signed out successfully.'), 'info');
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('Sign Out'));

			accountPanel = [
				mynet.kvTable([
					[_('Status'), mynet.badge(_('Signed In'), 'ok')],
					[_('Email'), wiz.user_email || id.user_email || '—'],
					[_('Active Node'), activeNodeId ? mynet.nodeDisplay(activeNodeName, activeNodeId) : _('Not bound')],
					[_('Bundle Downloaded'), mynet.badge(wiz.bundle_downloaded ? _('Yes') : _('No'), wiz.bundle_downloaded ? 'ok' : 'warn')]
				]),
				E('div', { style: 'margin-top:10px;' }, [logoutBtn])
			];
		} else {
			const emailInput = E('input', {
				type: 'email',
				'class': 'cbi-input-text',
				placeholder: 'user@example.com',
				autocomplete: 'username'
			});
			const passInput = E('input', {
				type: 'password',
				'class': 'cbi-input-password',
				placeholder: _('Password'),
				autocomplete: 'current-password'
			});
			const loginBtn = E('button', {
				'class': 'btn cbi-button cbi-button-positive',
				click: ui.createHandlerFn(this, function(ev) {
					const email = (emailInput.value || '').trim();
					const password = passInput.value || '';
					if (!email || !password) {
						mynet.notify(_('Email and password are required.'), 'warning');
						return;
					}
					const btn = ev.currentTarget;
					btn.disabled = true;
					return mynet.wizardLogin(email, password).then(() => {
						passInput.value = '';
						mynet.notify(_('Signed in successfully.'), 'info');
						this._activeTab = 'bind';
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('Sign In'));

			accountPanel = [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Email')),
					E('div', { 'class': 'cbi-value-field' }, [emailInput])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Password')),
					E('div', { 'class': 'cbi-value-field' }, [passInput])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, ''),
					E('div', { 'class': 'cbi-value-field' }, [loginBtn])
				])
			];
		}

		// Tab 2: Tenant / Node Binding
		let bindPanel;
		if (!wiz.logged_in) {
			bindPanel = [
				E('div', { 'class': 'alert-message warning' }, _('Please sign in first before binding a node.'))
			];
		} else {
			const tenantSelect = E('select', { 'class': 'cbi-input-select' },
				tenants.length
					? tenants.map(t => E('option', { value: String(t.id || t.tenant_id || t.name || '') }, String(t.name || t.tenant_name || t.id || '')))
					: [E('option', { value: '' }, _('No tenants loaded'))]
			);
			const nodeOptions = [E('option', { value: '' }, _('(Auto / Default)'))].concat(
				nodes.map(n => {
					const nid = String(n.node_id || n.id || '');
					const label = String(n.node_name || n.name || n.hostname || peerMap[nid] || '').trim() || _('Unnamed Node');
					return E('option', { value: nid }, label);
				})
			);
			const nodeSelect = E('select', { 'class': 'cbi-input-select' }, nodeOptions);
			const vpnSelect = E('select', { 'class': 'cbi-input-select' }, [
				E('option', { value: 'gnb' }, 'GNB'),
				E('option', { value: 'wireguard' }, 'WireGuard')
			]);

			const bindBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				click: ui.createHandlerFn(this, function(ev) {
					if (!tenantSelect.value) {
						mynet.notify(_('Please select a tenant first.'), 'warning');
						return;
					}
					const btn = ev.currentTarget;
					btn.disabled = true;
					return mynet.active({
						tenant: tenantSelect.value,
						node: nodeSelect.value,
						setup_only: false,
						vpn_type: vpnSelect.value
					}).then(() => {
						mynet.notify(_('Active tenant/node updated.'), 'info');
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('Activate Node'));

			const connectBtn = E('button', {
				'class': 'btn cbi-button cbi-button-positive',
				style: 'margin-left:8px;',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					btn.disabled = true;
					return mynet.connect().then(() => {
						mynet.notify(_('Connect workflow completed.'), 'info');
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('One-Click Connect'));

			const applyBtn = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				style: 'margin-left:8px;',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					btn.disabled = true;
					return mynet.apply(true).then(() => {
						mynet.notify(_('Configuration applied and VPN started.'), 'info');
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('Apply & Start'));

			bindPanel = [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Tenant / Zone')),
					E('div', { 'class': 'cbi-value-field' }, [tenantSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Node')),
					E('div', { 'class': 'cbi-value-field' }, [nodeSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('VPN Driver')),
					E('div', { 'class': 'cbi-value-field' }, [vpnSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, ''),
					E('div', { 'class': 'cbi-value-field' }, [bindBtn, connectBtn, applyBtn])
				])
			];
		}

		return mynet.tabs([
			{ key: 'account', label: wiz.logged_in ? _('Account Session') : _('Sign In'), content: accountPanel },
			{ key: 'bind', label: _('Bind Node & Connect'), content: bindPanel }
		], this._activeTab || 'account', key => { this._activeTab = key; });
	},

	render: function(data) {
		this._activeTab = 'account';
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Setup Wizard')),
			E('div', { 'class': 'cbi-map-descr' }, _('Sign in, bind this router to a MyNet node, and apply tunnel configuration.')),
			this._container
		]);
	}
});
