'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

function isProtectedRoute(dest) {
	const d = String(dest || '').trim().toLowerCase();
	if (!d || d === 'default' || d === '0.0.0.0/0')
		return true;
	if (d.indexOf('127.') === 0 || d.indexOf('169.254.') === 0)
		return true;
	const m = d.match(/^(\d+)\./);
	if (m && Number(m[1]) >= 224)
		return true;
	return false;
}

function isVpnRoute(r) {
	const dev = String((r && r.dev) || '').toLowerCase();
	return dev.indexOf('gnb') === 0 || dev.indexOf('wg') === 0 || dev.indexOf('mynet') === 0;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		return Promise.all([
			mynet.cachedSafe('status', mynet.raw.status, 5000, opts),
			mynet.cachedSafe('experience-state', mynet.raw.experienceState, 5000, opts),
			mynet.cachedSafe('identity', mynet.raw.identity, 30000, opts),
			mynet.cachedSafe('metrics', mynet.raw.metrics, 5000, opts),
			mynet.cachedSafe('kernel-routes', mynet.raw.kernelRoutes, 3000, opts),
			mynet.safe(mynet.raw.logs, this._logLines || '100')
		]).then(function(r) {
			return { status: r[0], exp: r[1], identity: r[2], metrics: r[3], routes: r[4], logs: r[5] };
		});
	},

	load: function() {
		this._logLines = '100';
		this._onlyVpnRoutes = false;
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

	formatLogs: function(logRes) {
		if (!logRes || !logRes.ok)
			return mynet.formatError(logRes && logRes.error);
		const d = logRes.data;
		if (typeof d === 'string')
			return d || _('(No log output)');
		if (d && Array.isArray(d.lines))
			return d.lines.join('\n') || _('(No log output)');
		if (d && typeof d.logs === 'string')
			return d.logs || _('(No log output)');
		const events = Array.isArray(d) ? d : (d && Array.isArray(d.events) ? d.events : null);
		if (events) {
			if (!events.length)
				return _('(No log output)');
			return events.map(ev => {
				if (typeof ev === 'string')
					return ev;
				if (!ev || typeof ev !== 'object')
					return String(ev == null ? '' : ev);
				const parts = [];
				if (ev.time || ev.ts)
					parts.push(String(ev.time || ev.ts));
				if (ev.level)
					parts.push('[' + String(ev.level).toUpperCase() + ']');
				if (ev.comp || ev.component)
					parts.push('[' + String(ev.comp || ev.component) + ']');
				if (ev.msg || ev.message)
					parts.push(String(ev.msg || ev.message));
				if (ev.attrs)
					parts.push(typeof ev.attrs === 'string' ? ev.attrs : JSON.stringify(ev.attrs));
				return parts.length ? parts.join(' ') : JSON.stringify(ev);
			}).join('\n');
		}
		return JSON.stringify(d, null, 2);
	},

	buildContent: function(data) {
		const status = data.status && data.status.ok ? (data.status.data || {}) : {};
		const exp = data.exp && data.exp.ok ? (data.exp.data || {}) : {};
		const id = data.identity && data.identity.ok ? (data.identity.data || {}) : {};
		const gw = status.gateway || {};

		const daemonRunning = !!(data.status && data.status.ok);
		const snapshot = mynet.tunnelSnapshot(id, exp, data.metrics && data.metrics.ok ? data.metrics.data || {} : {});
		const nodeSt = snapshot.node;
		const vpnState = snapshot.state;
		const vpnRunning = vpnState === 'RUNNING' || vpnState === 'DEGRADED';
		const vpnDriver = snapshot.driver;
		const tunIface = nodeSt.tun_iface || snapshot.metric.interface || '';
		const virtualIp = mynet.formatIp(nodeSt.overlay_ip || (snapshot.metric.addrs || [])[0] || '');
		const canControl = daemonRunning && !snapshot.mismatch && ['gnb', 'wireguard'].includes(vpnDriver);
		const can = action => {
			if (!canControl)
				return false;
			if (nodeSt.actions && typeof nodeSt.actions[action] === 'boolean')
				return nodeSt.actions[action];
			return action === 'start' ? ['STOPPED', 'FAILED', 'CONFIGURED'].includes(vpnState) : vpnRunning;
		};
		const peersText = (nodeSt.peers_total != null || nodeSt.peers_routed != null)
			? (String(nodeSt.peers_routed || 0) + ' / ' + String(nodeSt.peers_total || 0))
			: '—';

		// Tab 1: Service Control — 严格状态机 + 危险操作二次确认（VPN 数据面 vs mynetd 控制面独立）
		const serviceButtons = [];
		const serviceButton = (daemon, action, label, cls, isDisabled, confirmMsg, confirmTone) => {
			const btn = E('button', {
				'class': 'btn cbi-button ' + cls,
				disabled: isDisabled ? 'disabled' : null,
				click: ui.createHandlerFn(this, function() {
					if (isDisabled || this._servicePending)
						return;
					const run = () => {
						if (this._servicePending)
							return;
						this._servicePending = true;
						const enabled = serviceButtons.filter(b => !b.disabled);
						enabled.forEach(b => { b.disabled = true; });
						return mynet.withBusy(btn, () => {
							const op = daemon ? mynet.daemonService(action) : mynet.service(action, vpnDriver);
							return op.then(() => {
								mynet.notify(label + ': ' + _('succeeded'), 'info');
								if (daemon)
									return new Promise(r => setTimeout(r, action === 'stop' ? 300 : 900));
							}).then(() => this.refresh({ force: true }));
						}).catch(err => {
							mynet.notify(label + ': ' + mynet.formatError(err), 'error');
						}).finally(() => {
							this._servicePending = false;
							enabled.forEach(b => { b.disabled = false; });
						});
					};
					if (!confirmMsg)
						return run();
					return mynet.confirmAction(label, confirmMsg, label, confirmTone).then(ok => ok ? run() : null);
				})
			}, label);
			serviceButtons.push(btn);
			return btn;
		};
		const svcButton = (...args) => serviceButton(false, ...args);
		const daemonButton = (...args) => serviceButton(true, ...args);

		const refreshSvcBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				return mynet.withBusy(ev.currentTarget, () => this.refresh({ force: true }));
			})
		}, _('Refresh'));

		serviceButtons.push(refreshSvcBtn);
		const servicePanel = [
			mynet.groupTitle(_('VPN Tunnel Service'), true),
			E('div', { 'class': 'cbi-section-descr' }, _('Controls the VPN data-plane tunnel (GNB / WireGuard) via mynetd.')),
			snapshot.mismatch ? E('div', { 'class': 'alert-message warning' }, _('The running node differs from the active profile. Refresh before making changes.'))
				: daemonRunning && data.exp && !data.exp.ok ? mynet.daemonAlert(data.exp.error)
				: nodeSt.detail && vpnState !== 'RUNNING' ? E('div', { 'class': 'alert-message warning' }, [String(nodeSt.detail)]) : '',
			mynet.kvTable([
				[_('VPN State'), mynet.stateBadge(vpnState)],
				[_('Active Driver'), mynet.mono(vpnDriver)],
				[_('Interface'), mynet.mono(tunIface)],
				[_('Virtual IP'), mynet.mono(virtualIp)],
				[_('Peer Routes Ready'), mynet.mono(peersText)]
			]),
			mynet.actionBar([
				svcButton('start', _('Start VPN'), 'cbi-button-positive', !can('start')),
				svcButton('stop', _('Stop VPN'), 'cbi-button-reset', !can('stop'),
					_('Stopping the VPN tunnel will disconnect all remote peers and interrupt tunnel traffic. Continue?'), 'danger'),
				svcButton('reload', _('Reload VPN'), 'cbi-button-neutral', !can('reload')),
				svcButton('restart', _('Restart VPN'), 'cbi-button-action', !can('restart'),
					_('Restarting the VPN tunnel will briefly interrupt active tunnel connections. Continue?'), 'action'),
				refreshSvcBtn
			]),
			mynet.groupTitle(_('mynetd Control Daemon')),
			E('div', { 'class': 'cbi-section-descr' }, _('Local control-plane daemon managed by OpenWrt procd (/etc/init.d/mynetd), independent from the VPN tunnel above.')),
			mynet.kvTable([
				[_('Daemon Status'), mynet.badge(daemonRunning ? _('Running') : _('Unavailable'), daemonRunning ? 'ok' : 'err')],
				[_('Local API'), mynet.mono(status.listen || '127.0.0.1:8096')],
				[_('Gateway'), E('span', { 'class': 'mn-inline' }, [
					mynet.gatewayBadge(gw),
					gw.gateway ? E('span', { 'class': 'mn-muted mn-mono' }, [String(gw.gateway)]) : ''
				])]
			]),
			mynet.actionBar([
				daemonButton('start', _('Start mynetd'), 'cbi-button-positive', daemonRunning || !data.status.error || data.status.error.code !== 'daemon-unavailable'),
				daemonButton('stop', _('Stop mynetd'), 'cbi-button-reset', !daemonRunning,
					_('Stopping mynetd will pause heartbeat, config sync, and WebUI status queries until started again (existing VPN tunnel is unaffected). Continue?'), 'danger'),
				daemonButton('restart', _('Restart mynetd'), 'cbi-button-action', !daemonRunning,
					_('Restarting mynetd will briefly interrupt local management API access. Continue?'), 'action')
			])
		];

		// Tab 2: Kernel Routes (Current Route Table + Manual Add/Delete)
		const allRoutes = (data.routes && data.routes.ok && data.routes.data && Array.isArray(data.routes.data.routes))
			? data.routes.data.routes
			: [];
		const searchable = [];
		const emptyRouteRow = mynet.emptyRow(5, _('No matching kernel routes found.'));

		const refreshRoutesBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, function(ev) {
				return mynet.withBusy(ev.currentTarget, () => this.refresh({ force: true }));
			})
		}, _('Refresh Routes'));

		const routeApplyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				return mynet.confirmAction(_('Apply All Configured Routes'),
					_('Reapply system routes and firewall rules? Active connections may be interrupted.'),
					_('Apply All Configured Routes'), 'action').then(ok => {
					if (!ok)
						return;
					return mynet.withBusy(btn, () => mynet.routeApply().then(() => {
						mynet.notify(_('Applied configured OS routes and firewall rules.'), 'info');
						return this.refresh({ force: true });
					}).catch(err => {
						mynet.notify(mynet.formatError(err), 'error');
					}));
				});
			})
		}, _('Apply All Configured Routes'));

		const routeTableRows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left' }, _('Destination CIDR')),
				E('div', { 'class': 'th left mn-col-ip' }, _('Gateway (via)')),
				E('div', { 'class': 'th left mn-col-md' }, _('Device (dev)')),
				E('div', { 'class': 'th left mn-col-md' }, _('Protocol / Metric')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Action'))
			])
		];
		if (!data.routes || !data.routes.ok) {
			routeTableRows.push(mynet.emptyRow(5, _('Unable to read routing table.')));
		} else {
			allRoutes.forEach(r => {
				const dest = String(r.dest || '');
				const rtype = String(r.type || '');
				const displayDest = rtype ? (rtype + ' ' + dest) : dest;
				const via = String(r.via || '');
				const dev = String(r.dev || '');
				const meta = [r.proto, r.metric ? ('m:' + r.metric) : ''].filter(Boolean).join(' · ') || '—';
				const vpnRow = isVpnRoute(r);
				const protectedRow = isProtectedRoute(dest);
				const delBtn = protectedRow
					? mynet.badge(_('System'), 'muted')
					: E('button', {
						'class': 'btn cbi-button cbi-button-reset mn-btn-sm',
						click: ui.createHandlerFn(this, function(ev) {
							const btn = ev.currentTarget;
							return mynet.confirmAction(
								_('Delete Kernel Route'),
								_('Delete runtime kernel route for ') + dest + '?',
								_('Delete'),
								'danger'
							).then(ok => {
								if (!ok)
									return null;
								return mynet.withBusy(btn, () => mynet.routeManage({
									action: 'del',
									dest: dest,
									via: via,
									dev: dev
								}).then(() => {
									mynet.notify(_('Kernel route updated (runtime only).'), 'info');
									return this.refresh({ force: true });
								}).catch(err => {
									mynet.notify(mynet.formatError(err), 'error');
								}));
							});
						})
					}, _('Delete'));

				const rowEl = E('div', {
					'class': vpnRow ? 'tr mn-row-active' : 'tr',
					style: (!vpnRow && this._onlyVpnRoutes) ? 'display:none;' : ''
				}, [
					E('div', { 'class': 'td left' }, mynet.mono(displayDest)),
					E('div', { 'class': 'td left' }, mynet.mono(via)),
					E('div', { 'class': 'td left' }, mynet.mono(dev)),
					E('div', { 'class': 'td left mn-muted' }, [meta]),
					E('div', { 'class': 'td left' }, [delBtn])
				]);
				searchable.push({ row: rowEl, vpn: vpnRow, text: [displayDest, via, dev, meta].join(' ').toLowerCase() });
				routeTableRows.push(rowEl);
			});
			routeTableRows.push(emptyRouteRow);
		}

		const search = mynet.rowFilter(searchable, emptyRouteRow, _('Search destination, gateway or device'),
			this._routeQuery, value => { this._routeQuery = value; }, row => !this._onlyVpnRoutes || row.vpn);
		const filterChk = E('input', {
			type: 'checkbox',
			checked: this._onlyVpnRoutes ? 'checked' : null,
			change: ev => {
				this._onlyVpnRoutes = !!ev.currentTarget.checked;
				search.update();
			}
		});

		// Manual add / delete form
		const actionSel = E('select', { 'class': 'cbi-input-select mn-select-auto' }, [
			E('option', { value: 'add' }, _('Add Route')),
			E('option', { value: 'del' }, _('Delete Route'))
		]);
		const destInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: '10.88.0.0/24' });
		const viaInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: '10.182.0.1' });
		const devInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: tunIface || 'gnb_tun_16' });

		const routeSubmitBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, function(ev) {
				const dest = (destInput.value || '').trim();
				const via = (viaInput.value || '').trim();
				const dev = (devInput.value || '').trim();
				if (!dest) {
					mynet.notify(_('Destination CIDR is required.'), 'warning');
					return;
				}
				const action = actionSel.value;
				if (isProtectedRoute(dest) || /\/0+$/.test(dest)) {
					mynet.notify(_('System routes cannot be changed here.'), 'warning');
					return;
				}
				if (action === 'add' && !via && !dev) {
					mynet.notify(_('Enter a gateway or device to add a route.'), 'warning');
					return;
				}
				const btn = ev.currentTarget;
				const run = () => mynet.withBusy(btn, () => mynet.routeManage({
					action: action,
					dest: dest,
					via: via,
					dev: dev
				}).then(() => {
					mynet.notify(_('Kernel route updated (runtime only).'), 'info');
					destInput.value = '';
					return this.refresh({ force: true });
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}));
				if (action === 'del') {
					return mynet.confirmAction(
						_('Delete Kernel Route'),
						_('Delete runtime kernel route for ') + dest + '?',
						_('Delete'),
						'danger'
					).then(ok => ok ? run() : null);
				}
				return run();
			})
		}, _('Execute Route Change'));

		const routesPanel = [
			E('div', { 'class': 'mn-toolbar' }, [
				searchable.length ? search.element : '',
				E('label', { 'class': 'mn-check-label' }, [
					filterChk,
					E('span', {}, _('Only MyNet / VPN Routes'))
				]),
				mynet.actionBar([refreshRoutesBtn, routeApplyBtn])
			]),
			mynet.tableWrap(routeTableRows),
			mynet.groupTitle(_('Manual Runtime Route Change')),
			E('div', { 'class': 'cbi-section-descr' }, _('Manual route changes apply to the current kernel runtime only and are not persisted across config re-applies.')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Action')),
				E('div', { 'class': 'cbi-value-field' }, [actionSel])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Destination CIDR')),
				E('div', { 'class': 'cbi-value-field' }, [destInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Gateway (via)')),
				E('div', { 'class': 'cbi-value-field' }, [viaInput])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Device (dev)')),
				E('div', { 'class': 'cbi-value-field' }, [devInput])
			]),
			mynet.actionBar([routeSubmitBtn], true)
		];

		// Tab 3: Daemon Logs
		const logPre = E('pre', { 'class': 'mn-log-view' }, [this.formatLogs(data.logs)]);

		let logRequest;
		const reloadLogs = (ev) => {
			this._logLines = linesSelect.value;
			const btn = ev && ev.currentTarget && ev.currentTarget.tagName === 'BUTTON' ? ev.currentTarget : null;
			const request = logRequest = mynet.safe(mynet.raw.logs, this._logLines);
			return mynet.withBusy(btn, () => request.then(res => {
				if (request === logRequest)
					logPre.textContent = this.formatLogs(res);
			}));
		};

		const linesSelect = E('select', {
			'class': 'cbi-input-select mn-select-auto',
			change: ui.createHandlerFn(this, reloadLogs)
		}, [
			E('option', { value: '50', selected: this._logLines === '50' ? 'selected' : null }, '50'),
			E('option', { value: '100', selected: this._logLines === '100' ? 'selected' : null }, '100'),
			E('option', { value: '200', selected: this._logLines === '200' ? 'selected' : null }, '200'),
			E('option', { value: '500', selected: this._logLines === '500' ? 'selected' : null }, '500')
		]);

		const refreshLogBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(this, reloadLogs)
		}, _('Refresh Logs'));

		const logsPanel = [
			E('div', { 'class': 'mn-toolbar' }, [
				E('div', { 'class': 'mn-inline' }, [
					E('span', {}, _('Lines:')),
					linesSelect,
					refreshLogBtn
				])
			]),
			logPre
		];

		return E('div', {}, [
			!data.status.ok ? mynet.daemonAlert(data.status.error) : '',
			mynet.tabs([
				{ key: 'service', label: _('Service Control'), content: servicePanel },
				{ key: 'routes', label: _('Kernel Routes'), content: routesPanel },
				{ key: 'logs', label: _('Daemon Logs'), content: logsPanel }
			], this._activeTab || 'service', key => { this._activeTab = key; })
		]);
	},

	render: function(data) {
		this._activeTab = 'service';
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Operations')),
			E('div', { 'class': 'cbi-map-descr' }, _('Control VPN tunnel lifecycle, inspect mynetd daemon status, view and manage kernel routes, and read daemon logs.')),
			this._container
		]);
	}
});
