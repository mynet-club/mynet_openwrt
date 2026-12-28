'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

const TRACK_STORAGE_KEY = 'mynet_upgrade_track_v1';
const TRACK_MAX_AGE_MS = 10 * 60 * 1000;
const TRACK_POLL_INTERVAL_MS = 2000;

const ACTIVE_PHASES = {
	QUEUED: true,
	RUNNING: true,
	DOWNLOADING: true,
	VERIFYING: true,
	APPLYING: true,
	ROLLING_BACK: true
};

const TERMINAL_PHASES = {
	COMMITTED: true,
	ROLLED_BACK: true,
	FAILED: true,
	ERROR: true
};

function makeIdempotencyKey(prefix) {
	return prefix + '-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
}

function readTrackState() {
	try {
		if (typeof sessionStorage === 'undefined')
			return null;
		const raw = sessionStorage.getItem(TRACK_STORAGE_KEY);
		if (!raw)
			return null;
		const parsed = JSON.parse(raw);
		if (!parsed || !parsed.startedAt || (Date.now() - parsed.startedAt) > TRACK_MAX_AGE_MS) {
			sessionStorage.removeItem(TRACK_STORAGE_KEY);
			return null;
		}
		return parsed;
	} catch (e) {
		return null;
	}
}

function writeTrackState(state) {
	try {
		if (typeof sessionStorage === 'undefined')
			return;
		if (!state)
			sessionStorage.removeItem(TRACK_STORAGE_KEY);
		else
			sessionStorage.setItem(TRACK_STORAGE_KEY, JSON.stringify(state));
	} catch (e) {
		/* ignore storage quota / private mode */
	}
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
		APPLYING: _('Applying'),
		ROLLING_BACK: _('Rolling Back'),
		ROLLED_BACK: _('Rolled Back'),
		PENDING_ROLLBACK: _('Pending Rollback'),
		FAILED: _('Failed'),
		ERROR: _('Error')
	};
	const label = labels[p] || phase || _('Unknown');
	if (p === 'COMMITTED' || p === 'READY' || p === 'IDLE' || p === 'OK')
		return mynet.badge(label, 'ok');
	if (ACTIVE_PHASES[p])
		return mynet.badge(label, 'info');
	if (p === 'ROLLED_BACK' || p === 'PENDING_ROLLBACK')
		return mynet.badge(label, 'warn');
	if (p === 'FAILED' || p === 'ERROR')
		return mynet.badge(label, 'err');
	return mynet.badge(label, 'muted');
}

