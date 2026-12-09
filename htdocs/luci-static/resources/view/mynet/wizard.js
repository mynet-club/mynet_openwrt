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
			mynet.safe(mynet.raw.nodes)
		]).then(function(r) {
			return { wizard: r[0], tenants: r[1], nodes: r[2] };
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
		const tenants = data.tenants.ok ? (Array.isArray(data.tenants.data) ? data.tenants.data : (data.tenants.data && data.tenants.data.tenants) || []) : [];
		const nodes = data.nodes.ok ? (Array.isArray(data.nodes.data) ? data.nodes.data : (data.nodes.data && data.nodes.data.nodes) || []) : [];
		const blocks = [];

		// 1. Account section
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

			blocks.push(mynet.section(_('1. Account Session'), [
				mynet.kvTable([
					[_('Status'), mynet.badge(_('Signed In'), 'ok')],
					[_('Email'), wiz.user_email || '—'],
					[_('Active Node'), wiz.node_id || _('Not bound')],
					[_('Bundle Downloaded'), mynet.badge(wiz.bundle_downloaded ? _('Yes') : _('No'), wiz.bundle_downloaded ? 'ok' : 'warn')]
				]),
				E('div', { style: 'margin-top:10px;' }, [logoutBtn])
			]));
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
						return this.refresh();
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}).finally(() => { btn.disabled = false; });
				})
			}, _('Sign In'));

			blocks.push(mynet.section(_('1. Sign In to MyNet'), [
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
			]));
		}

		// 2. Tenant / Node Binding
		if (wiz.logged_in) {
			const tenantSelect = E('select', { 'class': 'cbi-input-select' },
				tenants.length
					? tenants.map(t => E('option', { value: String(t.id || t.tenant_id || t.name || '') }, String(t.name || t.tenant_name || t.id || '')))
					: [E('option', { value: '' }, _('No tenants loaded'))]
			);
			const nodeOptions = [E('option', { value: '' }, _('(Auto / Default)'))].concat(
				nodes.map(n => E('option', { value: String(n.node_id || n.id || '') },
					(n.name || n.node_name ? (n.name || n.node_name) + ' (' + (n.node_id || n.id) + ')' : String(n.node_id || n.id || ''))))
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

			blocks.push(mynet.section(_('2. Bind Node & Connect'), [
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
			]));
		}

		return E('div', {}, blocks);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Setup Wizard')),
			E('div', { 'class': 'cbi-map-descr' }, _('Sign in, bind this router to a MyNet node, and apply tunnel configuration.')),
			this._container
		]);
	}
});
