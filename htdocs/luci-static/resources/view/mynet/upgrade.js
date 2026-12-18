'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

function makeIdempotencyKey(prefix) {
	return prefix + '-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
}

function phaseBadge(phase) {
	const p = String(phase || '').toUpperCase();
	if (p === 'COMMITTED' || p === 'READY' || p === 'IDLE' || p === 'OK')
		return mynet.badge(phase, 'ok');
	if (p === 'QUEUED' || p === 'RUNNING' || p === 'DOWNLOADING' || p === 'VERIFYING')
		return mynet.badge(phase, 'info');
	if (p === 'ROLLED_BACK' || p === 'PENDING_ROLLBACK')
		return mynet.badge(phase, 'warn');
	if (p === 'FAILED' || p === 'ERROR')
		return mynet.badge(phase, 'err');
	return mynet.badge(phase || _('Unknown'), 'muted');
}

function actionBadge(action) {
	const a = String(action || '').toLowerCase();
	if (a === 'upgrade' || a === 'install')
		return mynet.badge(action, 'info');
	if (a === 'keep' || a === 'up-to-date')
		return mynet.badge(action, 'ok');
	if (a === 'conflict' || a === 'blocked')
		return mynet.badge(action, 'err');
	return mynet.badge(action || '—', 'muted');
}

