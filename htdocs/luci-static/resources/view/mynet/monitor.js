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
			mynet.cachedSafe('remote-monitor', mynet.raw.remoteMonitor, 5000, opts),
			mynet.cachedSafe('status', mynet.raw.status, 5000, opts)
		]).then(function(r) {
			return { remoteMonitor: r[0], status: r[1] };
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
		if (!data.remoteMonitor.ok)
			return mynet.daemonAlert(data.remoteMonitor.error);

		const rm = data.remoteMonitor.data || {};
		const rmEnabled = !!rm.enabled;
		const statusOk = !!(data.status && data.status.ok);
		const status = statusOk ? (data.status.data || {}) : {};
		const gw = status.gateway || {};

		const rmEnableChk = E('input', {
			type: 'checkbox', id: 'mn-monitor-enabled',
			checked: rmEnabled ? 'checked' : null
		});

		const rmSaveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const enabled = !!rmEnableChk.checked;
				if (enabled === rmEnabled) {
					mynet.notify(_('No changes to save.'), 'info');
					return;
				}
				rmEnableChk.disabled = true;
				return mynet.withBusy(ev.currentTarget, () => mynet.remoteMonitorSet(enabled).then(() => {
					mynet.notify(_('Remote monitor policy updated.'), 'info');
					return this.refresh({ force: true });
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				})).finally(() => { rmEnableChk.disabled = false; });
			})
		}, _('Save & Apply'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				mynet.kvTable([
					[_('Policy'), mynet.badge(rmEnabled ? _('Allowed') : _('Disabled'), rmEnabled ? 'ok' : 'muted')],
					[_('Gateway'), E('span', { 'class': 'mn-inline' }, [
						statusOk
							? mynet.gatewayBadge(gw)
							: mynet.badge(_('Unavailable'), 'warn'),
						gw.gateway ? E('span', { 'class': 'mn-muted mn-mono' }, [String(gw.gateway)]) : ''
					])]
				]),
				E('div', { 'class': 'cbi-value mn-gap-top' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'mn-monitor-enabled' }, _('Enable Remote Monitor')),
					E('div', { 'class': 'cbi-value-field' }, [
						rmEnableChk,
						E('div', { 'class': 'cbi-value-description mn-field-desc' },
							_('Allow MyNet Cloud to collect health telemetry and dispatch remote operational commands to this router.'))
					])
				]),
				mynet.actionBar([rmSaveBtn], true)
			])
		]);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Remote Monitor')),
			E('div', { 'class': 'cbi-map-descr' }, _('Control whether this router allows remote monitoring and cloud management commands from MyNet Cloud.')),
			this._container
		]);
	}
});
