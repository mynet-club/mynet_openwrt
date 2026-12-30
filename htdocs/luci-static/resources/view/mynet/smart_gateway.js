'use strict';
'require view';
'require dom';
'require mynet.rpc as mynet';

const ranges = {
	local: _('Local internet'), smart: _('Smart routing'), all_external: _('All external traffic'),
	only_list: _('Only listed sites'), except_list: _('All except listed sites'), deny: _('Block forwarding')
};
const origins = { device: _('Device override'), group: _('Group'), default: _('Network default') };
const modes = { auto: _('Automatic'), preserve: _('Keep existing resolver'), managed: _('Managed by MyNet') };
const dnsPools = { local: _('Local'), trusted: _('Trusted') };
const dnsStates = { healthy: _('Healthy'), degraded: _('Abnormal'), abnormal: _('Abnormal'), unavailable: _('Unavailable') };
const uid = () => 'ui_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
const split = value => value.trim().split(/[，,\s]+/).filter(Boolean);
const routeable = p => p.scope !== 'local' && p.scope !== 'deny';
const listed = p => p.scope === 'only_list' || p.scope === 'except_list';
const label = p => [ranges[p.scope], routeable(p) && (p.exit.node_id || _('Automatic')), (p.targets || []).join(', ')].filter(Boolean).join(' · ');
const effective = v => v && v.policy ? [origins[v.source], label(v.policy)].join(' · ') : _('Not verified');
function formatErrorText(err) {
	const raw = err && err.message ? err.message : String(err || '');
	if (raw === 'TRIAL_EXPIRED' || raw.indexOf('(TRIAL_EXPIRED)') >= 0)
		return _('Trial expired or already finished. Refresh and try again.');
	return raw;
}
function extractTargetHost(raw) {
	const trimmed = String(raw || '').trim();
	if (!trimmed)
		throw new Error(_('Choose a device and enter a domain.'));
	if (/^[0-9a-fA-F:]+$/.test(trimmed) && trimmed.indexOf(':') >= 0)
		return trimmed.toLowerCase();
	try {
		return new URL(trimmed.indexOf('://') >= 0 ? trimmed : 'https://' + trimmed).hostname.replace(/^\[|\]$/g, '');
	} catch (e) {
		throw new Error(_('Enter a valid domain, URL, or IP address.'));
	}
}
const actions = children => E('div', { 'class': 'cbi-page-actions' }, children);
function field(title, control, description) {
	const id = uid();
	control.id = id;
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title', 'for': id }, title),
		E('div', { 'class': 'cbi-value-field' }, [control].concat(description
			? [E('div', { 'class': 'cbi-value-description' }, description)] : []))
	]);
}
function tableRow(columns, cells) {
	return E('tr', { 'class': 'tr cbi-section-table-row' }, cells.map((cell, i) =>
		E('td', { 'class': 'td', 'data-title': columns[i] }, cell ? [cell] : [])));
}
function table(columns, rows) {
	return E('table', { 'class': 'table cbi-section-table sg-table' }, [
		E('thead', {}, [E('tr', { 'class': 'tr cbi-section-table-titles' },
			columns.map(title => E('th', { 'class': 'th', scope: 'col' }, title)))]),
		E('tbody', {}, rows)
	]);
}
const layout = `
#sg-map { min-width:0; overflow-wrap:anywhere }
#sg-map fieldset.sg-form { min-width:0; padding:0; margin:0; border:0 }
#sg-map .sg-table { width:100%; table-layout:fixed }
#sg-map .sg-table .td, #sg-map .sg-table .th { white-space:normal; vertical-align:middle }
#sg-map .sg-table :is(input,select,button), #sg-map .cbi-value-field :is(input,select) { min-width:0; max-width:100%; box-sizing:border-box }
#sg-map .sg-table :is(input,select) { width:100% }
#sg-map .sg-table button { white-space:normal; height:auto }
#sg-map summary { cursor:pointer }
#sg-map summary h3 { display:inline; padding:0; margin:0 }
#sg-map summary { padding:1em }
#sg-map .sg-heading { display:flex; align-items:center; justify-content:space-between; gap:.5em }
@media (max-width: 1100px) {
	#sg-map .sg-table, #sg-map .sg-table tbody, #sg-map .sg-table .tr { display:block; width:100% }
	#sg-map .sg-table thead { display:none }
	#sg-map .sg-table .td { display:grid; grid-template-columns:32% minmax(0,1fr); gap:.5em; width:auto; text-align:left; align-items:center }
	#sg-map .sg-table .td::before { content:attr(data-title); display:block; position:static; white-space:normal; overflow-wrap:anywhere; min-width:0; width:auto; padding:0; text-align:left }
	#sg-map .sg-table .td:empty { display:none }
}`;
const section = (title, children) => E('div', { 'class': 'cbi-section' }, [E('h3', {}, title)].concat(children));
const details = (title, children, key) => E('details', { 'class': 'cbi-section', 'data-key': key || title }, [E('summary', {}, [E('h3', {}, title)])].concat(children));
function button(title, click, primary) {
	return E('button', { type: 'button', 'class': 'btn cbi-button ' + (primary ? 'cbi-button-positive' : ''), click: click }, title);
}
function input(value, title, change) {
	return E('input', { type: 'text', 'class': 'cbi-input-text', value: value || '', placeholder: title,
		'aria-label': title, input: ev => change(ev.target.value) });
}
function select(value, entries, title, change) {
	const s = E('select', { 'class': 'cbi-input-select', 'aria-label': title, change: ev => change(ev.target.value) },
		entries.map(([id, text]) => E('option', { value: id, selected: id === value ? 'selected' : null }, text)));
	if (value && !entries.some(pair => pair[0] === value))
		s.appendChild(E('option', { value: value, selected: 'selected' }, _('Unavailable') + ' · ' + value));
	return s;
}

