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
		return mynet.cachedSafe('wizard-state', mynet.raw.wizardState, 5000, opts).then(wizard => {
			if (!wizard.ok || !wizard.data || !wizard.data.logged_in || mynet.sessionExpired(wizard.data))
				return { wizard };
			return Promise.all([
				mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
				mynet.cachedSafe('tenants', mynet.raw.tenants, 60000, opts),
				mynet.cachedSafe('cloud-nodes', mynet.raw.cloudNodes, 60000, opts),
				mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
				mynet.cachedSafe('peer-names', mynet.raw.peerNames, 60000, opts)
			]).then(([exp, tenants, nodes, identity, peerNames]) => ({ wizard, exp, tenants, nodes, identity, peerNames }));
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
		const expired = !!wiz.logged_in && mynet.sessionExpired(wiz, data.nodes);
		const signedIn = wiz.logged_in && !expired;
		const exp = data.exp && data.exp.ok ? data.exp.data || {} : {};
		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const snapshot = mynet.tunnelSnapshot(id, exp, {});
		const nodeSt = snapshot.node;
		const peerMap = mynet.extractPeerNames(data.peerNames);
		const list = (res, key) => {
			const value = res && res.ok && res.data;
			const rows = Array.isArray(value) ? value : value && value[key];
			return Array.isArray(rows) ? rows.filter(Boolean) : [];
		};
		const tenants = list(data.tenants, 'tenants');
		const nodes = list(data.nodes, 'nodes');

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

		const activeNodeId = String(id.node_id || wiz.node_id || snapshot.active || '');
		const activeNodeName = String(id.node_name || wiz.node_name || (activeNodeId && nodeNameById[activeNodeId]) || '');
		const activeNodeIp = mynet.formatIp(nodeSt.overlay_ip || (activeNodeId && nodeIpById[activeNodeId]) || '');
		const activeTenantId = String(id.tenant_id || wiz.tenant_id || '');
		const activeTenantName = String(id.tenant_name || wiz.tenant_name || '');
		const activeDriver = String(id.driver || (wiz.identity && wiz.identity.driver) || wiz.vpn_type || 'gnb').toLowerCase();

		// Tab 1: Account session
		let accountPanel;
		if (signedIn) {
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
				type: 'email', id: 'mn-wizard-email',
				'class': 'cbi-input-text',
				value: expired ? (wiz.user_email || id.user_email || '') : '',
				placeholder: 'user@example.com',
				autocomplete: 'username'
			});
			const passInput = E('input', {
				type: 'password', id: 'mn-wizard-password',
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

			for (const input of [emailInput, passInput])
				input.addEventListener('keydown', ev => {
					if (ev.key === 'Enter' && !ev.isComposing) {
						ev.preventDefault();
						loginBtn.click();
					}
				});
			accountPanel = [
				expired ? E('div', { 'class': 'mn-selection-hint', role: 'status' }, _('Your account session expired. Sign in again without removing the current node binding.')) : '',
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-wizard-email' }, _('Email')),
					E('div', { 'class': 'cbi-value-field' }, [emailInput])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-wizard-password' }, _('Password')),
					E('div', { 'class': 'cbi-value-field' }, [passInput])
				]),
				mynet.actionBar([loginBtn], true)
			];
		}

		// Tab 2: Tenant / Node Binding
		let bindPanel;
		if (!signedIn) {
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
						(!activeTenantId && activeTenantName && label === activeTenantName)
					);
					if (isCur && !matchedTenantVal)
						matchedTenantVal = val;
					return E('option', { value: val, selected: isCur ? 'selected' : null }, [label]);
				})
				: [];
			if (activeTenantId && !matchedTenantVal) {
				matchedTenantVal = activeTenantId;
				tenantOpts.unshift(E('option', { value: activeTenantId, selected: 'selected' }, [activeTenantName || activeTenantId]));
			}
			if (!tenantOpts.length)
				tenantOpts.push(E('option', { value: '' }, _('No tenants loaded')));
			const tenantSelect = E('select', { 'class': 'cbi-input-select', id: 'mn-wizard-tenant' }, tenantOpts);
			if (matchedTenantVal)
				tenantSelect.value = matchedTenantVal;

			const nodeSelect = E('select', { 'class': 'cbi-input-select', id: 'mn-wizard-node' });
			const vpnSelect = E('select', { 'class': 'cbi-input-select', id: 'mn-wizard-driver' });
			const options = new Map();
			const fillNodes = () => {
				options.clear();
				const tenant = tenants.find(t => String(t.id || t.tenant_id || t.name) === tenantSelect.value);
				const realId = String((tenant && tenant.real_tenant_id) || tenantSelect.value);
				const currentTenant = !!matchedTenantVal && tenantSelect.value === matchedTenantVal;
				for (const n of nodes) {
					const nid = String(n.node_id || n.id || '');
					const owner = String(n.tenant_id || n.zone_id || '');
					if (!nid || (owner && owner !== realId && owner !== tenantSelect.value))
						continue;
					if (!owner && !currentTenant && tenants.length > 1)
						continue;
					options.set(nid, n);
				}
				if (currentTenant && activeNodeId && wiz.node_configured && !options.has(activeNodeId) &&
					!nodes.some(n => String(n.node_id || n.id) === activeNodeId))
					options.set(activeNodeId, { driver: activeDriver });
				const entries = [E('option', { value: '' }, options.size ? _('Select a node') : _('No nodes available.'))];
				options.forEach((n, nid) => {
					entries.push(E('option', { value: nid }, [mynet.nodeOptionLabel(nodeNameById[nid], nid, nodeIpById[nid])]));
				});
				dom.content(nodeSelect, entries);
				if (currentTenant && options.has(activeNodeId))
					nodeSelect.value = activeNodeId;
				else
					nodeSelect.value = '';
			};
			const fillDrivers = () => {
				const node = options.get(nodeSelect.value);
				const drivers = node ? mynet.nodeDrivers(node) : [];
				dom.content(vpnSelect, drivers.map(d => E('option', { value: d }, d === 'gnb' ? 'GNB' : 'WireGuard')));
				vpnSelect.value = drivers.includes(activeDriver) ? activeDriver : drivers[0] || '';
				vpnSelect.disabled = drivers.length < 2;
			};
			const selectionHint = E('div', { 'class': 'mn-selection-hint', role: 'status' });
			const isCurrent = () => !!wiz.node_configured && nodeSelect.value === activeNodeId &&
				tenantSelect.value === matchedTenantVal && vpnSelect.value === activeDriver;
			const valid = () => !!tenantSelect.value && options.has(nodeSelect.value) && !!vpnSelect.value;
			const updateActions = () => {
				connectBtn.disabled = !valid();
				bindBtn.disabled = !valid() || isCurrent();
				applyBtn.disabled = !valid() || !isCurrent() || !wiz.bundle_downloaded;
				selectionHint.textContent = !valid() ? _('Select a tenant and node to connect.')
					: isCurrent() ? _('One-Click Connect refreshes the active configuration. Apply & Start uses the downloaded bundle.')
					: _('One-Click Connect will bind the selected node, download its configuration and start the tunnel.');
			};
			const guardConfigured = (title, target, current, runFn) => {
				if (!wiz.node_configured && !nodeSt.process_up && !snapshot.mismatch)
					return runFn();
				const node = mynet.nodeOptionLabel(nodeNameById[target.node], target.node, nodeIpById[target.node]);
				const driver = target.vpn_type === 'gnb' ? 'GNB' : 'WireGuard';
				const warning = current ? _('This action may interrupt the current tunnel. Continue?')
					: _('This router is already bound to a node. Re-running this setup action will overwrite the active binding and may interrupt the VPN tunnel. Continue?');
				return mynet.confirmAction(
					title,
					node + ' · ' + driver + '\n' + warning,
					title,
					'danger'
				).then(ok => ok ? runFn() : null);
			};

			const action = (label, cls, kind) => E('button', {
				'class': 'btn cbi-button ' + cls,
				click: ui.createHandlerFn(this, function(ev) {
					const btn = ev.currentTarget;
					if (!valid() || this._binding || (kind === 'apply' && (!isCurrent() || !wiz.bundle_downloaded)))
						return;
					const target = { tenant: tenantSelect.value, node: nodeSelect.value, vpn_type: vpnSelect.value };
					const current = isCurrent();
					return guardConfigured(label, target, current, () => {
						if (this._binding)
							return;
						this._binding = true;
						const controls = [tenantSelect, nodeSelect, vpnSelect, connectBtn, bindBtn, applyBtn];
						controls.forEach(el => { el.disabled = true; });
						return mynet.withBusy(btn, () => {
							if (kind === 'apply')
								return mynet.apply(true);
							if (kind === 'connect' && current)
								return mynet.connect();
							return mynet.active(Object.assign(target, {
								setup_only: kind === 'select', connect: kind === 'connect'
							}));
						}).then(() => {
							mynet.notify(kind === 'select' ? _('Node selected. Click "One-Click Connect" to download config and connect.')
								: kind === 'apply' ? _('Configuration applied and VPN started.') : _('Connect workflow completed.'), 'info');
							return this.refresh({ force: true });
						}).catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						}).finally(() => {
							this._binding = false;
							tenantSelect.disabled = nodeSelect.disabled = false;
							vpnSelect.disabled = vpnSelect.options.length < 2;
							updateActions();
						});
					});
				})
			}, [label]);
			const connectBtn = action(_('One-Click Connect'), 'cbi-button-positive', 'connect');
			const bindBtn = action(_('Activate Node'), 'cbi-button-action', 'select');
			const applyBtn = action(_('Apply & Start'), 'cbi-button-neutral', 'apply');
			tenantSelect.addEventListener('change', () => { fillNodes(); fillDrivers(); updateActions(); });
			nodeSelect.addEventListener('change', () => { fillDrivers(); updateActions(); });
			vpnSelect.addEventListener('change', updateActions);
			fillNodes();
			fillDrivers();
			updateActions();

			bindPanel = [
				!data.tenants.ok || !data.nodes.ok ? mynet.daemonAlert(!data.tenants.ok ? data.tenants.error : data.nodes.error)
					: data.nodes.data && data.nodes.data.error ? mynet.daemonAlert(_('Unable to load the node list.')) : '',
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-wizard-tenant' }, _('Tenant / Zone')),
					E('div', { 'class': 'cbi-value-field' }, [tenantSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-wizard-node' }, _('Node')),
					E('div', { 'class': 'cbi-value-field' }, [nodeSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-wizard-driver' }, _('VPN Driver')),
					E('div', { 'class': 'cbi-value-field' }, [vpnSelect])
				]),
				selectionHint,
				mynet.actionBar(wiz.node_configured || nodeSt.process_up ? [connectBtn, applyBtn] : [connectBtn, bindBtn], true)
			];
		}

		if (!signedIn)
			this._activeTab = 'account';
		return mynet.tabs([
			{ key: 'account', label: signedIn ? _('Account Session') : _('Sign In'), content: accountPanel },
			{ key: 'bind', label: _('Bind Node & Connect'), content: bindPanel }
		], this._activeTab || 'account', key => { this._activeTab = key; });
	},

	render: function(data) {
		this._activeTab = data.wizard.ok && data.wizard.data && data.wizard.data.logged_in ? 'bind' : 'account';
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Setup Wizard')),
			E('div', { 'class': 'cbi-map-descr' }, _('Sign in, bind this router to a MyNet node, and apply tunnel configuration.')),
			this._container
		]);
	}
});
