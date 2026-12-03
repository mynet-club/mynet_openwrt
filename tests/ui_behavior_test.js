'use strict';
// node --test tests/ui_behavior_test.js — execute shipped JS with simulated DOM/network/clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'htdocs/luci-static/resources/mynet/js/mynet.js'), 'utf8');
const viewDir = path.join(root, 'luasrc/view/mynet');
const template = name => fs.readFileSync(path.join(viewDir, name + '.htm'), 'utf8');
const response = data => ({ ok: true, status: 200, json: () => Promise.resolve(data) });
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
};
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function element() {
    const classes = new Set();
    return {
        innerHTML: '', textContent: '', className: '', disabled: false, style: {}, value: '', attributes: {},
        classList: {
            add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
            toggle(c, force) { if (force === undefined) force = !classes.has(c); force ? classes.add(c) : classes.delete(c); }
        },
        getAttribute(k) { return this.attributes[k] || ''; },
        setAttribute(k, v) { this.attributes[k] = v; },
        getElementsByTagName() { return []; }
    };
}
function harness(fetchImpl = () => Promise.resolve(response({ success: true }))) {
    const elements = {}, timers = new Map(), events = {}, calls = [];
    let serial = 0, reloads = 0;
    const c = {
        console, Promise, AbortController, URLSearchParams,
        _mnToken: 'test-session-token',
        location: { pathname: '/cgi-bin/luci/admin/services/mynet/node', reload() { reloads++; } },
        document: {
            getElementById: id => elements[id] || null,
            querySelector: id => elements[id] || null,
            querySelectorAll: () => [],
            addEventListener(name, fn) { (events[name] ||= []).push(fn); }
        },
        setTimeout(fn, ms) { const id = ++serial; timers.set(id, { fn, ms }); return id; },
        clearTimeout(id) { timers.delete(id); },
        setInterval() { throw new Error('unexpected interval'); },
        clearInterval(id) { timers.delete(id); },
        fetch(url, opts) { calls.push({ url, opts }); return fetchImpl(url, opts, calls.length); },
        confirm: () => true
    };
    c.window = c;
    vm.createContext(c);
    vm.runInContext(source, c, { filename: 'mynet.js' });
    return {
        c, calls, timers, elements,
        add(...ids) { ids.forEach(id => { elements[id] = element(); }); return this; },
        load(name) {
            // Lua rendering is not emulated; only inline JavaScript executes here.
            const html = template(name).replace(/<%[\s\S]*?%>/g, 'T');
            for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
                if (match[1].trim()) vm.runInContext(match[1], c, { filename: name + '.htm' });
            }
        },
        fire(name) { for (const fn of events[name] || []) fn(); },
        pending(ms) { return [...timers.values()].filter(t => t.ms === ms).length; },
        async tick(ms) {
            const next = [...timers].find(([, t]) => t.ms === ms);
            assert.ok(next, 'expected timer at ' + ms + 'ms');
            timers.delete(next[0]); next[1].fn(); await flush();
        },
        get reloads() { return reloads; }
    };
}
function installHarness(fetchImpl) {
    return harness(fetchImpl).add('mn-gnb-install-panel', 'mn-gnb-install-msg', 'mn-gnb-install-icon', 'mn-gnb-retry-btn', 'mn-gnb-install-log');
}
function peersHarness(fetchImpl) {
    const h = harness(fetchImpl).add('mn-peers-content', 'mn-peers-refresh', 'mn-peers-status', 'mn-peer-count', 'mn-peer-active', 'mn-subnet-count', 'mn-peer-tab-count', 'mn-subnet-tab-count');
    h.elements['mn-peers-content'].attributes['data-tree-url'] = '/cgi-bin/luci/admin/services/mynet/node?tab=tree';
    return h;
}
const populated = () => ({ success: true, nodes: [{ node_id: '4147069894021819', tun_ipv4: '10.0.0.2', wan_ipv4: '203.0.113.9:9001', wan_ipv6: '[2001:db8::9]:9001', avail_addrs: 3, conn_status: 'Direct', latency_ms: 2.5, in_bytes: 2048, out_bytes: 1024 }], endpoint_tree: { endpoints: [{ node_id: '4147069894021819', virtual_ip: '10.0.0.2', lan_subnets: [{ cidr: '192.0.2.0/24', via: '10.0.0.2' }] }], total_subnets: 1 } });