return view.extend({
	handleSaveApply: null, handleSave: null, handleReset: null,
	load: function() {
		return mynet.smartGatewayState().catch(error => ({ error: error }));
	},
	render: function(data) {
		this.box = E('div', { id: 'sg-map', 'class': 'cbi-map' });
		this.setState(data);
		return this.box;
	},
	setState: function(data) {
		this.error = data.error ? formatErrorText(data.error) : data.intent ? '' : _('Could not verify the result. Refresh gateway status.');
		if (this.state && this.state.trial && !data.trial && data.result === 'reverted')
			this.notice = _('Previous settings restored.');
		if (!this.state || !this.state.trial || !data.trial || this.state.trial.operation_id !== data.trial.operation_id ||
			this.state.revision !== data.revision) {
			this.search = this.target = this.device = '';
			this.reason = '';
		}
		this.state = data;
		this.plan = null;
		this.draft = data.intent && JSON.parse(JSON.stringify(data.intent));
		if (this.draft) {
			this.draft.groups = this.draft.groups || [];
			this.draft.assignments = this.draft.assignments || [];
			this.draft.policies = this.draft.policies || [];
			this.draft.dns = this.draft.dns || { mode: 'auto', local: [], trusted: [], private_domains: [] };
			this.draft.dns.mode = this.draft.dns.mode || 'auto';
			if (data.gateway && data.gateway.external_dns && data.revision === 0 && !data.trial &&
				this.draft.dns.mode === 'auto' && !this.draft.policies.some(p => listed(p) || p.exit.mode === 'fixed'))
				this.draft.dns.mode = 'preserve';
			this.draft.dns.local = this.draft.dns.local || [];
			this.draft.dns.trusted = this.draft.dns.trusted || [];
			this.draft.dns.private_domains = this.draft.dns.private_domains || [];
		}
		this.draw();
	},
	act: function(fn) {
		if (this.busy) return;
		this.busy = true;
		this.error = '';
		this.notice = '';
		this.box.querySelectorAll('input,button,select').forEach(el => { el.disabled = true; });
		return Promise.resolve().then(fn).catch(err => { this.error = formatErrorText(err); this.reportError = true; })
			.finally(() => { this.busy = false; this.draw(); });
	},
	refresh: function() {
		return mynet.smartGatewayState().then(data => {
			if (!data || !data.intent) throw new Error(_('Could not verify the result. Refresh gateway status.'));
			this.setState(data);
		}).catch(err => {
			if (this.state.trial) this.state.verification = { status: 'unknown' };
			throw err;
		});
	},
	draw: function() {
		clearTimeout(this.timer);
		const s = this.state, d = this.draft, t = s.trial;
		const box = [E('style', {}, layout), E('h2', { 'class': 'sg-heading' }, [E('span', {}, _('Smart Gateway')), button(_('Refresh'), () => this.act(() => this.refresh()))])];
		const error = this.error && E('p', { 'class': 'alert-message warning', 'data-role': 'error', role: 'alert', tabindex: '-1' }, this.error);
		if (error) box.push(error);
		if (this.notice) box.push(E('p', { 'class': 'alert-message info', 'data-role': 'notice' }, this.notice));
		if (s.warning) box.push(E('p', { 'class': 'alert-message warning', 'data-role': 'warning' }, s.warning));
		if (!d) { dom.content(this.box, box); return; }
		const assignment = id => d.assignments.find(a => a.device_id === id);
		const devices = (s.devices || []).slice();
		d.assignments.forEach(a => {
			if (!devices.some(v => v.device_id === a.device_id)) devices.push({ device_id: a.device_id });
		});
		const name = id => {
			const v = devices.find(x => x.device_id === id) || {};
			return (assignment(id) || {}).alias || v.alias || (v.addresses || [])[0] || id;
		};
		let phase = _('Current settings');
		if (t) {
			const remain = t.remaining_seconds ?? s.remaining_seconds ?? Math.max(0, t.deadline - Math.floor(Date.now() / 1000));
			const finish = (action, expected, message) => this.act(() =>
				action({ operation_id: t.operation_id }).then(() => this.refresh()).then(() => {
					const current = this.state;
					if (current.trial || ((current.gateway || current.result) && current.result !== expected)) {
						if (!this.notice) throw new Error(_('Could not verify the result. Refresh gateway status.'));
						return;
					}
					this.notice = message;
				}));
			const keep = button(_('Keep settings'), () => finish(mynet.smartGatewayConfirm, 'confirmed', _('Settings saved and applied.')), true);
			const check = s.verification || {};
			const pending = remain > 0 && (!t.phase || t.phase === 'pending');
			const matches = pending && (!check.operation_id || check.operation_id === t.operation_id) &&
				(check.revision == null || check.revision === s.revision);
			const verified = matches && check.status === 'verified';
			keep.disabled = !pending || !t.operation_id || ['blocked', 'legacy'].includes((s.gateway || {}).migration) ||
				(!!(s.gateway || s.verification) && !verified);
			box.push(E('p', {}, [verified ? _('Trial verified') : matches && check.status === 'failed' ? _('Verification failed') : _('Awaiting verification'), matches && check.message].filter(Boolean).join(' · ')));
			phase = t.phase === 'recovering' ? _('Restoring previous settings') : pending ? _('Trial in progress') : _('Waiting for recovery status');
			box.push(section(phase, [
				pending ? E('p', {}, _('Test access on affected devices. Settings revert automatically at the deadline.')) : '',
				actions([E('strong', {}, remain + ' s'), keep, button(_('Restore now'), () => finish(mynet.smartGatewayRevert, 'reverted', _('Previous settings restored.')))])
			]));
			this.timer = setTimeout(() => {
				if (!this.box.isConnected || this.busy) return;
				this.act(() => this.refresh());
			}, 3000);
		}
		const gateway = s.gateway || {};
		const protection = { ready: _('Ready'), limited: _('Limited'), off: _('Disabled') };
		box.push(E('p', {}, [phase, ['blocked','legacy'].includes(gateway.migration) ? _('Unknown') : s.intent.enabled ? _('Enabled') : _('Disabled'),
			_('DNS protection'), protection[gateway.dns_protection] || _('Unknown'), gateway.message].filter(Boolean).join(' · ')));
		const blocked = ['blocked', 'legacy'].includes(gateway.migration);
		if (gateway.compatibility_editor && !t && !this.plan)
			box.push(E('a', { href: L.url('admin','services','mynet','proxy') + '#compatibility' }, _('Compatibility settings (routing and DNS)')));
		else if (blocked && !t && gateway.compatibility_editor == null) box.push(E('a', { href: L.url('admin','services','mynet','proxy') }, _('Proxy Split-Routing')));
		const form = E('fieldset', { 'class': 'sg-form' });
		form.disabled = !!this.plan || !!t || blocked;
		box.push(form);
		if (gateway.fixed_exit_supported === false)
			box.push(E('p', { 'class': 'alert-message warning' }, _('This driver supports automatic routing only. Fixed exits require a driver update.')));
		if (gateway.external_dns)
			box.push(E('p', { 'class': 'cbi-section-descr' }, gateway.external_dns + ' · ' + _('Keep the existing DNS service for ordinary routing. Site lists require managed DNS.')));
		const exits = [['', _('Automatic')]].concat((gateway.fixed_exit_supported === false ? [] : s.exits || []).filter(e => e.enabled && e.authorized !== false)
			.map(e => [e.node_id, [e.name || e.node_name || e.via, e.node_id].filter(Boolean).join(' · ')]));
		const options = d.policies.map(p => {
			const exit = exits.find(([id]) => id && id === p.exit.node_id);
			return [p.policy_id, exit ? [ranges[p.scope], exit[1], (p.targets || []).join(', ')].filter(Boolean).join(' · ') : label(p)];
		});
		const policy = ref => d.policies.find(p => p.policy_id === ref);
		const explicit = a => a && a.policy_ref && a.policy_ref !== 'inherit';
		const resolved = a => {
			const group = a && d.groups.find(g => g.group_id === a.group_id);
			return policy(explicit(a) ? a.policy_ref : explicit(group) ? group.policy_ref : d.default_policy);
		};
		const direct = (obj, title, follow, update) => {
			const entries = [['inherit', follow]];
			const available = options.filter(([id]) => {
				const p = policy(id);
				return p.exit.mode !== 'fixed' || exits.some(([node]) => node === p.exit.node_id);
			});
			if (!d.policies.some(p => p.scope === 'smart' && p.exit.mode === 'auto'))
				entries.push(['@smart', _('Smart routing') + ' · ' + _('Automatic')]);
			exits.slice(1).filter(([id]) => !d.policies.some(p => p.scope === 'all_external' && p.exit.node_id === id))
				.forEach(([id, text]) => entries.push(['@' + id, _('All external traffic') + ' · ' + text]));
			return select(obj.policy_ref || 'inherit', entries.concat(available), title, value => {
				if (value.startsWith('@')) {
					const smart = value === '@smart';
					const scope = smart ? 'smart' : 'all_external';
					const exit = smart ? { mode: 'auto' } : { mode: 'fixed', node_id: value.slice(1) };
					let match = d.policies.find(p => p.scope === scope && p.exit.mode === exit.mode && p.exit.node_id === exit.node_id);
					if (!match) {
						match = { policy_id: uid(), scope, exit, targets: [] };
						d.policies.push(match);
					}
					value = match.policy_id;
				}
				update(value);
				this.draw();
			});
		};
		const first = d.enabled && !s.intent.enabled;
		if (first) box.push(E('p', {}, (s.exits || []).some(e => e.enabled && e.authorized !== false) ? _('Choose a device or group and select smart routing.') : _('Obtain exit access and reconnect the gateway.')));
		const change = (id, key, value) => {
			let a = assignment(id);
			if (!a) {
				a = { device_id: id, policy_ref: 'inherit' };
				d.assignments.push(a);
			}
			a[key] = value;
		};
		form.appendChild(section(_('Smart routing'), [
			field(_('Enable smart routing'), E('input', { type: 'checkbox', 'class': 'cbi-input-checkbox',
				checked: d.enabled ? 'checked' : null, change: ev => { d.enabled = ev.target.checked; this.draw(); } }),
				(s.lans || []).join(', ') || _('No available LAN')),
			field(_('Network default'), select(d.default_policy, options, _('Network default'), v => { d.default_policy = v; }),
				_('New devices use the network default. A fixed exit failure pauses the affected connections.'))
		]));
		const groupColumns = [_('Group name'), _('Group policy'), ''];
		const groups = d.groups.map(g => tableRow(groupColumns, [
			input(g.name, _('Group name'), v => {
				g.name = v;
				this.box.querySelectorAll('option').forEach(el => { if (el.value === g.group_id) el.textContent = v; });
			}),
			direct(g, _('Group policy'), _('Network default'), v => { g.policy_ref = v; }),
			E('div', {}, [details(_('Members'), devices.map(v => {
				const id = v.device_id, a = assignment(id) || {};
				return E('label', { style: 'display:block' }, [E('input', { type: 'checkbox', 'class': 'cbi-input-checkbox',
					checked: a.group_id === g.group_id ? 'checked' : null,
					change: ev => { change(id, 'group_id', ev.target.checked ? g.group_id : ''); this.draw(); }
				}), name(id) + (explicit(a) ? ' · ' + _('Device override') : '')]);
			}), g.group_id),
			button(_('Dissolve group'), () => {
				const members = d.assignments.filter(a => a.group_id === g.group_id);
				const summary = members.map(a => name(a.device_id) + ' → ' + label(policy(explicit(a) ? a.policy_ref : d.default_policy)));
				if (members.length && !window.confirm([_('Dissolve group')].concat(summary).join('\n'))) return;
				d.groups = d.groups.filter(x => x !== g);
				d.assignments.forEach(a => { if (a.group_id === g.group_id) a.group_id = ''; });
				this.draw();
			})])
		]));
		const groupList = groups.length ? [table(groupColumns, groups)] : [];
		groupList.push(actions([button(_('Add device group'), () => {
			d.groups.push({ group_id: uid(), name: _('Group') + ' ' + (d.groups.length + 1), policy_ref: 'inherit' });
			this.draw();
		})]));
		form.appendChild(section(_('Device groups'), groupList));
		const groupOpts = [['', _('Ungrouped')]].concat(d.groups.map(g => [g.group_id, g.name || _('Unnamed group')]));
		const deviceColumns = [_('LAN devices'), _('Name'), _('Group'), _('Device override'), _('Status')];
		const deviceEntries = devices.map(v => {
			const id = v.device_id, a = assignment(id) || {};
			const status = v.conflict ? _('Address conflict') : (v.verified ? _('Identity verified') : _('Not verified'));
			const alias = input(a.alias, name(id), value => change(id, 'alias', value));
			const quick = first && resolved(a).scope === 'local' && !explicit(a) && !v.conflict && v.verified;
			const el = tableRow(deviceColumns, [
				E('span', {}, [v.lan_id, (v.addresses || []).join(', '), v.mac, status].filter(Boolean).join(' · ')),
				quick ? E('div', {}, [alias, button(_('Smart routing'), () => {
					const smart = d.policies.find(p => p.scope === 'smart' && p.exit.mode === 'auto');
					if (!smart) d.policies.push({ policy_id: uid(), scope: 'smart', exit: { mode: 'auto' }, targets: [] });
					change(id, 'policy_ref', (smart || d.policies[d.policies.length - 1]).policy_id);
					this.draw();
				})]) : alias,
				select(a.group_id || '', groupOpts, _('Group'), x => { change(id, 'group_id', x); this.draw(); }),
				direct(a, _('Device override'), _('Follow group or network'), x => change(id, 'policy_ref', x)),
				E('span', {}, [effective((s.effective || {})[id]), ' → ', label(resolved(a))])
			]);
			return {
				el: el,
				alias: alias,
				text: [v.alias || '', (v.addresses || []).join(' '), v.mac || '', v.lan_id || ''].join(' ').toLowerCase()
			};
		});
		const filterDevices = query => {
			const term = String(query || '').trim().toLowerCase();
			deviceEntries.forEach(item => {
				item.el.style.display = !term || item.alias.value.toLowerCase().includes(term) || item.text.indexOf(term) >= 0 ? '' : 'none';
			});
		};
		const searchBox = input(this.search || '', _('Search name, IP, MAC'), val => {
			this.search = val;
			filterDevices(val);
		});
		if (this.search) filterDevices(this.search);
		const deviceSectionChildren = deviceEntries.length
			? [field(_('Search name, IP, MAC'), searchBox), table(deviceColumns, deviceEntries.map(item => item.el))]
			: [E('p', {}, _('Connect a device and refresh.'))];
		form.appendChild(section(_('LAN devices'), deviceSectionChildren));
		const policyColumns = [_('Access scope'), _('Exit'), _('Domains or IPs, comma separated'), ''];
		const policies = d.policies.map(p => {
			const fields = [select(p.scope, Object.entries(ranges), _('Access scope'), value => {
				p.scope = value;
				if (!listed(p)) p.targets = [];
				if (!routeable(p)) p.exit = { mode: 'none' };
				else if (p.exit.mode === 'none') p.exit = { mode: 'auto' };
				this.draw();
			})];
			if (routeable(p)) fields.push(select(p.exit.node_id || '', exits, _('Exit'), id => {
				p.exit = id ? { mode: 'fixed', node_id: id } : { mode: 'auto' };
				this.draw();
			}));
			if (!routeable(p)) fields.push(null);
			if (listed(p)) {
				const inp = input((p.targets || []).join(', '), _('Domains or IPs, comma separated'), text => { p.targets = split(text.toLowerCase()); });
				inp.addEventListener('change', () => {
					this.box.querySelectorAll('option').forEach(el => { if (el.value === p.policy_id) el.textContent = label(p); });
				});
				fields.push(inp);
			} else fields.push(null);
			const used = () => d.default_policy === p.policy_id || d.groups.concat(d.assignments).some(a => a.policy_ref === p.policy_id);
			fields.push(button(_('Delete unused policy'), () => {
				if (used()) { this.reportError = true; this.error = _('This policy is still in use.'); this.draw(); return; }
				d.policies = d.policies.filter(x => x !== p);
				this.draw();
			}));
			if (used()) fields.slice(0, -1).forEach(el => { if (el) el.disabled = true; });
			return tableRow(policyColumns, fields);
		});
		const policyList = policies.length ? [table(policyColumns, policies)] : [];
		policyList.push(actions([button(_('Add access policy'), () => {
			d.policies.push({ policy_id: uid(), scope: 'all_external', exit: { mode: 'auto' }, targets: [] });
			this.draw();
		})]));
		form.appendChild(details(_('Access policies and exits'), policyList));
		const dns = [field(_('DNS mode'), select(d.dns.mode, Object.entries(modes), _('DNS mode'), value => { d.dns.mode = value; }))];
		[['local', _('Local resolvers')], ['trusted', _('Trusted resolvers')], ['private_domains', _('Private domains')]].forEach(([k, title]) => {
			dns.push(field(title, input((d.dns[k] || []).join(', '), title, value => { d.dns[k] = split(k === 'private_domains' ? value.toLowerCase() : value); })));
		});
		dns.push(actions([button(_('Refresh detection results'), () => this.act(() => mynet.smartGatewayDnsCheck({candidate: d}).then(result => { s.dns_status = result.dns_status; s.quality = result.quality; })))]));
		(s.quality || []).forEach(q => {
			const statusText = q.reason === 'PROTECTED_DNS_PATH'
				? _('Protected path; direct probe skipped')
				: (dnsStates[q.state] || _('Unknown'));
			dns.push(E('p', {}, [q.endpoint, statusText, q.latency_ms + ' ms'].filter(Boolean).join(' · ')));
		});
		const health = (s.dns_status || {}).health || [];
		if (!health.length) dns.push(E('p', {}, _('No measurements yet.')));
		health.forEach(h => dns.push(E('p', {}, [dnsPools[h.pool] || h.pool, h.endpoint, dnsStates[h.state] || _('Checking'), h.successes + '/' + h.samples, h.latency_ms + ' ms', h.selected && _('Selected')].filter(Boolean).join(' · '))));
		form.appendChild(details(_('Advanced DNS settings'), dns));
		const devs = [['', _('Choose a device')]].concat((s.devices || []).map(v => [v.device_id, name(v.device_id)]));
		form.appendChild(details(_('Check website access'), [
			field(_('LAN devices'), select(this.device || '', devs, _('LAN devices'), id => { this.device = id; })),
			field(_('Domain or URL'), input(this.target, _('Domain or URL'), value => { this.target = value; })),
			actions([button(_('Explain route'), () => this.act(() => {
				if (!this.device) throw new Error(_('Choose a device and enter a domain.'));
				const host = extractTargetHost(this.target);
				return mynet.smartGatewayExplain({ device_id: this.device, target: host }).then(v => {
					const o = v.observed || {};
					this.reason = [_('Current settings'), host, effective(v), v.reason, o.exit_name || _('Not verified'),
						o.at && new Date(o.at * 1000).toLocaleString(), o.dns].filter(Boolean).join(' · ');
				});
			}))]),
			E('p', {}, this.reason || '')
		]));
		const payload = { base_revision: s.revision, candidate: d };
		if (!t && !this.plan && !blocked) box.push(actions([button(_('Preview changes'), () => this.act(() => {
			if (first && policy(d.default_policy).scope === 'local' && !devices.some(v => resolved(assignment(v.device_id)).scope !== 'local'))
				throw new Error(_('Choose a device or group and select smart routing.'));
			return mynet.smartGatewayPlan(payload).then(v => { this.plan = v; });
		}), true)]));
		if (!t && this.plan) {
			const plan = this.plan;
			const preview = (plan.affected || []).map(id => E('p', {}, name(id) + ' · ' + effective((plan.effective || {})[id])));
			const impact = { device: _('Device'), group: _('Group'), network: _('Entire network') };
			preview.unshift(E('strong', {}, _('Expected impact') + ' · ' + (impact[plan.impact] || _('Unknown'))));
			(plan.warnings || []).forEach(w => preview.push(E('p', { 'class': 'alert-message warning' }, w)));
			d.assignments.filter(a => explicit(a) && a.group_id).forEach(a => {
				preview.push(E('p', {}, name(a.device_id) + ' · ' + _('Device override') + ' · ' + label(resolved(a))));
			});
			preview.push(actions([button(_('Start trial'), () => this.act(() => mynet.smartGatewayTrial(Object.assign({}, payload, { plan_id: plan.plan_id })).then(trial => {
				s.trial = trial;
				s.verification = { status: 'waiting' };
				this.plan = null;
				return this.refresh();
			})), true), button(_('Back to editing'), () => { this.plan = null; this.draw(); })]));
			box.push(section(_('Affected devices') + ' · ' + (plan.affected || []).length, preview));
		}
		const active = this.box.ownerDocument && this.box.ownerDocument.activeElement;
		const selectIndex = active && active.tagName === 'SELECT' ? Array.from(this.box.querySelectorAll('select')).indexOf(active) : -1;
		const open = Array.from(this.box.querySelectorAll('details')).filter(el => el.open && el.dataset).map(el => el.dataset.key);
		dom.content(this.box, box);
		this.box.querySelectorAll('details').forEach(el => { el.open = !!el.dataset && open.includes(el.dataset.key); });
		if (error && this.reportError) {
			error.focus();
			if (error.scrollIntoView) error.scrollIntoView({ block: 'center' });
		} else if (selectIndex >= 0) {
			const next = this.box.querySelectorAll('select')[selectIndex];
			if (next) next.focus({ preventScroll: true });
		}
		this.reportError = false;
	}
});
