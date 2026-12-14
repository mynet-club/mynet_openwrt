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
			mynet.cachedSafe('wizard-state', mynet.raw.wizardState, 5000, opts),
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
			mynet.cachedSafe('tenants', mynet.raw.tenants, 60000, opts),
			mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
			mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
		]).then(function(r) {
			return { wizard: r[0], exp: r[1], tenants: r[2], nodes: r[3], identity: r[4], peerNames: r[5] };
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
		if (!data.wizard.ok)
			return mynet.daemonAlert(data.wizard.error);

		const wiz = data.wizard.data || {};
		const nodeSt = (data.exp && data.exp.ok && data.exp.data && data.exp.data.node) || {};
		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const peerMap = mynet.extractPeerNames(data.peerNames);
		const tenants = data.tenants.ok ? (Array.isArray(data.tenants.data) ? data.tenants.data : (data.tenants.data && data.tenants.data.tenants) || []) : [];
		const nodes = data.nodes.ok ? (Array.isArray(data.nodes.data) ? data.nodes.data : (data.nodes.data && data.nodes.data.nodes) || []) : [];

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

		const activeNodeId = String(id.node_id || wiz.node_id || nodeSt.node_id || '');
		const activeNodeName = String(id.node_name || wiz.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '');
		const activeNodeIp = mynet.formatIp(nodeSt.overlay_ip || (activeNodeId && nodeIpById[activeNodeId]) || '');
		const activeTenantId = String(id.tenant_id || wiz.tenant_id || '');
		const activeTenantName = String(id.tenant_name || wiz.tenant_name || '');
		const activeDriver = String(id.driver || wiz.vpn_type || 'gnb').toLowerCase();

		// Tab 1: Account session
		let accountPanel;
		if (wiz.logged_in) {
			const logoutBtn = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					return mynet.confirmAction(
						_('Sign Out'),
						_('Signing out will clear the local account session on this router. Continue?'),
						_('Sign Out'),
						'danger'
					).then(ok => {
						if (!ok)
							return null;
						return mynet.withBusy(btn, () => mynet.wizardLogout().then(() => {
							mynet.notify(_('Signed out successfully.'), 'info');
							return this.refresh({ force: true });
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}));
					});
				})
			}, _('Sign Out'));

			accountPanel = [
				mynet.kvTable([
					[_('Status'), mynet.badge(_('Signed In'), 'ok')],
					[_('Email'), wiz.user_email || id.user_email || '—'],
					[_('Active Node'), activeNodeId ? mynet.nodeDisplay(activeNodeName, activeNodeId, activeNodeIp) : _('Not bound')],
					[_('Bundle Downloaded'), mynet.badge(wiz.bundle_downloaded ? _('Yes') : _('No'), wiz.bundle_downloaded ? 'ok' : 'warn')]
				]),
				mynet.actionBar([logoutBtn], true)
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
					return mynet.withBusy(ev.currentTarget, () => mynet.wizardLogin(email, password).then(() => {
						passInput.value = '';
						mynet.notify(_('Signed in successfully.'), 'info');
						this._activeTab = 'bind';
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}));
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
				mynet.actionBar([loginBtn], true)
			];
		}

		// Tab 2: Tenant / Node Binding
		let bindPanel;
		if (!wiz.logged_in) {
			bindPanel = [
				E('div', { 'class': 'alert-message warning' }, _('Please sign in first before binding a node.'))
			];
		} else {
			let matchedTenantVal = '';
			const tenantOpts = tenants.length
				? tenants.map(t => {
					const val = String(t.id || t.tenant_id || t.name || '');
					const label = String(t.name || t.tenant_name || t.id || '');
					const isCur = !!(
						(activeTenantId && (val === activeTenantId || String(t.tenant_id || '') === activeTenantId)) ||
						(activeTenantName && label === activeTenantName)
					);
					if (isCur && !matchedTenantVal)
						matchedTenantVal = val;
					return E('option', { value: val, selected: isCur ? 'selected' : null }, label);
				})
				: [];
			if (activeTenantId && !matchedTenantVal) {
				matchedTenantVal = activeTenantId;
				tenantOpts.unshift(E('option', { value: activeTenantId, selected: 'selected' }, activeTenantName || activeTenantId));
			}
			if (!tenantOpts.length)
				tenantOpts.push(E('option', { value: '' }, _('No tenants loaded')));
			const tenantSelect = E('select', { 'class': 'cbi-input-select' }, tenantOpts);
			if (matchedTenantVal)
				tenantSelect.value = matchedTenantVal;

			let matchedNode = false;
			const nodeOptions = [E('option', { value: '', selected: !activeNodeId ? 'selected' : null }, _('(Auto / Default)'))].concat(
				nodes.map(n => {
					const nid = String(n.node_id || n.id || '');
					const nname = String(n.node_name || n.name || n.hostname || peerMap[nid] || '').trim();
					const nip = String(n.virtual_ip || n.vip || n.overlay_ip || n.tun_address || n.ip_address || '').split('/')[0].trim();
					const isCur = !!(activeNodeId && nid === activeNodeId);
					if (isCur)
						matchedNode = true;
					return E('option', { value: nid, selected: isCur ? 'selected' : null }, mynet.nodeOptionLabel(nname, nid, nip));
				})
			);
			if (activeNodeId && !matchedNode) {
				nodeOptions.splice(1, 0, E('option', { value: activeNodeId, selected: 'selected' },
					mynet.nodeOptionLabel(activeNodeName, activeNodeId, activeNodeIp)));
			}
			const nodeSelect = E('select', { 'class': 'cbi-input-select' }, nodeOptions);
			if (activeNodeId)
				nodeSelect.value = activeNodeId;

			const vpnVal = activeDriver === 'wireguard' ? 'wireguard' : 'gnb';
			const vpnSelect = E('select', { 'class': 'cbi-input-select' }, [
				E('option', { value: 'gnb', selected: vpnVal === 'gnb' ? 'selected' : null }, 'GNB'),
				E('option', { value: 'wireguard', selected: vpnVal === 'wireguard' ? 'selected' : null }, 'WireGuard')
			]);
			vpnSelect.value = vpnVal;

			const guardConfigured = (title, runFn) => {
				if (!wiz.node_configured)
					return runFn();
				return mynet.confirmAction(
					title,
					_('This router is already bound to a node. Re-running this setup action will overwrite the active binding and may interrupt the VPN tunnel. Continue?'),
					title,
					'danger'
				).then(ok => ok ? runFn() : null);
			};

			const bindBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				click: ui.createHandlerFn(this, function(ev) {
					if (!tenantSelect.value) {
						mynet.notify(_('Please select a tenant first.'), 'warning');
						return;
					}
					const btn = ev.currentTarget;
					return guardConfigured(_('Activate Node'), () => mynet.withBusy(btn, () => mynet.active({
						tenant: tenantSelect.value,
						node: nodeSelect.value,
						setup_only: !wiz.node_configured,
						vpn_type: vpnSelect.value
					}).then(() => {
						mynet.notify(!wiz.node_configured
							? _('Node selected. Click "One-Click Connect" to download config and connect.')
							: _('Active tenant/node updated.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					})));
				})
			}, _('Activate Node'));

			const connectBtn = E('button', {
				'class': 'btn cbi-button cbi-button-positive',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					return guardConfigured(_('One-Click Connect'), () => mynet.withBusy(btn, () => mynet.connect().then(() => {
						mynet.notify(_('Connect workflow completed.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					})));
				})
			}, _('One-Click Connect'));

			const applyBtn = E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					return guardConfigured(_('Apply & Start'), () => mynet.withBusy(btn, () => mynet.apply(true).then(() => {
						mynet.notify(_('Configuration applied and VPN started.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					})));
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
				mynet.actionBar([connectBtn, bindBtn, applyBtn], true)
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
