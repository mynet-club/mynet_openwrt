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
	const labels = {
		COMMITTED: _('Committed'),
		READY: _('Ready'),
		IDLE: _('Idle'),
		OK: _('OK'),
		QUEUED: _('Queued'),
		RUNNING: _('Running'),
		DOWNLOADING: _('Downloading'),
		VERIFYING: _('Verifying'),
		ROLLED_BACK: _('Rolled Back'),
		PENDING_ROLLBACK: _('Pending Rollback'),
		FAILED: _('Failed'),
		ERROR: _('Error')
	};
	const label = labels[p] || phase || _('Unknown');
	if (p === 'COMMITTED' || p === 'READY' || p === 'IDLE' || p === 'OK')
		return mynet.badge(label, 'ok');
	if (p === 'QUEUED' || p === 'RUNNING' || p === 'DOWNLOADING' || p === 'VERIFYING')
		return mynet.badge(label, 'info');
	if (p === 'ROLLED_BACK' || p === 'PENDING_ROLLBACK')
		return mynet.badge(label, 'warn');
	if (p === 'FAILED' || p === 'ERROR')
		return mynet.badge(label, 'err');
	return mynet.badge(label, 'muted');
}

function actionBadge(action) {
	const a = String(action || '').toLowerCase();
	const labels = {
		upgrade: _('Upgrade'),
		install: _('Install'),
		repair: _('Repair'),
		keep: _('Keep'),
		'up-to-date': _('Up to date'),
		conflict: _('Conflict'),
		blocked: _('Blocked')
	};
	const label = labels[a] || action || '—';
	if (a === 'upgrade' || a === 'install' || a === 'repair')
		return mynet.badge(label, 'info');
	if (a === 'keep' || a === 'up-to-date')
		return mynet.badge(label, 'ok');
	if (a === 'conflict' || a === 'blocked')
		return mynet.badge(label, 'err');
	return mynet.badge(label, 'muted');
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
			E('h2', {}, _('MyNet Software Upgrade')),
			E('div', { 'class': 'cbi-map-descr' }, _('Review unified upgrade plans from mynetd, apply confirmed package updates, roll back to a previous generation, or update LuCI UI via opkg/apk without restarting VPN tunnels.')),
			E('div', { 'class': 'mn-page-toolbar' }, [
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

		// 1. Current Status Section (aligned with Go TransactionV2 + PlanV2)
		const currentGen = String(plan.generation || st.generation || '').trim();
		const activeVersion = String(st.installed_product_version || plan.installed_product_version || st.current_version || '').trim();
		const prevGen = String(st.previous || '').trim();
		const phase = st.phase || st.last_result || (st.pending_rollback ? 'PENDING_ROLLBACK' : 'IDLE');
		const lastError = st.reason || st.last_error || '';
		const statusRows = [
			[_('Active Version'), activeVersion ? mynet.mono(activeVersion) : '—'],
			[_('Active Generation'), currentGen ? mynet.mono(currentGen) : '—'],
			[_('Upgrade State'), statusRes.ok ? phaseBadge(phase) : '—'],
			[_('Channel'), mynet.mono(plan.channel || st.channel || '—')],
			[_('Rollback Target'), prevGen ? mynet.mono(prevGen) : statusRes.ok ? _('None') : '—']
		];
		if (lastError) {
			statusRows.push([_('Last Error'), E('span', { 'class': 'mn-text-err' }, String(lastError))]);
		}

		const statusActions = [];
		if (prevGen && currentGen) {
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
							// ExecutorV2.Rollback expects the CURRENT active generation
							// to guard against concurrent generation changes.
							return mynet.upgradeRollback({
								generation: currentGen,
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

		const statusChildren = [mynet.kvTable(statusRows)];
		if (statusActions.length)
			statusChildren.push(mynet.actionBar(statusActions));
		nodes.push(mynet.section(_('Upgrade Status'), statusChildren));

		// 2. Unified Upgrade Plan Section (directly consuming Go PlanV2; zero frontend solver)
		if (!planRes.ok) {
			const retryPlanBtn = E('button', {
				type: 'button',
				'class': 'btn cbi-button cbi-button-action',
				click: ui.createHandlerFn(self, function(ev) {
					return mynet.withBusy(ev.currentTarget, function() {
						mynet.invalidateCache(['upgrade-plan']);
						return self.refreshView(bodyEl);
					}, _('Refreshing…'));
				})
			}, _('Retry Upgrade Plan'));
			nodes.push(mynet.section(_('Unified Upgrade Plan'), [
				mynet.daemonAlert(planRes.error),
				E('div', { 'class': 'cbi-section-descr' }, _('Local upgrade status above remains available. Retry fetching the upgrade plan once the daemon or network responds.')),
				mynet.actionBar([retryPlanBtn])
			]));
		} else {
			const changes = Array.isArray(plan.changes) ? plan.changes : [];
			const problems = Array.isArray(plan.problems) ? plan.problems : [];
			const warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
			const strategy = String(plan.strategy || 'none');
			const downloadBytes = Number(plan.download_size || 0);
			const restartSet = {};
			const restartList = [];
			changes.forEach(function(ch) {
				if (Array.isArray(ch.restart)) {
					ch.restart.forEach(function(svc) {
						if (svc && !restartSet[svc]) {
							restartSet[svc] = true;
							restartList.push(svc);
						}
					});
				}
			});
			const serviceImpact = restartList.length ? restartList.join(', ') : _('None');
			const planExpired = !!(plan.expires_at && Date.parse(plan.expires_at) <= Date.now());

			const planChildren = [
				mynet.kvTable([
					[_('Plan ID'), mynet.mono(plan.plan_id || '—')],
					[_('Download Size'), downloadBytes > 0 ? mynet.formatBytes(downloadBytes) : '0 B'],
					[_('Service Interruption Impact'), String(serviceImpact)],
					[_('Plan Conflicts'), problems.length ? mynet.badge(String(problems.length), 'err') : mynet.badge(_('None'), 'ok')]
				])
			];

			if (problems.length) {
				planChildren.push(E('div', { 'class': 'alert-message error' }, [
					E('strong', {}, _('Upgrade blocked by compatibility conflicts: ')),
					E('span', {}, problems.map(function(c) { return typeof c === 'string' ? c : (c.message || c.reason || JSON.stringify(c)); }).join('; '))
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
			const bodyRows = changes.length ? changes.map(function(ch) {
				const act = strategy === 'repair' ? 'repair' : (ch.from ? 'upgrade' : 'install');
				return E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, mynet.mono(ch.package || '—')),
					E('div', { 'class': 'td left' }, mynet.mono(ch.from || '—')),
					E('div', { 'class': 'td left' }, mynet.mono(ch.to || '—')),
					E('div', { 'class': 'td left' }, actionBadge(act)),
					E('div', { 'class': 'td left' }, ch.size != null ? mynet.formatBytes(ch.size) : '—')
				]);
			}) : [mynet.emptyRow(5, _('All managed packages are up to date.'))];

			planChildren.push(mynet.tableWrap([headerRow].concat(bodyRows)));

			const executableStrategy = (strategy === 'components' || strategy === 'repair');
			const canApply = executableStrategy && changes.length > 0 && problems.length === 0 && !planExpired && !!(plan.plan_id) && !!currentGen;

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
									generation: currentGen,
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
		}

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