function phaseHintText(phase, reconnecting, kind) {
	if (reconnecting)
		return _('Waiting for mynetd to restart and verify the active generation…');
	const p = String(phase || '').toUpperCase();
	if (p === 'DOWNLOADING')
		return _('Downloading signed packages from release server…');
	if (p === 'VERIFYING')
		return _('Verifying package signatures and checksums…');
	if (p === 'APPLYING')
		return _('Applying package changes and reloading managed services…');
	if (p === 'ROLLING_BACK')
		return _('Rolling back packages to the previous generation…');
	if (p === 'QUEUED' || p === 'RUNNING')
		return kind === 'rollback'
			? _('Rollback is executing via mynet-updater…')
			: _('Upgrade is executing via mynet-updater…');
	return _('Waiting for updater status confirmation…');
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

function isActivePhase(phase) {
	return !!ACTIVE_PHASES[String(phase || '').toUpperCase()];
}

function isTerminalPhase(phase) {
	return !!TERMINAL_PHASES[String(phase || '').toUpperCase()];
}

return view.extend({
	load: function() {
		// Fast first paint: only block view mount on local /upgrade/status (~40ms).
		// Remote /upgrade/plan is fetched asynchronously after render so slow WAN
		// manifest checks never block opening the page.
		return this.loadStatus(false);
	},

	loadStatus: function(force) {
		return mynet.cachedSafe('upgrade-status', mynet.raw.upgradeStatus, force ? 0 : 3000, { force }).then(res => {
			// Legacy installations have no transaction record. The daemon version
			// is useful here, but is not an installed product version or generation.
			if (!res.ok || res.data || !mynet.raw.status)
				return res;
			return mynet.cachedSafe('status', mynet.raw.status, 5000, { force }).then(status =>
				Object.assign({}, res, { daemonVersion: status.ok && status.data && status.data.version }));
		});
	},

	render: function(statusRes) {
		const self = this;
		self._statusRes = statusRes || { ok: false, data: null, error: null };
		self._planState = { status: 'loading', res: null };
		self._track = readTrackState();
		self._trackReconnecting = false;
		self._pollTimer = null;
		self._planReqSeq = 0;

		const st = (self._statusRes.ok && self._statusRes.data) ? self._statusRes.data : {};
		if (!self._track && isActivePhase(st.phase)) {
			self._track = {
				kind: String(st.phase || '').toUpperCase() === 'ROLLING_BACK' ? 'rollback' : 'upgrade',
				prevGen: String(st.generation || '').trim(),
				startedAt: Date.now()
			};
			writeTrackState(self._track);
		}

		const checkBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(self, function(ev) {
				return mynet.withBusy(ev.currentTarget, function() {
					return self.checkPlan(bodyEl, { force: true });
				}, _('Checking…'));
			})
		}, _('Check for Updates'));

		const refreshBtn = E('button', {
			type: 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			click: ui.createHandlerFn(self, function(ev) {
				return mynet.withBusy(ev.currentTarget, function() {
					return self.refreshView(bodyEl);
				}, _('Refreshing…'));
			})
		}, _('Refresh'));

		const container = E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Software Upgrade')),
			E('div', { 'class': 'cbi-map-descr' }, _('Review unified upgrade plans from mynetd, apply confirmed package updates, roll back to a previous generation, or update LuCI UI via opkg/apk without restarting VPN tunnels.')),
			E('div', { 'class': 'mn-page-toolbar' }, [checkBtn, refreshBtn])
		]);

		const bodyEl = E('div', {});
		self._bodyEl = bodyEl;
		self.rerender(bodyEl);
		container.appendChild(bodyEl);

		if (self._track) {
			self.scheduleTrackPoll(bodyEl);
		} else if (self._statusRes.ok) {
			self.checkPlan(bodyEl, { force: false });
		} else {
			// Status failed (e.g. mynetd stopped); do not leave plan stuck in loading.
			self._planState = { status: 'error', res: self._statusRes };
			self.rerender(bodyEl);
		}

		return container;
	},

	rerender: function(bodyEl) {
		const target = bodyEl || this._bodyEl;
		if (!target)
			return;
		dom.content(target, this.buildBody(this._statusRes, this._planState, target));
	},

	checkPlan: function(bodyEl, opts) {
		const self = this;
		const force = !!(opts && opts.force);
		const seq = ++self._planReqSeq;
		if (force && typeof mynet.invalidateCache === 'function')
			mynet.invalidateCache(['upgrade-plan']);
		self._planState = { status: 'loading', res: null };
		self.rerender(bodyEl);

		// Never cache a pending preview. RPC handlers return immediately
		// while mynetd checks signed indexes outside the rpcd event loop.
		const deadline = Date.now() + 40000;
		const read = () => mynet.cachedSafe('upgrade-plan',
			function() { return mynet.raw.upgradePlan('', '', '1'); },
			0, { force: true }).then(function(result) {
				if (seq !== self._planReqSeq || !result.ok || !result.data || result.data.checking !== true)
					return result;
				if (Date.now() >= deadline)
					return { ok: false, error: { error: 'timeout' } };
				return new Promise(resolve => setTimeout(resolve, 750)).then(() =>
					seq === self._planReqSeq ? read() : result);
			});
		return read().then(function(planRes) {
			if (seq !== self._planReqSeq)
				return planRes;
			self._planState = {
				status: planRes && planRes.ok ? 'ready' : 'error',
				res: planRes
			};
			self.rerender(bodyEl);
			return planRes;
		});
	},

	refreshView: function(bodyEl) {
		const self = this;
		if (typeof mynet.invalidateCache === 'function')
			mynet.invalidateCache(['upgrade-status', 'upgrade-plan']);
		return self.loadStatus(true).then(function(statusRes) {
			self._statusRes = statusRes;
			if (!statusRes.ok) {
				self._planState = { status: 'error', res: statusRes };
				self.rerender(bodyEl);
				return statusRes;
			}
			return self.checkPlan(bodyEl, { force: true });
		});
	},

	startTracking: function(kind, prevGen, bodyEl) {
		const self = this;
		self._track = {
			kind: kind || 'upgrade',
			prevGen: String(prevGen || '').trim(),
			startedAt: Date.now()
		};
		self._trackReconnecting = false;
		writeTrackState(self._track);
		self.rerender(bodyEl);
		self.scheduleTrackPoll(bodyEl);
	},

	stopTracking: function() {
		if (this._pollTimer != null && typeof clearTimeout === 'function') {
			clearTimeout(this._pollTimer);
		}
		this._pollTimer = null;
		this._track = null;
		this._trackReconnecting = false;
		writeTrackState(null);
	},

	scheduleTrackPoll: function(bodyEl) {
		const self = this;
		if (!self._track || typeof setTimeout !== 'function')
			return;
		if (self._pollTimer != null && typeof clearTimeout === 'function')
			clearTimeout(self._pollTimer);
		self._pollTimer = setTimeout(function() {
			self._pollTimer = null;
			self.pollTrackOnce(bodyEl);
		}, TRACK_POLL_INTERVAL_MS);
	},

	pollTrackOnce: function(bodyEl) {
		const self = this;
		if (!self._track)
			return Promise.resolve();
		if ((Date.now() - self._track.startedAt) > TRACK_MAX_AGE_MS) {
			self.stopTracking();
			mynet.notify(_('Upgrade status tracking timed out. Click Refresh to check current state.'), 'warning');
			self.rerender(bodyEl);
			return Promise.resolve();
		}

		return mynet.cachedSafe('upgrade-status', mynet.raw.upgradeStatus, 0, { force: true }).then(function(res) {
			if (!self._track)
				return;
			if (!res || !res.ok) {
				// Expected transient disconnect while mynet-updater restarts mynetd.
				self._trackReconnecting = true;
				self.rerender(bodyEl);
				self.scheduleTrackPoll(bodyEl);
				return;
			}

			self._trackReconnecting = false;
			self._statusRes = res;
			const st = res.data || {};
			const phase = String(st.phase || '').toUpperCase();
			const curGen = String(st.generation || '').trim();
			const genChanged = !!(self._track.prevGen && curGen && curGen !== self._track.prevGen);

			if (isActivePhase(phase)) {
				self.rerender(bodyEl);
				self.scheduleTrackPoll(bodyEl);
				return;
			}

			if (genChanged || isTerminalPhase(phase)) {
				const kind = self._track.kind;
				self.stopTracking();
				if (phase === 'FAILED' || phase === 'ERROR') {
					const reason = st.reason || st.last_error || _('Operation failed');
					mynet.notify(String(reason), 'error');
				} else if (phase === 'ROLLED_BACK' || kind === 'rollback') {
					mynet.notify(_('Rollback completed. Active generation updated.'), 'info');
				} else {
					mynet.notify(_('Upgrade completed successfully.'), 'info');
				}
				self.rerender(bodyEl);
				self.checkPlan(bodyEl, { force: true });
				return;
			}

			self.rerender(bodyEl);
			self.scheduleTrackPoll(bodyEl);
		});
	},

	buildTrackBanner: function(st) {
		const track = this._track;
		if (!track)
			return null;
		const phase = st.phase || 'QUEUED';
		const title = track.kind === 'rollback'
			? _('Rollback in Progress')
			: _('Upgrade in Progress');
		const hint = phaseHintText(phase, this._trackReconnecting, track.kind);
		const pct = Number(st.progress);
		const hasPct = isFinite(pct) && pct > 0 && pct <= 100 && !this._trackReconnecting;

		return E('div', { 'class': 'mn-upgrade-banner' }, [
			E('div', { 'class': 'mn-upgrade-banner-head' }, [
				E('span', { 'class': 'mn-upgrade-banner-title' }, title),
				this._trackReconnecting ? mynet.badge(_('Reconnecting'), 'warn') : phaseBadge(phase)
			]),
			E('div', { 'class': 'mn-upgrade-banner-sub' }, hint),
			E('div', { 'class': 'mn-progress-track' }, [
				hasPct
					? E('div', { 'class': 'mn-progress-bar', style: 'width:' + Math.round(pct) + '%;' })
					: E('div', { 'class': 'mn-progress-bar mn-progress-indeterminate' })
			])
		]);
	},

	buildComponentsTable: function(st) {
		const comps = Array.isArray(st.manifest_components) ? st.manifest_components : [];
		if (!comps.length)
			return null;
		const headerRow = E('div', { 'class': 'tr table-titles' }, [
			E('div', { 'class': 'th left' }, _('Component')),
			E('div', { 'class': 'th left' }, _('Installed Version')),
			E('div', { 'class': 'th left' }, _('Status'))
		]);
		const rows = comps.map(function(c) {
			const aligned = c && c.aligned === true;
			const targetVer = c && c.target_version ? String(c.target_version) : '';
			const actualVer = c && c.actual_version ? String(c.actual_version) : '—';
			const statusNode = aligned
				? mynet.badge(_('Up to date'), 'ok')
				: mynet.badge(targetVer ? (_('Update') + ' → ' + targetVer) : _('Pending'), 'info');
			return E('div', { 'class': 'tr' }, [
				E('div', { 'class': 'td left' }, mynet.mono(c && c.name ? c.name : '—')),
				E('div', { 'class': 'td left' }, mynet.mono(actualVer)),
				E('div', { 'class': 'td left' }, statusNode)
			]);
		});
		return mynet.tableWrap([headerRow].concat(rows));
	},

	buildBody: function(statusRes, planState, bodyEl) {
		const self = this;
		const nodes = [];
		const pState = planState || { status: 'loading', res: null };
		const planRes = pState.res || { ok: false, data: null, error: null };

		// During active update tracking, keep rendering the banner even if mynetd
		// is momentarily unreachable while restarting.
		if (!statusRes.ok && !self._track) {
			nodes.push(mynet.daemonAlert(statusRes.error || planRes.error));
			return nodes;
		}

		const st = (statusRes.ok && statusRes.data) ? statusRes.data : {};
		const plan = (planRes.ok && planRes.data) ? planRes.data : {};

		const banner = self.buildTrackBanner(st);
		if (banner)
			nodes.push(banner);

		// 1. Current Status Section (aligned with Go TransactionV2 + PlanV2)
		const currentGen = String(st.generation || plan.generation || '').trim();
		const stalePlan = !!(st.generation && plan.generation && String(st.generation) !== String(plan.generation));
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
		if (!activeVersion && statusRes.daemonVersion)
			statusRows[0] = [_('Running mynetd version'), mynet.mono(statusRes.daemonVersion)];
		if (lastError) {
			statusRows.push([_('Last Error'), E('span', { 'class': 'mn-err-text' }, [String(lastError)])]);
		}

		const statusActions = [];
		if (prevGen && currentGen) {
			statusActions.push(E('button', {
				type: 'button',
				'class': 'btn cbi-button cbi-button-reset',
				disabled: self._track ? 'disabled' : null,
				click: ui.createHandlerFn(self, function(ev) {
					const btn = ev.currentTarget;
					return mynet.confirmAction(
						_('Confirm Rollback'),
						_('Roll back MyNet packages to previous generation ') + prevGen + _('. Managed services will briefly restart. Continue?'),
						_('Rollback Now'),
						'danger'
					).then(function(ok) {
						if (!ok || self._track || self._statusRes !== statusRes)
							return;
						return mynet.withBusy(btn, function() {
							// ExecutorV2.Rollback expects the CURRENT active generation
							// to guard against concurrent generation changes.
							return mynet.upgradeRollback({
								generation: currentGen,
								idempotency_key: makeIdempotencyKey('luci-rb'),
								confirmed: true
							}).then(function() {
								mynet.notify(_('Rollback started. Tracking live status…'), 'info');
								self.startTracking('rollback', currentGen, bodyEl);
							}, function(err) {
								mynet.notify(mynet.formatError(err), 'error');
							});
						}, _('Working...'));
					});
				})
			}, _('Rollback to Previous Generation')));
		}

		const statusChildren = [mynet.kvTable(statusRows)];
		const compTable = self.buildComponentsTable(st);
		if (compTable) {
			statusChildren.push(mynet.groupTitle(_('Installed Components'), false));
			statusChildren.push(compTable);
		}
		if (statusActions.length)
			statusChildren.push(mynet.actionBar(statusActions));
		nodes.push(mynet.section(_('Upgrade Status'), statusChildren));

		// 2. Unified Upgrade Plan Section (async non-blocking; zero frontend solver)
		if (pState.status === 'loading') {
			nodes.push(mynet.section(_('Available Updates'), [
				E('div', { 'class': 'mn-upgrade-inline-loading' }, [
					E('div', {}, _('Checking for updates from release server…')),
					E('div', { 'class': 'mn-progress-track' }, [
						E('div', { 'class': 'mn-progress-bar mn-progress-indeterminate' })
					])
				])
			]));
		} else if (!planRes.ok) {
			const retryPlanBtn = E('button', {
				type: 'button',
				'class': 'btn cbi-button cbi-button-action',
				click: ui.createHandlerFn(self, function(ev) {
					return mynet.withBusy(ev.currentTarget, function() {
						return self.checkPlan(bodyEl, { force: true });
					}, _('Checking…'));
				})
			}, _('Retry Upgrade Plan'));
			nodes.push(mynet.section(_('Available Updates'), [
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
			const peakBytes = Number(plan.peak_space || 0);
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
			// A Go zero timestamp on a no-op plan means no deadline was issued.
			// A real change with an invalid or past deadline remains blocked.
			const emptyDeadline = !changes.length && plan.expires_at === '0001-01-01T00:00:00Z';
			const expired = () => !!plan.expires_at && !emptyDeadline && !(Date.parse(plan.expires_at) > Date.now());
			const planExpired = stalePlan || expired();
			const unknown = plan.availability === 'unknown' || (changes.length === 0 && plan.availability !== 'current');
			const noChanges = changes.length === 0 && problems.length === 0 && !planExpired;

			// A legacy installation has no v2 generation receipt. A verified
			// catalogue still cannot authorize an in-place upgrade.
			const verified = Object.keys(plan.index_digests || {}).filter(key =>
				/^[0-9a-f]{64}$/.test(plan.index_digests[key]));
			if (!changes.length && problems.length && !currentGen && plan.install_mode === 'legacy' &&
				plan.availability === 'updates_available' && verified.length) {
				nodes.push(mynet.section(_('Available Updates'), [
					mynet.kvTable([
						[_('Package indexes'), E('span', { 'class': 'mn-inline' }, [
							mynet.badge(_('Signature verified'), 'ok'), mynet.mono(verified.sort().join(', '))
						])],
						[_('Installation type'), _('Legacy installation without a v2 receipt')]
					]),
					E('div', { 'class': 'alert-message warning mn-gap-top' }, [
						E('span', {}, _('Updates were found, but this installation has no compatible upgrade plan. Automatic installation is unavailable.')),
						E('div', {}, [problems.concat(warnings).map(item =>
							typeof item === 'string' ? item : (item.message || item.reason || JSON.stringify(item))).join(' · ')])
					])
				]));
			} else if (noChanges) {
				const upChildren = [
					E('div', { 'class': 'mn-upgrade-uptodate' }, [
						E('div', { 'class': 'mn-inline' }, [
							unknown ? mynet.badge(_('Unknown'), 'warn') : mynet.badge(_('Up to date'), 'ok'),
							E('span', {}, unknown ? _('Unable to verify updates. Check the package index and retry.') : _('All managed packages are up to date.'))
						]),
						E('button', {
							type: 'button',
							'class': 'btn cbi-button cbi-button-neutral mn-btn-sm',
							click: ui.createHandlerFn(self, function(ev) {
								return mynet.withBusy(ev.currentTarget, function() {
									return self.checkPlan(bodyEl, { force: true });
								}, _('Checking…'));
							})
						}, _('Check for Updates'))
					])
				];
				if (warnings.length) {
					upChildren.push(E('div', { 'class': 'alert-message warning mn-gap-top' }, [
						E('strong', {}, _('Warnings: ')),
						E('span', {}, [warnings.map(function(w) { return typeof w === 'string' ? w : (w.message || JSON.stringify(w)); }).join('; ')])
					]));
				}
				nodes.push(mynet.section(_('Available Updates'), upChildren));
			} else {
				const planRows = [
					[_('Download Size'), downloadBytes > 0 ? mynet.formatBytes(downloadBytes) : '0 B'],
					[_('Service Interruption Impact'), String(serviceImpact)],
					[_('Plan Conflicts'), problems.length ? mynet.badge(String(problems.length), 'err') : mynet.badge(_('None'), 'ok')]
				];
				if (peakBytes > 0) {
					planRows.splice(1, 0, [_('Peak Disk Space'), mynet.formatBytes(peakBytes)]);
				}
				if (planExpired) {
					planRows.push([_('Plan Validity'), mynet.badge(_('Expired'), 'warn')]);
				}

				const planChildren = [mynet.kvTable(planRows)];

				if (planExpired) {
					planChildren.push(E('div', { 'class': 'alert-message warning' }, [
						E('strong', {}, _('Plan expired: ')),
						E('span', {}, _('Click Check for Updates to fetch a fresh upgrade plan before applying.'))
					]));
				}
				if (problems.length) {
					planChildren.push(E('div', { 'class': 'alert-message error' }, [
						E('strong', {}, _('Upgrade blocked by compatibility conflicts: ')),
						E('span', {}, [problems.map(function(c) { return typeof c === 'string' ? c : (c.message || c.reason || JSON.stringify(c)); }).join('; ')])
					]));
				}
				if (warnings.length) {
					planChildren.push(E('div', { 'class': 'alert-message warning' }, [
						E('strong', {}, _('Warnings: ')),
						E('span', {}, [warnings.map(function(w) { return typeof w === 'string' ? w : (w.message || JSON.stringify(w)); }).join('; ')])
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
				}) : [];

				if (bodyRows.length)
					planChildren.push(mynet.tableWrap([headerRow].concat(bodyRows)));

				const executableStrategy = (strategy === 'components' || strategy === 'repair');
				const canApply = !unknown && !self._track && executableStrategy && changes.length > 0 && problems.length === 0 && !planExpired && !!(plan.plan_id) && !!currentGen;

				planChildren.push(mynet.actionBar([
					E('button', {
						type: 'button',
						'class': 'btn cbi-button cbi-button-action',
						disabled: canApply ? null : 'disabled',
						click: ui.createHandlerFn(self, function(ev) {
							const btn = ev.currentTarget;
							if (!canApply || self._track)
								return;
							const summary = _('Apply upgrade plan ') + String(plan.plan_id) +
								_(' (download: ') + mynet.formatBytes(downloadBytes) +
								_(', service impact: ') + String(serviceImpact) + _('). Continue?');
							return mynet.confirmAction(
								_('Confirm Package Upgrade'),
								summary,
								_('Apply Upgrade'),
								'primary'
							).then(function(ok) {
								if (!ok || self._track)
									return;
								if (expired() || self._planState !== pState) {
									mynet.notify(_('Click Check for Updates to fetch a fresh upgrade plan before applying.'), 'warning');
									return;
								}
								return mynet.withBusy(btn, function() {
									return mynet.upgradeRun({
										plan_id: String(plan.plan_id),
										generation: currentGen,
										idempotency_key: makeIdempotencyKey('luci-upd'),
										channel: String(plan.channel || st.channel || ''),
										confirmed: true
									}).then(function() {
										mynet.notify(_('Upgrade started. Tracking live status…'), 'info');
										self.startTracking('upgrade', currentGen, bodyEl);
									}, function(err) {
										mynet.notify(mynet.formatError(err), 'error');
									});
								}, _('Working...'));
							});
						})
					}, _('Apply Confirmed Upgrade'))
				]));

				nodes.push(mynet.section(_('Available Updates'), planChildren));
			}
		}

		// 3. LuCI Native Package Manager Upgrade Section (never restarts tunnel services)
		nodes.push(mynet.section(_('LuCI Interface Package'), [
			E('p', {}, _('LuCI interface resources (luci-app-mynet) are updated strictly via OpenWrt native package manager (opkg/apk) and will not restart VPN tunnel services.')),
			mynet.actionBar([
				E('button', {
					type: 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					disabled: self._track ? 'disabled' : null,
					click: ui.createHandlerFn(self, function(ev) {
						const btn = ev.currentTarget;
						return mynet.confirmAction(
							_('Upgrade LuCI Interface'),
							_('Run opkg/apk upgrade for luci-app-mynet only. Existing VPN tunnels will remain running without interruption. Continue?'),
							_('Upgrade LuCI'),
							'primary'
						).then(function(ok) {
							if (!ok || self._track)
								return;
							return mynet.withBusy(btn, function() {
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
