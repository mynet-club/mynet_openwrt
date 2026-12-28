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
const effective = v => v ? [origins[v.source], label(v.policy)].join(' · ') : _('Not verified');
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
const row = children => E('div', { style: 'display:flex;align-items:center;gap:.65rem;flex-wrap:wrap;margin:.65rem 0' }, children);
const section = (title, children) => E('div', { 'class': 'cbi-section' }, [E('h3', {}, title)].concat(children));
const details = (title, children) => E('details', { 'class': 'cbi-section' }, [E('summary', { style: 'cursor:pointer;font-weight:600' }, title)].concat(children));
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
		this.box = E('div', {});
		this.setState(data);
		return this.box;
	},
	setState: function(data) {
		this.error = data.error ? formatErrorText(data.error) : '';
		this.state = data;
		this.plan = null;
		this.reason = '';
		this.draft = data.intent && JSON.parse(JSON.stringify(data.intent));
		if (this.draft) {
			this.draft.groups = this.draft.groups || [];
			this.draft.assignments = this.draft.assignments || [];
			this.draft.policies = this.draft.policies || [];
			this.draft.dns = this.draft.dns || { mode: 'auto', local: [], trusted: [], private_domains: [] };
			this.draft.dns.mode = this.draft.dns.mode || 'auto';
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
		return Promise.resolve().then(fn).catch(err => { this.error = formatErrorText(err); })
			.finally(() => { this.busy = false; this.draw(); });
	},
	refresh: function() { return mynet.smartGatewayState().then(data => this.setState(data)); },
	draw: function() {
		clearTimeout(this.timer);
		const s = this.state, d = this.draft, t = s.trial;
		const box = [row([E('h2', {}, _('Smart Gateway')), button(_('Refresh'), () => this.act(() => this.refresh()))])];
		if (this.error) box.push(E('p', { 'class': 'alert-message warning', 'data-role': 'error' }, this.error));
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
		if (t) {
			const remain = Math.max(0, t.deadline - Math.floor(Date.now() / 1000));
			const finish = (action, message) => this.act(() => action({ operation_id: t.operation_id }).then(() => this.refresh()).then(() => { this.notice = message; }));
			const keep = button(_('Keep settings'), () => finish(mynet.smartGatewayConfirm, _('Settings saved and applied.')), true);
			keep.disabled = !remain;
			box.push(section(_('Trial in progress'), [
				E('p', {}, _('Test access on affected devices. Settings revert automatically at the deadline.')),
				row([E('strong', {}, remain + ' s'), keep, button(_('Restore now'), () => finish(mynet.smartGatewayRevert, _('Previous settings restored.')))])
			]));
			if (remain) this.timer = setTimeout(() => {
				if (!this.box.isConnected || this.busy) return;
				if (Date.now() >= 1000 * t.deadline) this.act(() => this.refresh());
				else this.draw();
			}, 1000);
		}
		const form = E('fieldset', { style: 'min-width:0;border:0;padding:0;margin:0' });
		form.disabled = !!this.plan || !!t;
		box.push(form);
		const options = d.policies.map(p => [p.policy_id, label(p)]);
		const change = (id, key, value) => {
			let a = assignment(id);
			if (!a) {
				a = { device_id: id, policy_ref: 'inherit' };
				d.assignments.push(a);
			}
			a[key] = value;
		};
		form.appendChild(section(_('Smart routing'), [
			row([E('label', {}, [E('input', { type: 'checkbox', checked: d.enabled ? 'checked' : null, change: ev => { d.enabled = ev.target.checked; } }), ' ', _('Enable smart routing')]),
				E('span', {}, (s.lans || []).join(', ') || _('No available LAN'))]),
			row([E('strong', {}, _('Network default')), select(d.default_policy, options, _('Network default'), v => { d.default_policy = v; })]),
			E('p', {}, _('New devices use the network default. A fixed exit failure pauses the affected connections.'))
		]));
		const groups = d.groups.map(g => row([
			input(g.name, _('Group name'), v => {
				g.name = v;
				this.box.querySelectorAll('option').forEach(el => { if (el.value === g.group_id) el.textContent = v; });
			}),
			select(g.policy_ref, [['inherit', _('Network default')]].concat(options), _('Group policy'), v => { g.policy_ref = v; }),
			button(_('Dissolve group'), () => {
				d.groups = d.groups.filter(x => x !== g);
				d.assignments.forEach(a => { if (a.group_id === g.group_id) a.group_id = ''; });
				this.draw();
			})
		]));
		groups.push(button(_('Add device group'), () => {
			d.groups.push({ group_id: uid(), name: _('Group') + ' ' + (d.groups.length + 1), policy_ref: 'inherit' });
			this.draw();
		}));
		form.appendChild(section(_('Device groups'), groups));
		const groupOpts = [['', _('Ungrouped')]].concat(d.groups.map(g => [g.group_id, g.name || _('Unnamed group')]));
		const deviceEntries = devices.map(v => {
			const id = v.device_id, a = assignment(id) || {};
			const status = v.conflict ? _('Address conflict') : v.verified ? _('Verified') : _('Not verified');
			const el = E('div', { style: 'padding:.6rem 0;border-bottom:1px solid #8884' }, [
				E('strong', {}, [v.lan_id, (v.addresses || []).join(', '), v.mac, status].filter(Boolean).join(' · ')),
				row([input(a.alias, name(id), x => change(id, 'alias', x)),
					select(a.group_id || '', groupOpts, _('Group'), x => change(id, 'group_id', x)),
					select(a.policy_ref || 'inherit', [['inherit', _('Follow group or network')]].concat(options), _('Device override'), x => change(id, 'policy_ref', x))]),
				E('small', {}, effective((s.effective || {})[id]))
			]);
			return {
				el: el,
				text: [name(id), (v.addresses || []).join(' '), v.mac || '', v.lan_id || ''].join(' ').toLowerCase()
			};
		});
		const filterDevices = query => {
			const term = String(query || '').trim().toLowerCase();
			deviceEntries.forEach(item => {
				item.el.style.display = !term || item.text.indexOf(term) >= 0 ? '' : 'none';
			});
		};
		const searchBox = input(this.search || '', _('Search name, IP, MAC'), val => {
			this.search = val;
			filterDevices(val);
		});
		if (this.search) filterDevices(this.search);
		const deviceSectionChildren = deviceEntries.length
			? [row([searchBox])].concat(deviceEntries.map(item => item.el))
			: [E('p', {}, _('Connect a device and refresh.'))];
		form.appendChild(section(_('LAN devices'), deviceSectionChildren));
		const exits = [['', _('Automatic')]].concat((s.exits || []).filter(e => e.enabled).map(e => [e.node_id, [e.via, e.node_id].filter(Boolean).join(' · ')]));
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
			if (listed(p)) {
				const inp = input((p.targets || []).join(', '), _('Domains or IPs, comma separated'), text => { p.targets = split(text.toLowerCase()); });
				inp.addEventListener('change', () => this.draw());
				fields.push(inp);
			}
			const used = () => d.default_policy === p.policy_id || d.groups.concat(d.assignments).some(a => a.policy_ref === p.policy_id);
			fields.push(button(_('Delete unused policy'), () => {
				if (used()) { this.error = _('This policy is still in use.'); this.draw(); return; }
				d.policies = d.policies.filter(x => x !== p);
				this.draw();
			}));
			return row(fields);
		});
		policies.push(button(_('Add access policy'), () => {
			d.policies.push({ policy_id: uid(), scope: 'all_external', exit: { mode: 'auto' }, targets: [] });
			this.draw();
		}));
		form.appendChild(details(_('Access policies and exits'), policies));
		const dns = [row([select(d.dns.mode, Object.entries(modes), _('DNS mode'), value => { d.dns.mode = value; })])];
		[['local', _('Local resolvers')], ['trusted', _('Trusted resolvers')], ['private_domains', _('Private domains')]].forEach(([k, title]) => {
			dns.push(row([E('strong', {}, title), input((d.dns[k] || []).join(', '), title, value => { d.dns[k] = split(k === 'private_domains' ? value.toLowerCase() : value); })]));
		});
		dns.push(button(_('Refresh detection results'), () => this.act(() => mynet.smartGatewayDnsCheck({candidate: d}).then(result => { s.dns_status = result.dns_status; s.quality = result.quality; }))));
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
			row([select(this.device || '', devs, _('LAN devices'), id => { this.device = id; }),
				input(this.target, _('Domain or URL'), value => { this.target = value; }),
				button(_('Explain route'), () => this.act(() => {
					if (!this.device) throw new Error(_('Choose a device and enter a domain.'));
					const host = extractTargetHost(this.target);
					return mynet.smartGatewayExplain({ device_id: this.device, target: host }).then(v => { this.reason = effective(v) + ' · ' + v.reason; });
				}))]),
			E('p', {}, this.reason || '')
		]));
		const payload = { base_revision: s.revision, candidate: d };
		if (!t && !this.plan) box.push(button(_('Preview changes'), () => this.act(() => mynet.smartGatewayPlan(payload).then(v => { this.plan = v; })), true));
		if (!t && this.plan) {
			const plan = this.plan;
			const preview = (plan.affected || []).map(id => E('p', {}, name(id) + ' · ' + effective((plan.effective || {})[id])));
			preview.push(row([button(_('Start trial'), () => this.act(() => mynet.smartGatewayTrial(Object.assign({}, payload, { plan_id: plan.plan_id })).then(trial => {
				s.trial = trial;
				this.plan = null;
				return this.refresh();
			})), true), button(_('Back to editing'), () => { this.plan = null; this.draw(); })]));
			box.push(section(_('Affected devices') + ' · ' + (plan.affected || []).length, preview));
		}
		const open = Array.from(this.box.querySelectorAll('details')).map(el => el.open);
		dom.content(this.box, box);
		this.box.querySelectorAll('details').forEach((el, i) => { el.open = !!open[i]; });
	}
});
