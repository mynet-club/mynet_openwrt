'use strict';
'require view';
'require dom';
'require ui';
'require mynet.rpc as mynet';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			mynet.cachedSafe('status', mynet.raw.status, 5000),
			mynet.safe(mynet.raw.logs, '100')
		]).then(function(r) {
			return { status: r[0], logs: r[1] };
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
		return JSON.stringify(d, null, 2);
	},

	render: function(data) {
		this._activeTab = 'service';

		const logPre = E('pre', {
			style: 'max-height:360px;overflow:auto;padding:10px;background:#1e1e1e;color:#d4d4d4;border-radius:4px;font-size:12px;white-space:pre-wrap;'
		}, this.formatLogs(data.logs));

		const linesSelect = E('select', { 'class': 'cbi-input-select', style: 'width:auto;' }, [
			E('option', { value: '50' }, '50'),
			E('option', { value: '100', selected: true }, '100'),
			E('option', { value: '200' }, '200'),
			E('option', { value: '500' }, '500')
		]);

		const reloadLogs = () => {
			return mynet.safe(mynet.raw.logs, linesSelect.value).then(res => {
				logPre.textContent = this.formatLogs(res);
			});
		};

		const svcButton = (action, label, cls) => E('button', {
			'class': 'btn cbi-button ' + cls,
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.service(action).then(() => {
					mynet.notify(label + ': ' + _('succeeded'), 'info');
					return reloadLogs();
				}).catch(err => {
					mynet.notify(label + ': ' + mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, label);

		const servicePanel = [
			E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;padding:8px 0;' }, [
				svcButton('start', _('Start'), 'cbi-button-positive'),
				svcButton('stop', _('Stop'), 'cbi-button-reset'),
				svcButton('reload', _('Reload'), 'cbi-button-neutral'),
				svcButton('restart', _('Restart'), 'cbi-button-action')
			])
		];

		// Route management controls
		const actionSel = E('select', { 'class': 'cbi-input-select', style: 'width:auto;' }, [
			E('option', { value: 'add' }, _('Add Route')),
			E('option', { value: 'del' }, _('Delete Route'))
		]);
		const destInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: '10.88.0.0/24' });
		const viaInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: '10.182.0.1' });
		const devInput = E('input', { type: 'text', 'class': 'cbi-input-text', placeholder: 'gnb_tun_16' });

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
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.routeManage({
					action: actionSel.value,
					dest: dest,
					via: via,
					dev: dev
				}).then(() => {
					mynet.notify(_('Kernel route updated (runtime only).'), 'info');
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Execute Route Change'));

		const routeApplyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			style: 'margin-left:8px;',
			click: ui.createHandlerFn(this, function(ev) {
				const btn = ev.currentTarget;
				btn.disabled = true;
				return mynet.routeApply().then(() => {
					mynet.notify(_('Applied configured OS routes and firewall rules.'), 'info');
				}).catch(err => {
					mynet.notify(mynet.formatError(err), 'error');
				}).finally(() => { btn.disabled = false; });
			})
		}, _('Apply All Configured Routes'));

		const routesPanel = [
			E('p', { 'class': 'cbi-section-descr' }, _('Manual route changes apply to the current kernel runtime only and are not persisted across config re-applies.')),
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
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, ''),
				E('div', { 'class': 'cbi-value-field' }, [routeSubmitBtn, routeApplyBtn])
			])
		];

		const refreshLogBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			style: 'margin-left:8px;',
			click: ui.createHandlerFn(this, reloadLogs)
		}, _('Refresh Logs'));

		const logsPanel = [
			E('div', { style: 'margin-bottom:8px;display:flex;align-items:center;gap:8px;' }, [
				E('span', {}, _('Lines:')),
				linesSelect,
				refreshLogBtn
			]),
			logPre
		];

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('MyNet Operations')),
			E('div', { 'class': 'cbi-map-descr' }, _('Control VPN service lifecycle, manage runtime kernel routes, and inspect daemon logs.')),
			!data.status.ok ? mynet.daemonAlert(data.status.error) : '',
			mynet.tabs([
				{ key: 'service', label: _('VPN Service Control'), content: servicePanel },
				{ key: 'routes', label: _('Kernel Routes'), content: routesPanel },
				{ key: 'logs', label: _('Daemon Logs'), content: logsPanel }
			], this._activeTab, key => { this._activeTab = key; })
		]);
	}
});