return view.extend({
	load: function() {
		return Promise.all([
			mynet.cachedSafe('upgrade-status', mynet.raw.upgradeStatus, 3000),
			mynet.cachedSafe('upgrade-plan', function() { return mynet.raw.upgradePlan('', ''); }, 5000)
		]);
	},

	render: function(results) {
		const self = this;
		const statusRes = results[0];
		const planRes = results[1];

		const container = E('div', { 'class': 'cbi-map mn-page' }, [
			E('div', { 'class': 'mn-page-toolbar' }, [
				E('div', {}, [
					E('h2', {}, _('MyNet Software Upgrade')),
					E('div', { 'class': 'cbi-map-descr' }, _('Review unified upgrade plans from mynetd, apply confirmed package updates, roll back to a previous generation, or update LuCI UI via opkg/apk without restarting VPN tunnels.'))
				]),
				E('div', { 'class': 'mn-actions' }, [
					E('button', {
						type: 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						click: ui.createHandlerFn(self, function(ev) {
							return mynet.withBusy(ev.currentTarget, function() {
								mynet.invalidateCache(['upgrade-status', 'upgrade-plan']);
								return self.refreshView(bodyEl);
							}, _('Refreshing…'));
						})
					}, _('Refresh'))
				])
			])
		]);

		const bodyEl = E('div', {});
		dom.content(bodyEl, self.buildBody(statusRes, planRes, bodyEl));
		container.appendChild(bodyEl);
		return container;
	},

	refreshView: function(bodyEl) {
		const self = this;
		return Promise.all([
			mynet.cachedSafe('upgrade-status', mynet.raw.upgradeStatus, 0, { force: true }),
			mynet.cachedSafe('upgrade-plan', function() { return mynet.raw.upgradePlan('', ''); }, 0, { force: true })
		]).then(function(res) {
			dom.content(bodyEl, self.buildBody(res[0], res[1], bodyEl));
		});
	},

	buildBody: function(statusRes, planRes, bodyEl) {
		const self = this;
		const nodes = [];

		if (!statusRes.ok && !planRes.ok) {
			nodes.push(mynet.daemonAlert(statusRes.error || planRes.error));
			return nodes;
		}

		const st = (statusRes.ok && statusRes.data) ? statusRes.data : {};
		const plan = (planRes.ok && planRes.data) ? planRes.data : {};

		// 1. Current Status Section
		const activeGen = st.active_generation || st.generation || st.current_version || '—';
		const prevGen = st.previous_generation || st.rollback_generation || '';
		const phase = st.phase || st.last_result || (st.pending_rollback ? 'PENDING_ROLLBACK' : 'IDLE');
		const statusRows = [
			[_('Active Generation / Version'), mynet.mono(activeGen)],
			[_('Upgrade State'), phaseBadge(phase)],
			[_('Channel'), mynet.mono(st.channel || plan.channel || 'stable')],
			[_('Rollback Target'), prevGen ? mynet.mono(prevGen) : _('None')]
		];
		if (st.last_error) {
			statusRows.push([_('Last Error'), E('span', { 'class': 'mn-text-err' }, String(st.last_error))]);
		}

		const statusActions = [];
		if (prevGen) {
			statusActions.push(E('button', {
				type: 'button',
				'class': 'btn cbi-button cbi-button-reset',
				click: ui.createHandlerFn(self, function(ev) {
					return mynet.confirmAction(
						_('Confirm Rollback'),
						_('Roll back MyNet packages to previous generation ') + prevGen + _('. Managed services will briefly restart. Continue?'),
						_('Rollback Now'),
						'danger'
					).then(function(ok) {
						if (!ok)
							return;
						return mynet.withBusy(ev.currentTarget, function() {
							return mynet.upgradeRollback({
								generation: prevGen,
								idempotency_key: makeIdempotencyKey('luci-rb'),
								confirmed: true
							}).then(function() {
								mynet.notify(_('Rollback queued. Refresh shortly to verify active generation.'), 'info');
								return self.refreshView(bodyEl);
							}, function(err) {
								mynet.notify(mynet.formatError(err), 'error');
							});
						}, _('Working...'));
					});
				})
			}, _('Rollback to Previous Generation')));
		}

		nodes.push(mynet.section(_('Upgrade Status'), [
			mynet.kvTable(statusRows),
			statusActions.length ? mynet.actionBar(statusActions) : null
		]));

		// 2. Unified Upgrade Plan Section (directly consuming mynetd plan; zero frontend solver)
		const items = Array.isArray(plan.items) ? plan.items : (Array.isArray(plan.packages) ? plan.packages : []);
		const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
		const warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
		const downloadBytes = Number(plan.download_bytes || plan.total_download_bytes || 0);
		const serviceImpact = Array.isArray(plan.restart_services) && plan.restart_services.length
			? plan.restart_services.join(', ')
			: (plan.service_impact || _('None'));

		const planChildren = [
			mynet.kvTable([
				[_('Plan ID'), mynet.mono(plan.plan_id || '—')],
				[_('Download Size'), downloadBytes > 0 ? mynet.formatBytes(downloadBytes) : '0 B'],
				[_('Service Interruption Impact'), String(serviceImpact)],
				[_('Plan Conflicts'), conflicts.length ? mynet.badge(String(conflicts.length), 'err') : mynet.badge(_('None'), 'ok')]
			])
		];

		if (conflicts.length) {
			planChildren.push(E('div', { 'class': 'alert-message error' }, [
				E('strong', {}, _('Upgrade blocked by compatibility conflicts: ')),
				E('span', {}, conflicts.map(function(c) { return typeof c === 'string' ? c : (c.message || c.reason || JSON.stringify(c)); }).join('; '))
			]));
		}
		if (warnings.length) {
			planChildren.push(E('div', { 'class': 'alert-message warning' }, [
				E('strong', {}, _('Warnings: ')),
				E('span', {}, warnings.map(function(w) { return typeof w === 'string' ? w : (w.message || JSON.stringify(w)); }).join('; '))
			]));
		}

		const headerRow = E('div', { 'class': 'tr table-titles' }, [
			E('div', { 'class': 'th left' }, _('Package')),
			E('div', { 'class': 'th left' }, _('Installed Version')),
			E('div', { 'class': 'th left' }, _('Target Version')),
			E('div', { 'class': 'th left' }, _('Action')),
			E('div', { 'class': 'th left' }, _('Download Size'))
		]);
		const bodyRows = items.length ? items.map(function(it) {
			return E('div', { 'class': 'tr' }, [
				E('div', { 'class': 'td left' }, mynet.mono(it.package || it.name || '—')),
				E('div', { 'class': 'td left' }, mynet.mono(it.current_version || it.installed_version || '—')),
				E('div', { 'class': 'td left' }, mynet.mono(it.target_version || it.available_version || '—')),
				E('div', { 'class': 'td left' }, actionBadge(it.action || it.status)),
				E('div', { 'class': 'td left' }, it.size_bytes != null ? mynet.formatBytes(it.size_bytes) : '—')
			]);
		}) : [mynet.emptyRow(5, _('All managed packages are up to date.'))];

		planChildren.push(mynet.tableWrap([headerRow].concat(bodyRows)));

		const hasActionable = items.some(function(it) {
			const a = String(it.action || it.status || '').toLowerCase();
			return a === 'upgrade' || a === 'install';
		});
		const canApply = hasActionable && conflicts.length === 0 && !!(plan.plan_id);

		planChildren.push(mynet.actionBar([
			E('button', {
				type: 'button',
				'class': 'btn cbi-button cbi-button-action',
				disabled: canApply ? null : 'disabled',
				click: ui.createHandlerFn(self, function(ev) {
					const summary = _('Apply upgrade plan ') + String(plan.plan_id) +
						_(' (download: ') + mynet.formatBytes(downloadBytes) +
						_(', service impact: ') + String(serviceImpact) + _('). Continue?');
					return mynet.confirmAction(
						_('Confirm Package Upgrade'),
						summary,
						_('Apply Upgrade'),
						'primary'
					).then(function(ok) {
						if (!ok)
							return;
						return mynet.withBusy(ev.currentTarget, function() {
							return mynet.upgradeRun({
								plan_id: String(plan.plan_id),
								idempotency_key: makeIdempotencyKey('luci-upd'),
								channel: String(plan.channel || st.channel || ''),
								confirmed: true
							}).then(function() {
								mynet.notify(_('Upgrade queued and executing via mynet-updater.'), 'info');
								return self.refreshView(bodyEl);
							}, function(err) {
								mynet.notify(mynet.formatError(err), 'error');
							});
						}, _('Working...'));
					});
				})
			}, _('Apply Confirmed Upgrade'))
		]));

		nodes.push(mynet.section(_('Unified Upgrade Plan'), planChildren));

		// 3. LuCI Native Package Manager Upgrade Section (never restarts tunnel services)
		nodes.push(mynet.section(_('LuCI Interface Package'), [
			E('p', {}, _('LuCI interface resources (luci-app-mynet) are updated strictly via OpenWrt native package manager (opkg/apk) and will not restart VPN tunnel services.')),
			mynet.actionBar([
				E('button', {
					type: 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					click: ui.createHandlerFn(self, function(ev) {
						return mynet.confirmAction(
							_('Upgrade LuCI Interface'),
							_('Run opkg/apk upgrade for luci-app-mynet only. Existing VPN tunnels will remain running without interruption. Continue?'),
							_('Upgrade LuCI'),
							'primary'
						).then(function(ok) {
							if (!ok)
								return;
							return mynet.withBusy(ev.currentTarget, function() {
								return mynet.luciNativeUpgrade(true).then(function() {
									mynet.notify(_('luci-app-mynet native upgrade finished. Reload page to load updated UI assets.'), 'info');
								}, function(err) {
									mynet.notify(mynet.formatError(err), 'error');
								});
							}, _('Working...'));
						});
					})
				}, _('Upgrade LuCI via opkg/apk'))
			])
		]));

		return nodes;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