test('mnFetch: POST session token is authoritative, params untouched; GET stays read-only', async () => {
    const h = harness();
    const params = { token: 'untrusted', value: 'a&b' };
    let result;
    await h.c.mnFetch('/api/write', 'post', params, d => { result = d; });
    assert.equal(result.success, true);
    const body = new URLSearchParams(h.calls[0].opts.body);
    assert.equal(body.get('token'), h.c._mnToken);
    assert.equal(body.get('value'), 'a&b');
    assert.equal(params.token, 'untrusted');
    assert.equal(h.calls[0].opts.credentials, 'same-origin');
    await h.c.mnFetch('/api/read', 'GET', { q: 'a&b' });
    assert.equal(h.calls[1].url, '/api/read?q=a%26b');
    assert.equal(h.calls[1].opts.body, undefined);
    assert.equal(h.timers.size, 0);
    h.c._mnToken = '';
    let error;
    await h.c.mnFetch('/api/write', 'POST', {}, null, e => { error = e; });
    assert.match(error, /token/);
    assert.equal(h.calls.length, 2);
});

test('mnFetch: HTTP, network and invalid JSON failures call error once and clear timeout', async () => {
    for (const impl of [() => Promise.resolve({ ok: false, status: 403 }), () => Promise.reject(new Error('offline')), () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('json')) })]) {
        const h = harness(impl);
        let ok = 0, errors = 0;
        await h.c.mnFetch('/api/read', 'GET', null, () => ok++, () => errors++);
        assert.equal(ok, 0); assert.equal(errors, 1); assert.equal(h.timers.size, 0);
    }
});

test('mnFetch: HTTP rejection retains server reason for recovery', async () => {
    const h = harness(() => Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ message: 'activate target node first' }) }));
    let error;
    await h.c.mnFetch('/api/write', 'POST', {}, null, e => { error = e; });
    assert.equal(error, 'activate target node first');
    assert.equal(h.timers.size, 0);
});

test('mnFetch: timeout aborts stalled fetch/body and ignores late response', async () => {
    for (const stalledBody of [false, true]) {
        const d = deferred();
        const h = harness(() => stalledBody ? Promise.resolve({ ok: true, json: () => d.promise }) : d.promise);
        let ok = 0, errors = [];
        h.c.mnFetch('/api/read', 'GET', null, () => ok++, e => errors.push(e), 75);
        await flush(); await h.tick(75);
        assert.equal(h.calls[0].opts.signal.aborted, true);
        assert.equal(errors.length, 1); assert.match(errors[0], /超时/);
        d.resolve(stalledBody ? {} : response({})); await flush();
        assert.equal(ok, 0); assert.equal(errors.length, 1); assert.equal(h.timers.size, 0);
    }
});

test('install polling: serial completion scheduling, no reentry and successful finish', async () => {
    const d = deferred();
    const h = installHarness(() => d.promise);
    h.c._gnbPollStatus(); h.c._gnbPollStatus();
    assert.equal(h.pending(3000), 1);
    await h.tick(3000);
    assert.equal(h.calls.length, 1); assert.equal(h.pending(3000), 0);
    h.c._gnbPollStatus(); h.c.mnRetryInstallGnb();
    assert.equal(h.calls.length, 1);
    d.resolve(response({ success: true, data: { gnb_exists: true, log_tail: 'a\nb\nc\nd' } })); await flush();
    assert.equal(h.c._gnbPolling, false); assert.equal(h.c.mnGnbCtlOk, true);
    assert.equal(h.elements['mn-gnb-install-log'].textContent, 'b\nc\nd');
    assert.equal(h.pending(3000), 0);
});

