'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require mynet.rpc as mynet';

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	fetchAll: function(opts) {
		return Promise.all([
			uci.load('luci').then(() => ({ ok: true }), err => ({ ok: false, error: err })),
			mynet.cachedSafe('proxy-status', mynet.raw.proxyStatus, 5000, opts),
			mynet.cachedSafe('utc-status', mynet.raw.utcStatus, 5000, opts),
			mynet.cachedSafe('remote-monitor', mynet.raw.remoteMonitor, 10000, opts),
			mynet.smartGatewayState().catch(() => null)
		]).then(function(r) {
			return {
				uciRes: r[0],
				proxy: r[1],
				utc: r[2],
				remoteMonitor: r[3], unified: mynet.unifiedGateway(r[4])
			};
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
		if (!data.uciRes.ok)
			return mynet.daemonAlert(data.uciRes.error);
		const navSec = uci.get('luci', 'mynet_nav');
		const isShown = key => !!(navSec && String(uci.get('luci', 'mynet_nav', key) || '0') === '1');

		const proxyWrap = data.proxy && data.proxy.ok ? (data.proxy.data || {}) : null;
		const proxyEff = proxyWrap
			? ((proxyWrap.effective && proxyWrap.effective.policy) || (proxyWrap.local && proxyWrap.local.policy) || proxyWrap.policy || {})
			: null;
		const utcData = data.utc && data.utc.ok ? (data.utc.data || {}) : null;
		const rmData = data.remoteMonitor && data.remoteMonitor.ok ? (data.remoteMonitor.data || {}) : null;

		const items = [
			{
				key: 'proxy',
				title: _('Proxy Split-Routing'),
				desc: _('Configure transparent gateway proxy role, traffic split mode, exit nodes, and gateway DNS / DoH handling.'),
				statusBadge: proxyEff
					? mynet.badge(proxyEff.enabled ? _('Enabled') : _('Disabled'), proxyEff.enabled ? 'ok' : 'muted')
					: mynet.badge(_('Unavailable'), 'warn'),
				shown: isShown('proxy'),
				url: L.url('admin', 'services', 'mynet', 'proxy')
			},
			{
				key: 'utc',
				title: _('UTC Acceleration'),
				desc: _('Configure global UTC TCP acceleration, per-peer acceleration intents, and personal UTC Relay Edge bandwidth sharing.'),
				statusBadge: utcData
					? mynet.badge(utcData.enabled ? _('Enabled') : _('Disabled'), utcData.enabled ? 'ok' : 'muted')
					: mynet.badge(_('Unavailable'), 'warn'),
				shown: isShown('utc'),
				url: L.url('admin', 'services', 'mynet', 'utc')
			},
			{
				key: 'monitor',
				title: _('Remote Monitor'),
				desc: _('Control whether this router allows remote monitoring and cloud management commands from MyNet Cloud.'),
				statusBadge: rmData
					? mynet.badge(rmData.enabled ? _('Allowed') : _('Disabled'), rmData.enabled ? 'ok' : 'muted')
					: mynet.badge(_('Unavailable'), 'warn'),
				shown: isShown('monitor'),
				url: L.url('admin', 'services', 'mynet', 'monitor')
			}
		];

		if (data.unified) items.splice(0, 1);
		const controls = {};
		const rows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th left' }, _('Plugin')),
				E('div', { 'class': 'th left mn-col-md' }, _('Runtime Status')),
				E('div', { 'class': 'th left mn-col-md' }, _('Top Navigation')),
				E('div', { 'class': 'th left mn-col-sm' }, _('Action'))
			])
		];

		items.forEach(item => {
			const chk = E('input', {
				type: 'checkbox',
				checked: item.shown ? 'checked' : null
			});
			controls[item.key] = chk;

			const actionEl = item.shown
				? E('a', { 'class': 'btn cbi-button cbi-button-action mn-btn-sm', href: item.url }, _('Open'))
				: mynet.badge(_('Hidden'), 'muted');

			rows.push(E('div', { 'class': item.shown ? 'tr mn-row-active' : 'tr' }, [
				E('div', { 'class': 'td left' }, [
					E('div', { 'class': 'mn-stack' }, [
						E('strong', {}, item.title),
						E('span', { 'class': 'mn-muted' }, item.desc)
					])
				]),
				E('div', { 'class': 'td left' }, [item.statusBadge]),
				E('div', { 'class': 'td left' }, [
					E('label', { 'class': 'mn-check-label' }, [
						chk,
						E('span', {}, _('Show Tab'))
					])
				]),
				E('div', { 'class': 'td left' }, [actionEl])
			]));
		});

		const saveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			click: ui.createHandlerFn(this, function(ev) {
				const changed = items.filter(item => !!controls[item.key].checked !== item.shown);
				if (!changed.length) {
					mynet.notify(_('No changes to save.'), 'info');
					return;
				}
				return mynet.withBusy(ev.currentTarget, () => {
					if (!uci.get('luci', 'mynet_nav'))
						uci.add('luci', 'mynet_nav', 'mynet_nav');
					changed.forEach(item => {
						uci.set('luci', 'mynet_nav', item.key, controls[item.key].checked ? '1' : '0');
					});
					return uci.save()
						.then(() => uci.changes())
						.then(changes => {
							ui.changes.renderChangeIndicator(changes);
							if (ui.menu && typeof ui.menu.flushCache === 'function')
								ui.menu.flushCache();
							// LuCI applies the entire session. Keep unrelated edits for explicit review.
							const pending = Object.keys(changes).filter(key => changes[key].length);
							if (!pending.length)
								return;
							if (pending.some(key => key !== 'luci' || changes[key].some(row => row[1] !== 'mynet_nav')))
								return ui.changes.displayChanges();
							return ui.changes.apply(true);
						})
						.catch(err => {
							mynet.notify(mynet.formatError(err), 'error');
						});
				});
			})
		}, _('Save Navigation Settings'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'mn-card-body' }, [
				E('div', { 'class': 'cbi-section-descr' }, _('Toggle which plugin views appear in the top navigation bar. Hiding a tab only removes it from navigation and does not change its runtime configuration.')),
				mynet.tableWrap(rows),
				mynet.actionBar([saveBtn], true)
			])
		]);
	},

	render: function(data) {
		this._container = E('div', {}, this.buildContent(data));
		return E('div', { 'class': 'cbi-map mn-page' }, [
			E('h2', {}, _('MyNet Plugins')),
			E('div', { 'class': 'cbi-map-descr' }, _('Manage plugin tab visibility in the top navigation bar and inspect live plugin status.')),
			this._container
		]);
	}
});