test('install polling: three read failures stop; manual retry restarts without duplicate POST', async () => {
    const retry = deferred();
    const h = installHarness((url) => url.endsWith('gnb_auto_install') ? retry.promise : Promise.reject(new Error('offline')));
    h.c._gnbPollStatus();
    for (let i = 0; i < 3; i++) await h.tick(3000);
    assert.equal(h.calls.length, 3); assert.equal(h.c._gnbPolling, false); assert.equal(h.pending(3000), 0);
    assert.match(h.elements['mn-gnb-install-msg'].textContent, /已停止自动重试/);
    assert.equal(h.elements['mn-gnb-retry-btn'].classList.contains('mn-hidden'), false);
    h.c.mnRetryInstallGnb(); h.c.mnRetryInstallGnb(); await flush();
    assert.equal(h.calls.length, 4); assert.equal(h.c._gnbInstallStarting, true);
    retry.resolve(response({ status: 'started' })); await flush();
    assert.equal(h.pending(3000), 1);
});

test('install polling: timeout follows bounded retry path and late result cannot schedule more', async () => {
    const h = installHarness(() => new Promise(() => {}));
    h.c._gnbPollStatus();
    for (let i = 0; i < 3; i++) { await h.tick(3000); await h.tick(30000); }
    assert.equal(h.calls.length, 3); assert.equal(h.c._gnbPolling, false); assert.equal(h.timers.size, 0);
    assert.ok(h.calls.every(c => c.opts.signal.aborted));
});

test('install polling: server failure stops immediately, valid progress resets failure streak, overall bound stops', async () => {
    const failed = installHarness(() => Promise.resolve(response({ success: true, data: { done: true, failed: true } })));
    failed.c._gnbPollStatus(); await failed.tick(3000);
    assert.equal(failed.c._gnbPolling, false); assert.equal(failed.pending(3000), 0);
    const h = installHarness((url, opts, n) => Promise.resolve(response(n % 3 ? { success: false } : { success: true, data: { running: true } })));
    h.c._gnbPollStatus();
    for (let i = 0; i < 120; i++) await h.tick(3000);
    assert.equal(h.calls.length, 120); assert.equal(h.c._gnbPolling, false);
    assert.match(h.elements['mn-gnb-install-msg'].textContent, /等待超时/);
});

test('peers: empty -> nonempty -> empty, WAN/candidates/subnet link, no full reload', async () => {
    const queue = [{ success: true, nodes: {}, endpoint_tree: { endpoints: {} } }, populated(), { success: true, nodes: [], endpoint_tree: { endpoints: [] } }];
    const h = peersHarness(() => Promise.resolve(response(queue.shift())));
    h.load('node'); h.fire('DOMContentLoaded'); await flush();
    assert.match(h.elements['mn-peers-content'].innerHTML, /暂无对端/);
    await h.tick(60000);
    const html = h.elements['mn-peers-content'].innerHTML;
    for (const text of ['WAN IPv4', 'WAN IPv6', '203.0.113.9:9001', '[2001:db8::9]:9001', '候选地址数', '>3<', 'tab=tree', '+1 子网', '2.5 ms', '2.0 KB']) assert.ok(html.includes(text), text);
    assert.equal(h.elements['mn-peer-count'].textContent, 1);
    assert.equal(h.elements['mn-subnet-count'].textContent, 1);
    await h.tick(60000);
    assert.equal(h.elements['mn-peer-count'].textContent, 0);
    assert.equal(h.elements['mn-peer-active'].textContent, 0);
    assert.match(h.elements['mn-peers-content'].innerHTML, /暂无对端/);
    assert.equal(h.reloads, 0);
});

test('peers: pending request blocks reentry, failures retain last HTML/counts and manual retry recovers', async () => {
    const d = deferred(); let mode = 'pending';
    const h = peersHarness(() => mode === 'pending' ? d.promise : Promise.resolve(response(mode === 'bad' ? { success: true, nodes: [] } : populated())));
    h.elements['mn-peers-content'].innerHTML = 'old rows';
    h.c.mnRefreshPeers(); h.c.mnRefreshPeers(); await flush();
    assert.equal(h.calls.length, 1); assert.equal(h.pending(60000), 0);
    d.reject(new Error('offline')); await flush();
    assert.equal(h.elements['mn-peers-content'].innerHTML, 'old rows');
    assert.match(h.elements['mn-peers-status'].textContent, /保留上次数据.*offline/);
    mode = 'bad'; h.c.mnRefreshPeers(); await flush();
    assert.equal(h.elements['mn-peers-content'].innerHTML, 'old rows');
    assert.equal(h.pending(60000), 1);
    mode = 'ok'; h.c.mnRefreshPeers(); await flush();
    assert.match(h.elements['mn-peers-content'].innerHTML, /203\.0\.113/);
    assert.equal(h.elements['mn-peers-refresh'].disabled, false);
    assert.equal(h.pending(60000), 1); assert.equal(h.reloads, 0);
});

test('peers: server strings are escaped; tree-only offline peers keep subnet information', () => {
    const h = peersHarness(); const d = populated();
    d.nodes[0].wan_ipv6 = '<img src=x onerror=alert(1)>';
    d.endpoint_tree.endpoints[0].virtual_ip = '<script>bad</script>';
    d.endpoint_tree.endpoints.push({ node_id: 'offline', virtual_ip: '10.0.0.3', conn_status: 'Offline', lan_subnets: [{ cidr: '198.51.100.0/24' }] });
    const result = h.c._mnPeerView(d, '/node?tab=tree');
    assert.equal(result.count, 2); assert.equal(result.subnets, 2);
    assert.ok(!result.html.includes('<img')); assert.ok(!result.html.includes('<script>'));
    assert.match(result.html, /&lt;img/); assert.match(result.html, /离线/);
});

test('diagnostics: tab entry auto-runs once, rejects reentry, escapes label/name/detail, retains retry', async () => {
    const first = deferred(); let n = 0;
    const h = harness(() => ++n === 1 ? first.promise : Promise.resolve(response({ success: true, checks: [{ name: '<svg onload=x>', detail: '<img src=x>', ok: false }] })))
        .add('mn-diag-btn', 'mn-diag-result', 'mn-diag-log-section', 'mn-diag-log', '#mn-diag-table tbody');
    h.load('service'); h.fire('DOMContentLoaded'); h.c.mnRunDiagnose(); await flush();
    assert.equal(h.calls.length, 1);
    first.resolve(response({ success: false, error: '<img src=x>' })); await flush();
    assert.equal(h.elements['mn-diag-btn'].disabled, false);
    assert.match(h.elements['#mn-diag-table tbody'].innerHTML, /重新诊断/);
    h.c.mnRunDiagnose(); await flush();
    assert.equal(h.calls.length, 2);
    assert.match(h.elements['#mn-diag-table tbody'].innerHTML, /&lt;svg/);
    assert.ok(!h.elements['#mn-diag-table tbody'].innerHTML.includes('<img'));
    h.c.fetch = () => Promise.resolve(response({ success: true, checks: [{ label: '<b>label</b>', name: 'fallback', detail: '<i>detail</i>', ok: true }], gnb_log: '<script>log</script>' }));
    h.c.mnRunDiagnose(); await flush();
    assert.match(h.elements['#mn-diag-table tbody'].innerHTML, /&lt;b&gt;label/);
    assert.equal(h.elements['mn-diag-log'].textContent, '<script>log</script>');
});

test('diagnostics: timeout unlocks retry and preflight names/details escape HTML', async () => {
    const h = harness(() => new Promise(() => {})).add('mn-diag-btn', '#mn-diag-table tbody');
    h.c.mnRunDiagnose(); await flush(); await h.tick(30000);
    assert.equal(h.c._mnDiagnosing, false); assert.equal(h.elements['mn-diag-btn'].disabled, false);
    h.c.fetch = () => Promise.resolve(response({ success: true, data: { checks: [{ name: '<img>', detail: '<svg>', ok: false }] } }));
    const container = element(); h.c.mnRunPreflight('1', container); await flush();
    assert.match(container.innerHTML, /&lt;img&gt;/); assert.match(container.innerHTML, /&lt;svg&gt;/);
});

test('guest preview never displays private fingerprint while keeping escaped public information', () => {
    const h = harness().add('mn-ip-nodeid', 'mn-ip-port', 'mn-ip-route', 'mn-ip-addr', 'mn-ip-priv', 'mn-ip-pub', 'mn-ip-peers', 'mn-ip-warnings', 'mn-import-preview');
    h.load('guest');
    h.c.mnShowImportPreview({ node_id: '1', has_private_key: true, priv_fingerprint: 'DO-NOT-RENDER', has_public_key: true, pub_fingerprint: 'public-info' });
    assert.match(h.elements['mn-ip-priv'].innerHTML, /已配置/);
    assert.ok(!h.elements['mn-ip-priv'].innerHTML.includes('DO-NOT-RENDER'));
    assert.match(h.elements['mn-ip-pub'].innerHTML, /public-info/);
});

test('template POST paths use mnFetch including guest/login/wizard/plugin and contain session token', async () => {
    const h = harness().add('mn-claim-input', 'mn-claim-btn', 'mn-claim-msg', 'mn-wizard-claim-code', 'mn-wizard-claim-msg', 'mynetd-op-msg', 'remote-policy-badge');
    for (const name of ['guest', 'login', 'wizard', 'plugin']) h.load(name);
    h.elements['mn-claim-input'].value = 'a'.repeat(64);
    h.elements['mn-wizard-claim-code'].value = 'b'.repeat(64);
    h.c.mnGuestFetch('guest_save', 'POST', { value: '1' }, () => {});
    h.c.mnClaimWithToken(); h.c.mnWizardClaim(element());
    const cb = element(); cb.checked = true; h.c.toggleRemoteMonitor(cb);
    await flush(); assert.equal(h.calls.length, 4);
    for (const call of h.calls) assert.equal(new URLSearchParams(call.opts.body).get('token'), h.c._mnToken);
});

test('peers: timeout releases busy state, retains rows and schedules one retry', async () => {
    const h = peersHarness(() => new Promise(() => {}));
    h.elements['mn-peers-content'].innerHTML = 'previous rows';
    h.c.mnRefreshPeers(); await flush(); await h.tick(30000);
    assert.equal(h.c._mnPeersBusy, false);
    assert.equal(h.elements['mn-peers-content'].innerHTML, 'previous rows');
    assert.match(h.elements['mn-peers-status'].textContent, /刷新失败.*超时/);
    assert.equal(h.pending(60000), 1);
    assert.equal(h.elements['mn-peers-refresh'].disabled, false);
});

test('install initiation: failure unlocks retry; already installed needs no polling', async () => {
    for (const data of [{ status: 'error', message: 'denied' }, { success: false }, { status: 'already_ok' }]) {
        const h = installHarness(() => Promise.resolve(response(data)));
        h.c.mnAutoInstallGnb(); h.c.mnAutoInstallGnb(); await flush();
        assert.equal(h.calls.length, 1); assert.equal(h.c._gnbInstallStarting, false);
        assert.equal(h.pending(3000), data.status === 'already_ok' ? 1 : 0); // success panel hiding timer
        assert.equal(h.c._gnbPolling, false);
        assert.equal(h.elements['mn-gnb-retry-btn'].classList.contains('mn-hidden'), data.status === 'already_ok');
    }
});

test('all template inline scripts parse after LuCI placeholder substitution', () => {
    for (const name of fs.readdirSync(viewDir).filter(n => n.endsWith('.htm'))) {
        const html = fs.readFileSync(path.join(viewDir, name), 'utf8').replace(/<%[\s\S]*?%>/g, 'T');
        for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
            new vm.Script(script[1], { filename: name });
        }
    }
});

test('static template guards: POST forms carry tokens, no raw fetch/logout GET, no service peers tab', () => {
    for (const name of fs.readdirSync(viewDir).filter(n => n.endsWith('.htm'))) {
        const text = fs.readFileSync(path.join(viewDir, name), 'utf8');
        assert.doesNotMatch(text, /\bfetch\s*\(/, name);
        assert.doesNotMatch(text, /<a[^\n]+href=[^\n]+mynet\/logout/, name);
        for (const form of text.matchAll(/<form\b[\s\S]*?<\/form>/g)) {
            if (/method="post"/i.test(form[0])) {
                const input = form[0].split('\n').find(line => line.includes('name="token"')) || '';
                assert.match(input, /<input\b.*authtoken/, name);
            }
        }
    }
    const service = template('service');
    assert.doesNotMatch(service, /tab.?=.?.?peers|fw_apply_masq|reload_fw_commit/);
    assert.match(service, /op:'fw_repair'/);
    assert.match(service, /当前内核运行态，不保存永久配置/);
    assert.doesNotMatch(template('node'), /pkey:sub\(/);
    assert.doesNotMatch(template('guest'), /priv_fingerprint/);
});
