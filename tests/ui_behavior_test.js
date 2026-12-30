'use strict';
// node --test tests/ui_behavior_test.js — validates pure LuCI JS Views, RPC module, and menu.d.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const rpcPath = path.join(root, 'htdocs/luci-static/resources/mynet/rpc.js');
const viewDir = path.join(root, 'htdocs/luci-static/resources/view/mynet');
const menuPath = path.join(root, 'root/usr/share/luci/menu.d/luci-app-mynet.json');

function makeNode(tag, attrs, children) {
    if (typeof attrs === 'string') { children = attrs; attrs = {}; }
    const listeners = {};
    const normChildren = Array.isArray(children) ? children : (children !== undefined ? [children] : []);
    const node = {
        tag,
        tagName: String(tag).toUpperCase(),
        type: attrs && attrs.type,
        attrs: attrs || {},
        className: (attrs && attrs['class']) || '',
        style: { display: (attrs && attrs.style && attrs.style.includes('display:none')) ? 'none' : '' },
        disabled: !!(attrs && attrs.disabled),
        checked: !!(attrs && attrs.checked),
        value: (attrs && attrs.value != null) ? String(attrs.value) : '',
        children: normChildren,
        get options() { return this.children; },
        setAttribute(key, value) { this.attrs[key] = value; },
        focus() { this.focused = true; },
        click() { if (!this.disabled) return this.attrs.click({currentTarget: this}); },
        textContent: normChildren.filter(c => typeof c === 'string').join(''),
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        dispatch(ev) {
            if (this.attrs && typeof this.attrs[ev] === 'function')
                this.attrs[ev]({ currentTarget: this });
            (listeners[ev] || []).forEach(fn => fn({ currentTarget: this }));
        }
    };
    if (tag === 'select') {
        const selOpt = normChildren.find(c => c && c.attrs && c.attrs.selected);
        node.value = selOpt ? String(selOpt.attrs.value) : (normChildren[0] && normChildren[0].attrs ? String(normChildren[0].attrs.value) : '');
    }
    return node;
}

function walk(node, fn) {
    if (!node || typeof node !== 'object') return;
    fn(node);
    if (Array.isArray(node.children)) node.children.forEach(c => walk(c, fn));
}


function loadRpc(mockCalls = {}, element = (tag, attrs, children) => ({ tag, attrs, children }), browser = {}) {
    const src = fs.readFileSync(rpcPath, 'utf8');
    const declared = [];
    const notifications = [];
    const sandbox = {
        _: s => s,
        ...browser,
        E: element,
        baseclass: { extend: obj => obj },
        rpc: {
            declare(spec) {
                declared.push(spec);
                return (...args) => {
                    const fn = mockCalls[spec.method];
                    if (fn) return fn(...args);
                    return Promise.resolve({ success: true, data: { method: spec.method, args } });
                };
            }
        },
        ui: {
            addNotification: (title, node, type) => notifications.push({ title, node, type })
        },
        Promise, Object, Array, String, Number, Error, JSON, isFinite
    };
    const mod = vm.runInNewContext(`(function(){${src}})()`, sandbox, { filename: 'rpc.js' });
    return { mod, declared, notifications };
}

test('menu.d uses pure JS views with zero Lua controller or guest routes', () => {
    const raw = fs.readFileSync(menuPath, 'utf8');
    const menu = JSON.parse(raw);
    assert.doesNotMatch(raw, /luci\.controller\.mynet/);
    assert.doesNotMatch(raw, /guest/i);
    let viewCount = 0;
    let visibleNavCount = 0;
    for (const [route, def] of Object.entries(menu)) {
        assert.notEqual(def.action.type, 'call', `route ${route} must not use Lua call`);
        if (def.action.type === 'view') {
            viewCount++;
            if (def.title) visibleNavCount++;
            const target = path.join(root, 'htdocs/luci-static/resources/view', def.action.path + '.js');
            assert.ok(fs.existsSync(target), `missing view file for ${route}: ${target}`);
        }
    }
    assert.equal(viewCount, 11);
    assert.equal(visibleNavCount, 8);
    assert.equal(menu['admin/services/mynet/wizard'].title, undefined, 'Setup Wizard must be hidden from main navigation');
    assert.equal(menu['admin/services/mynet/proxy'].title, undefined);
    assert.equal(menu['admin/services/mynet/proxy'].depends, undefined);
    const proxyNav = menu['admin/services/mynet/proxy-nav'];
    assert.equal(proxyNav.title, undefined, 'LuCI must not render the proxy tab before JS loads');
    assert.deepEqual(proxyNav.action, menu['admin/services/mynet/proxy'].action);
    assert.equal(proxyNav.depends.uci.luci.mynet_nav.proxy, '1');
    assert.equal(menu['admin/services/mynet/utc'].depends.uci.luci.mynet_nav.utc, '1');
    assert.equal(menu['admin/services/mynet/monitor'].depends.uci.luci.mynet_nav.monitor, '1');
});

test('all JS view files parse cleanly and follow LuCI safety invariants', () => {
    const files = fs.readdirSync(viewDir).filter(f => f.endsWith('.js'));
    assert.ok(files.length >= 5);
    for (const file of files) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        new vm.Script(`(function(){${src}})()`, { filename: file });
        assert.match(src, /^'use strict';/, `${file} must start with 'use strict'`);
        assert.match(src, /'require view';/, `${file} must require view`);
        assert.doesNotMatch(src, /\.innerHTML\s*=/, `${file} must not assign innerHTML (use LuCI E/dom)`);
        assert.doesNotMatch(src, /\bfetch\s*\(/, `${file} must use rpcd ubus via mynet.rpc, not raw fetch`);
        assert.doesNotMatch(src, /priv_fingerprint/, `${file} must not display private key fingerprints`);
        // LuCI E() writes HTML boolean attributes verbatim (checked="false" -> truthy in browsers!)
        for (const m of src.matchAll(/\b(checked|selected|disabled)\s*:\s*([^,}]+)/g)) {
            const val = m[2].trim();
            const ok = /^'(checked|selected|disabled)'$/.test(val) || /\?\s*'(checked|selected|disabled)'\s*:\s*null$/.test(val) || /\?\s*null\s*:\s*'(checked|selected|disabled)'$/.test(val);
            assert.ok(ok, `${file} must pass '${m[1]}' or null to LuCI E(), not boolean expression: ${m[0]}`);
        }
    }
});

test('rpc.js declares all 50 ubus methods and unwraps/formats responses', async () => {
    const { mod, declared } = loadRpc({
        status: () => Promise.resolve({ success: true, data: { running: true } }),
        'wizard-login': () => Promise.resolve({ success: false, error: 'session-rejected' }),
        'proxy-set': (policyStr) => Promise.resolve({ success: true, data: { policyStr } }),
        apply: (startStr) => Promise.resolve({ success: true, data: { startStr } })
    });
    assert.equal(mod.METHODS.length, 50);
    assert.equal(declared.length, 50);
    assert.deepEqual(
        declared.map(d => d.method).sort(),
        [...mod.METHODS].sort()
    );

    const state = await mod.smartGatewayState();
    assert.equal(state.method, 'smart-gateway-state');
    const plan = await mod.smartGatewayPlan({ base_revision: 3 });
    assert.equal(plan.args[0], '{"base_revision":3}');
    const st = await mod.status();
    assert.equal(st.running, true);

    await assert.rejects(() => mod.wizardLogin('a@b.c', 'pw'), /Session expired/);

    const px = await mod.proxySet({ enabled: true });
    assert.equal(px.policyStr, '{"enabled":true}');

    const ap = await mod.apply(false);
    assert.equal(ap.startStr, 'false');

    assert.equal(mod.formatBytes(0), '0 B');
    assert.equal(mod.formatBytes(2048), '2.0 KB');
    assert.equal(mod.formatBytes(-1), '—');
});

test('no luasrc directory or legacy Lua/Guest files remain', () => {
    assert.equal(fs.existsSync(path.join(root, 'luasrc')), false);
    assert.equal(fs.existsSync(path.join(root, 'htdocs/luci-static/resources/mynet/js/mynet.js')), false);
});

test('po/zh-cn/mynet.po translates 100% of JS view, rpc.js, and menu.d strings', () => {
    const poPath = path.join(root, 'po/zh-cn/mynet.po');
    const poText = fs.readFileSync(poPath, 'utf8');
    const translated = new Map();
    for (const m of poText.matchAll(/^msgid\s+"((?:\\.|[^"\\])*)"\r?\nmsgstr\s+"((?:\\.|[^"\\])*)"/gm)) {
        translated.set(m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'), m[2]);
    }

    const sources = [rpcPath, ...fs.readdirSync(viewDir).filter(f => f.endsWith('.js')).map(f => path.join(viewDir, f))];
    const missing = [];
    for (const file of sources) {
        const txt = fs.readFileSync(file, 'utf8');
        for (const m of txt.matchAll(/\b_\(\s*'((?:\\.|[^'\\])*)'\s*\)/g)) {
            const s = m[1].replace(/\\'/g, "'");
            if (!translated.get(s)) missing.push(`${path.basename(file)}: ${s}`);
        }
        for (const m of txt.matchAll(/\b_\(\s*"((?:\\.|[^"\\])*)"\s*\)/g)) {
            const s = m[1].replace(/\\"/g, '"');
            if (!translated.get(s)) missing.push(`${path.basename(file)}: ${s}`);
        }
    }
    const menu = JSON.parse(fs.readFileSync(menuPath, 'utf8'));
    for (const def of Object.values(menu)) {
        if (def && def.title && !translated.get(def.title)) {
            missing.push(`menu.d: ${def.title}`);
        }
    }
    assert.deepEqual(missing, [], `missing zh-cn translations:\n${missing.join('\n')}`);
});

test('dashboard.js and node.js bind real mynetd node-status and metrics fields', () => {
    const dash = fs.readFileSync(path.join(viewDir, 'dashboard.js'), 'utf8');
    const node = fs.readFileSync(path.join(viewDir, 'node.js'), 'utf8');
    assert.match(dash, /nodeSt\.overlay_ip/);
    assert.match(dash, /nodeSt\.tun_iface/);
    assert.match(dash, /nodeSt\.peers_routed/);
    assert.match(dash, /nodeSt\.rx_bytes/);
    const rpc = fs.readFileSync(rpcPath, 'utf8');
    assert.match(dash, /mynet\.tunnelSnapshot\(id, exp, metrics\)/);
    assert.match(rpc, /metrics\.vpn/);
    assert.match(rpc, /id\.driver/);
    assert.match(node, /nodeSt\.overlay_ip/);
    assert.match(node, /nodeSt\.tun_iface/);
    assert.match(node, /mynet\.tunnelSnapshot\(id, exp,/);
});

test('non-dashboard views use horizontal tabs and paired nodeDisplay (Name + IP + #last4 + Copy)', () => {
    const { mod } = loadRpc();
    const disp = mod.nodeDisplay('Office Router', '8283289760467957', '10.182.236.182/32');
    assert.equal(disp.children[0].children[0], 'Office Router');
    assert.equal(disp.children[1].children[0], '10.182.236.182');
    assert.equal(disp.children[2].children[0], '#7957');
    assert.equal(disp.children[2].attrs.title, '8283289760467957');
    assert.equal(disp.children[3].attrs.title, '8283289760467957');
    assert.equal(disp.children[3].children, 'Copy');
    assert.equal(mod.nodeOptionLabel('Office Router', '8283289760467957', '10.182.236.182'), 'Office Router · 10.182.236.182 · #7957');
    assert.equal(mod.formatIp(179760306), '10.182.236.178');
    assert.equal(mod.formatIp('179760306'), '10.182.236.178');
    assert.equal(mod.formatIp('10.182.236.182/32'), '10.182.236.182');
    assert.equal(mod.nodeOptionLabel('HomeGW', '2027', 179760306), 'HomeGW · 10.182.236.178 · #2027');
    assert.deepEqual(mod.extractPeerNames({ ok: true, data: { names: { '2027': 'HomeGW' } } }), { '2027': 'HomeGW' });
    assert.deepEqual(mod.extractPeerNames({ ok: true, data: { '2027': 'FlatGW' } }), { '2027': 'FlatGW' });

    const tabEl = mod.tabs([
        { key: 'a', label: 'Tab A', content: [] },
        { key: 'b', label: 'Tab B', content: [] }
    ], 'b');
    assert.equal(tabEl.children[0].attrs['class'], 'cbi-tabmenu');
    assert.equal(tabEl.children[0].children[0].attrs['class'], 'cbi-tab-disabled');
    assert.equal(tabEl.children[0].children[1].attrs['class'], 'cbi-tab');

    for (const file of ['wizard.js', 'node.js', 'operations.js']) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.match(src, /mynet\.tabs\(/, `${file} must use horizontal tabs`);
    }
    for (const file of ['dashboard.js', 'wizard.js', 'node.js', 'proxy.js', 'utc.js']) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.match(src, /mynet\.nodeDisplay\(/, `${file} must render nodes via mynet.nodeDisplay`);
    }
    for (const file of ['dashboard.js', 'wizard.js', 'node.js', 'proxy.js', 'utc.js', 'monitor.js', 'plugins.js']) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.match(src, /mynet\.cachedSafe\(/, `${file} must use mynet.cachedSafe`);
    }
});

test('rpc.js L1 cachedSafe deduplicates/caches reads and invalidates after mutations', async () => {
    let calls = 0;
    const { mod } = loadRpc({
        'cloud-nodes': () => {
            calls++;
            return Promise.resolve({ success: true, data: { total: calls } });
        },
        active: () => Promise.resolve({ success: true, data: {} })
    });
    const r1 = await mod.cachedSafe('cloud-nodes', mod.raw.cloudNodes, 60000);
    const r2 = await mod.cachedSafe('cloud-nodes', mod.raw.cloudNodes, 60000);
    assert.equal(calls, 1);
    assert.equal(r1.data.total, 1);
    assert.equal(r2.data.total, 1);

    const r3 = await mod.cachedSafe('cloud-nodes', mod.raw.cloudNodes, 60000, { force: true });
    assert.equal(calls, 2);
    assert.equal(r3.data.total, 2);

    await mod.active({ tenant: 't1', node: 'n1', vpn_type: 'gnb' });
    const r4 = await mod.cachedSafe('cloud-nodes', mod.raw.cloudNodes, 60000);
    assert.equal(calls, 3);
    assert.equal(r4.data.total, 3);
});

test('wizard.js defaults tenant, node, and driver selects to currently active node', () => {
    const src = fs.readFileSync(path.join(viewDir, 'wizard.js'), 'utf8');
    assert.match(src, /activeTenantId/);
    assert.match(src, /activeNodeId/);
    assert.match(src, /activeDriver/);
    assert.match(src, /mynet\.nodeOptionLabel\(/);
    assert.match(src, /nodeSelect\.value\s*=\s*activeNodeId/);
});

test('proxy.js, utc.js, monitor.js, and plugins.js provide dedicated top-level views and tab visibility manager', () => {
    const proxy = fs.readFileSync(path.join(viewDir, 'proxy.js'), 'utf8');
    assert.match(proxy, /proxyWrap\.effective\s*&&\s*proxyWrap\.effective\.policy/);
    assert.match(proxy, /proxyWrap\.plugin_exits/);
    assert.match(proxy, /mynet\.raw\.cloudNodes/);
    assert.match(proxy, /resolveProxySplit/);
    assert.match(proxy, /routingModeToFields/);
    assert.match(proxy, /hasProxyExitCapability/);
    assert.match(proxy, /role: localBase.role/);
    assert.doesNotMatch(proxy, /roleSel/);
    assert.doesNotMatch(proxy, /older mynet-agent binary/i);

    const utc = fs.readFileSync(path.join(viewDir, 'utc.js'), 'utf8');
    assert.match(utc, /mynet\.raw\.utcRelayStatus/);
    assert.match(utc, /mynet\.utcRelayToggle/);
    assert.match(utc, /mynet\.utcRelayConfig/);
    assert.match(utc, /mynet\.extractPeerNames/);
    assert.match(utc, /utcDetailsBlock/);
    assert.match(utc, /relayConfigBlock/);
    assert.match(utc, /utcEnableChk/);
    assert.match(utc, /utcSaveBtn/);
    assert.match(utc, /relayEnableChk/);

    const monitor = fs.readFileSync(path.join(viewDir, 'monitor.js'), 'utf8');
    assert.match(monitor, /rmEnableChk/);
    assert.match(monitor, /rmSaveBtn/);
    assert.match(monitor, /mynet\.remoteMonitorSet/);

    const plugins = fs.readFileSync(path.join(viewDir, 'plugins.js'), 'utf8');
    assert.match(plugins, /uci\.load\('luci'\)/);
    assert.match(plugins, /mynet_nav/);
    assert.match(plugins, /ui\.menu\.flushCache/);
});

test('operations.js renders kernel routing table, daemon controls, state-machine guards, and confirm modals', () => {
    const dash = fs.readFileSync(path.join(viewDir, 'dashboard.js'), 'utf8');
    const ops = fs.readFileSync(path.join(viewDir, 'operations.js'), 'utf8');
    const node = fs.readFileSync(path.join(viewDir, 'node.js'), 'utf8');
    assert.doesNotMatch(dash, /mynet\.service\(/);
    assert.match(dash, /Open Operations/);
    assert.match(ops, /mynet\.raw\.kernelRoutes/);
    assert.match(ops, /mynet\.daemonService\(/);
    assert.match(ops, /mynet\.confirmAction\(/);
    assert.match(ops, /VPN Tunnel Service/);
    assert.match(ops, /mynetd Control Daemon/);
    assert.match(ops, /Start mynetd/);
    assert.match(ops, /Stop mynetd/);
    assert.match(ops, /Restart mynetd/);
    assert.match(node, /Switch Node/);
    assert.match(node, /mynet\.active\(/);
    assert.doesNotMatch(node, /mynet\.switchNode\(/);
    assert.match(node, /mynet\.confirmAction\(/);
    assert.doesNotMatch(node, /_\('Switch'\)/);
});

test('UI design system is theme-adaptive with zero hardcoded inline colors in views', () => {
    const cssPath = path.join(root, 'htdocs/luci-static/resources/mynet/css/mynet.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    const rpcSrc = fs.readFileSync(rpcPath, 'utf8');
    assert.match(rpcSrc, /ensureStyles/);
    assert.match(rpcSrc, /mynet\/css\/mynet\.css/);
    assert.match(css, /--border-color-medium/);
    assert.match(css, /\.mn-kpi-grid/);
    assert.match(css, /\.mn-badge-muted/);
    assert.doesNotMatch(css, /#ffffff/i, 'mynet.css must not hardcode opaque white surfaces');

    for (const file of fs.readdirSync(viewDir).filter(f => f.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.doesNotMatch(src, /(?:background|color)\s*:\s*#[0-9a-f]{3,6}/i, `${file} must use theme-adaptive CSS classes instead of inline hex colors`);
    }

    const proxy = fs.readFileSync(path.join(viewDir, 'proxy.js'), 'utf8');
    const node = fs.readFileSync(path.join(viewDir, 'node.js'), 'utf8');
    const wizard = fs.readFileSync(path.join(viewDir, 'wizard.js'), 'utf8');
    const ops = fs.readFileSync(path.join(viewDir, 'operations.js'), 'utf8');
    const dash = fs.readFileSync(path.join(viewDir, 'dashboard.js'), 'utf8');
    assert.match(proxy, /proxyDetailsBlock/);
    assert.match(proxy, /syncExitRows/);
    assert.match(node, /cbi-button-reset[\s\S]*Generate Keypair/);
    assert.match(node, /Import Node Keys/);
    assert.match(wizard, /mynet\.confirmAction\(/);
    assert.match(rpcSrc, /cbi-tabcontainer mn-tab-panel/);
    assert.match(rpcSrc, /mn-section-body/);
    assert.match(css, /\.mn-tab-panel/);
    assert.match(css, /\.mn-card-body/);
    assert.match(css, /\.mn-check-label > input\[type="checkbox"\]/);
    assert.match(dash, /mn-page-toolbar/);
    assert.match(ops, /d\.events/);
    assert.match(ops, /mynet\.rowFilter\(searchable, emptyRouteRow/);

    // Verify operations.js formatLogs renders mynetd events arrays cleanly (not raw JSON)
    const opsSandbox = {
        _: s => s,
        E: (tag, attrs, children) => ({ tag, attrs, children }),
        view: { extend: obj => obj },
        dom: { content: () => {} },
        ui: { createHandlerFn: (ctx, fn) => fn },
        mynet: { formatError: e => String(e) }
    };
    const opsMod = vm.runInNewContext(`(function(){${ops}})()`, opsSandbox, { filename: 'operations.js' });
    const formatted = opsMod.formatLogs({
        ok: true,
        data: {
            events: [
                { time: '09:38:08', level: 'info', comp: 'localapi', msg: 'http', attrs: 'method=GET path=/api/v1/utc/status' }
            ]
        }
    });
    assert.equal(formatted, '09:38:08 [INFO] [localapi] http method=GET path=/api/v1/utc/status');
});

test('upgrade.js binds real Go PlanV2 and TransactionV2 payloads and passes current generation for run and rollback', async () => {
    const upgradeSrc = fs.readFileSync(path.join(viewDir, 'upgrade.js'), 'utf8');
    const calls = { run: [], rollback: [] };
    const realPlanV2 = {
        plan_id: 'plan-20261218-001',
        generation: 'gen-20261218-02',
        channel: 'beta',
        strategy: 'components',
        availability: 'available',
        download_size: 4194304,
        expires_at: '2099-01-01T00:00:00Z',
        problems: [],
        warnings: ['brief reconnect'],
        changes: [
            { package: 'mynet-agent', from: '0.5.0-rc.14', to: '0.5.0-rc.15', size: 2097152, restart: ['mynetd'] },
            { package: 'gnb', from: '1.6.9-rc.14', to: '1.6.9-rc.15', size: 2097152, restart: ['gnb'] }
        ]
    };
    const realStatusV2 = {
        transaction_id: 'tx-100',
        plan_id: 'plan-20261218-000',
        phase: 'COMMITTED',
        previous: 'gen-20261218-01',
        generation: 'gen-20261218-02',
        reason: ''
    };

    const buttons = [];
    function collectE(tag, attrs, children) {
        const node = { tag, attrs: attrs || {}, children: Array.isArray(children) ? children : (children !== undefined ? [children] : []), appendChild(c) { this.children.push(c); return c; } };
        if (tag === 'button' && attrs && typeof attrs.click === 'function')
            buttons.push(node);
        return node;
    }

    const upgradeSandbox = {
        _: s => s,
        E: collectE,
        Date,
        Promise, Array, Object, String, Number, Math, isFinite,
        view: { extend: obj => obj },
        dom: { content: () => {} },
        ui: { createHandlerFn: (ctx, fn) => fn },
        mynet: {
            raw: { upgradePlan: () => {}, upgradeStatus: () => {} },
            cachedSafe: (k) => Promise.resolve(
                k === 'upgrade-plan'
                    ? { ok: true, data: realPlanV2 }
                    : { ok: true, data: realStatusV2 }
            ),
            confirmAction: () => Promise.resolve(true),
            withBusy: (btn, fn) => fn(),
            notify: () => {},
            formatError: e => String(e),
            formatBytes: n => `${n} B`,
            badge: (l, t) => ({ badge: l, tone: t }),
            mono: s => s,
            groupTitle: t => ({ groupTitle: t }),
            kvTable: rows => ({ kvTable: rows }),
            tableWrap: rows => ({ tableWrap: rows }),
            emptyRow: (c, m) => ({ emptyRow: m }),
            actionBar: btns => ({ actionBar: btns }),
            section: (t, c) => ({ section: t, children: c }),
            daemonAlert: e => ({ daemonAlert: e }),
            upgradeRun: (opts) => { calls.run.push(opts); return Promise.resolve({ phase: 'QUEUED' }); },
            upgradeRollback: (opts) => { calls.rollback.push(opts); return Promise.resolve({ phase: 'ROLLED_BACK' }); },
            luciNativeUpgrade: () => Promise.resolve({ package: 'luci-app-mynet', tunnel_restarted: false })
        }
    };
    const mod = vm.runInNewContext(`(function(){${upgradeSrc}})()`, upgradeSandbox, { filename: 'upgrade.js' });
    const loaded = await mod.load();
    mod.render(loaded);
    // Allow async non-blocking checkPlan() to settle after first paint.
    await Promise.resolve();
    await Promise.resolve();

    const applyBtn = buttons.find(b => b.children[0] === 'Apply Confirmed Upgrade');
    const rollbackBtn = buttons.find(b => b.children[0] === 'Rollback to Previous Generation');
    assert.ok(applyBtn, 'Apply Confirmed Upgrade button must be rendered');
    assert.ok(rollbackBtn, 'Rollback to Previous Generation button must be rendered');
    assert.equal(applyBtn.attrs.disabled, null, 'Apply Confirmed Upgrade button must be enabled for valid PlanV2');
    assert.equal(rollbackBtn.attrs.disabled, null, 'Rollback button must be enabled when previous generation exists');

    const expiry = realPlanV2.expires_at;
    realPlanV2.expires_at = '2000-01-01T00:00:00Z';
    await applyBtn.attrs.click({ currentTarget: {} });
    assert.equal(calls.run.length, 0, 'expiry is checked again after confirmation');
    realPlanV2.expires_at = expiry;
    await applyBtn.attrs.click({ currentTarget: {} });
    assert.equal(calls.run.length, 1);
    assert.equal(calls.run[0].plan_id, 'plan-20261218-001');
    assert.equal(calls.run[0].generation, 'gen-20261218-02');
    assert.equal(calls.run[0].confirmed, true);

    mod.stopTracking();
    await rollbackBtn.attrs.click({ currentTarget: {} });
    assert.equal(calls.rollback.length, 1);
    assert.equal(calls.rollback[0].generation, 'gen-20261218-02', 'rollback must pass current active generation');
    assert.equal(calls.rollback[0].confirmed, true);
    mod.stopTracking();
});

test('rpc.js daemonAlert distinguishes timeout from daemon-unavailable and section filters nulls', () => {
    const { mod } = loadRpc();
    const timeoutErr = new Error('Request to mynetd timed out.');
    timeoutErr.code = 'timeout';
    const timeoutAlert = mod.daemonAlert(timeoutErr);
    assert.equal(timeoutAlert.children[0].children, 'Request timed out: ');
    assert.doesNotMatch(JSON.stringify(timeoutAlert), /mynetd unavailable/);

    const xhrTimeoutErr = new Error('RPC call to mynet/upgrade-plan failed: XHR request timed out');
    const xhrTimeoutAlert = mod.daemonAlert(xhrTimeoutErr);
    assert.equal(xhrTimeoutAlert.children[0].children, 'Request timed out: ');

    const downErr = new Error('mynetd daemon is not reachable on 127.0.0.1:8096. Check service mynetd.');
    downErr.code = 'daemon-unavailable';
    const downAlert = mod.daemonAlert(downErr);
    assert.equal(downAlert.children[0].children, 'mynetd unavailable: ');

    assert.doesNotMatch(JSON.stringify(mod.daemonAlert({error:'bad-param'})), /mynetd unavailable/);
    assert.throws(() => mod.unwrap({success:false,error:'upstream',status:404}), /MyNet Agent version/);
    assert.match(mod.formatError({error:'upstream',status:404,detail:'Node not found'}), /Node not found/);
    const sec = mod.section('Title', [{ ok: true }, null, undefined, '']);
    assert.equal(sec.children[1].children.length, 1);
});

test('upgrade.js separates version and generation, avoids literal null, preserves status on plan timeout, and tolerates mynetd restart during tracking', async () => {
    const upgradeSrc = fs.readFileSync(path.join(viewDir, 'upgrade.js'), 'utf8');
    let buttons = [];
    let sections = [];
    let renderedTree = [];
    let refreshed = 0;
    let statusOverride = null;

    function collectE(tag, attrs, children) {
        const node = {
            tag,
            attrs: attrs || {},
            children: Array.isArray(children) ? children : (children !== undefined ? [children] : []),
            appendChild(c) { this.children.push(c); return c; }
        };
        if (tag === 'button' && attrs && typeof attrs.click === 'function')
            buttons.push(node);
        return node;
    }

    const timeoutErr = new Error('Request to mynetd timed out.');
    timeoutErr.code = 'timeout';
    const downErr = new Error('mynetd daemon is not reachable on 127.0.0.1:8096.');
    downErr.code = 'daemon-unavailable';

    const upgradeSandbox = {
        _: s => s,
        E: collectE,
        Date,
        Promise, Array, Object, String, Number, Math, isFinite,
        view: { extend: obj => obj },
        dom: {
            content: (el, nodes) => {
                renderedTree = Array.isArray(nodes) ? nodes : [nodes];
            }
        },
        ui: { createHandlerFn: (ctx, fn) => fn },
        mynet: {
            raw: { upgradePlan: () => {}, upgradeStatus: () => {} },
            invalidateCache: () => { refreshed++; },
            cachedSafe: (k) => {
                if (k === 'upgrade-plan')
                    return Promise.resolve({ ok: false, data: null, error: timeoutErr });
                if (statusOverride)
                    return Promise.resolve(statusOverride);
                return Promise.resolve({
                    ok: true,
                    data: {
                        phase: 'COMMITTED',
                        generation: 'tx-1105b1fa',
                        installed_product_version: '',
                        previous: '',
                        channel: 'beta',
                        manifest_components: [
                            { name: 'agent', actual_version: '0.5.0-rc.16.11', aligned: true },
                            { name: 'gnb', actual_version: '1.6.9', aligned: true }
                        ]
                    }
                });
            },
            confirmAction: () => Promise.resolve(true),
            withBusy: (btn, fn) => fn(),
            notify: () => {},
            formatError: e => e.message || String(e),
            formatBytes: n => `${n} B`,
            badge: (l, t) => ({ badge: l, tone: t }),
            mono: s => s,
            groupTitle: t => ({ groupTitle: t }),
            kvTable: rows => ({ kvTable: rows }),
            tableWrap: rows => ({ tableWrap: rows }),
            emptyRow: (c, m) => ({ emptyRow: m }),
            actionBar: btns => ({ actionBar: btns }),
            section: (t, c) => {
                const sec = { section: t, children: c };
                sections.push(sec);
                return sec;
            },
            daemonAlert: e => ({ daemonAlert: e.code === 'timeout' ? 'Request timed out: ' : 'mynetd unavailable: ', msg: e.message })
        }
    };

    const mod = vm.runInNewContext(`(function(){${upgradeSrc}})()`, upgradeSandbox, { filename: 'upgrade.js' });
    const loaded = await mod.load();
    mod.render(loaded);
    // First paint must show loading state for plan while status is already visible.
    assert.match(JSON.stringify(renderedTree), /Checking for updates from release server/);
    assert.match(JSON.stringify(renderedTree), /0\.5\.0-rc\.16\.11/, 'manifest_components must render on first paint');

    // Allow async checkPlan() to settle with timeout error.
    sections = [];
    buttons = [];
    await Promise.resolve();
    await Promise.resolve();

    const statusSec = sections.find(s => s.section === 'Upgrade Status');
    assert.ok(statusSec, 'Upgrade Status section must remain visible when upgrade-plan times out');
    assert.equal(statusSec.children.includes(null), false, 'Upgrade Status must not pass literal null into section children');
    const kv = statusSec.children[0].kvTable;
    assert.equal(kv[0][0], 'Active Version');
    assert.equal(kv[0][1], '—', 'must not infer version from tx- generation hash');
    assert.equal(kv[1][0], 'Active Generation');
    assert.equal(kv[1][1], 'tx-1105b1fa');

    const planSec = sections.find(s => s.section === 'Available Updates');
    assert.ok(planSec, 'Available Updates section must render error + retry');
    assert.equal(planSec.children[0].daemonAlert, 'Request timed out: ');
    assert.doesNotMatch(JSON.stringify(planSec), /All managed packages are up to date/);
    const retryBtn = buttons.find(b => b.children[0] === 'Retry Upgrade Plan');
    assert.ok(retryBtn, 'Retry Upgrade Plan button must exist');
    await retryBtn.attrs.click({ currentTarget: {} });
    assert.equal(refreshed, 1);

    // During active update tracking, transient mynetd disconnect must render Reconnecting banner, not wipe the page.
    mod.startTracking('upgrade', 'tx-1105b1fa', {});
    statusOverride = { ok: false, data: null, error: downErr };
    await mod.pollTrackOnce({});
    const treeJson = JSON.stringify(renderedTree);
    assert.match(treeJson, /Reconnecting/);
    assert.doesNotMatch(treeJson, /mynetd unavailable:/);
    mod.stopTracking();
});

test('proxy.js edits local policy without role/acl drift, preserves unedited fields, tracks dirty/reset, and distinguishes failure vs partial success', async () => {
    const proxySrc = fs.readFileSync(path.join(viewDir, 'proxy.js'), 'utf8');
    const savedPayloads = [];
    const savedGwDnsPayloads = [];
    const notifications = [];
    let refreshCount = 0;
    let nextSetHandler = (p) => Promise.resolve({ status: { dirty: false } });

    const proxyPayload = {
        exit_runtime: {pc:false, summary:{entries:[{node_id:'88', active_tier:true, reachable:true, effective_weight_share:0.7}]}},
        effective: {
            policy: {
                enabled: true,
                role: 'both',
                region: 'domestic',
                policy: 'whitelist',
                acl: { mode: 'allowlist', peers: ['peer-99'] },
                exits: [{ node_id: '2151212880910601', via: '10.150.14.229', weight: 10, order: 3, enabled: true }, {node_id:"88", enabled:true, weight:70, order:0 }],
                dns: { mode: 'off', hijack: 'off' },
                doh_mode: 'allow'
            }
        },
        local: {
            policy: {
                enabled: true,
                role: 'client',
                region: 'domestic',
                policy: 'whitelist',
                split: { list_source: 'international', match_mode: 'normal', ip_list: ['1.1.1.1/32'] },
                exits: [{ node_id: '2151212880910601', via: '10.150.14.229', weight: 10, order: 3, enabled: true, custom_tag: 'jp' }, {node_id:'77', enabled:false, order:7, weight:6 }],
                dns: { mode: 'off', hijack: 'off', listen_addr: '127.0.0.1:5353', peer_servers: [{source:'peer', addr:'10.1.2.3'}] },
                doh_mode: 'allow',
                fwmark: 200,
                table: 200,
                domain_rules: [{ domain: 'example.com', action: 'proxy' }]
            }
        },
        status: { dirty: false }
    };

    const proxySandbox = {
        _: s => s,
        E: makeNode,
        Promise, Array, Object, String, Number, JSON, Math, parseInt,
        view: { extend: obj => obj },
        dom: { content: () => {} },
        ui: { createHandlerFn: (ctx, fn) => fn.bind(ctx) },
        mynet: {
            smartGatewayState: async () => ({}),
            unifiedGateway: () => false,
            raw: { proxyStatus: () => {}, proxyGatewayDnsStatus: () => {}, peerNames: () => {}, cloudNodes: () => {}, identity: () => {} },
            cachedSafe: (k) => {
                if (k === 'proxy-status') return Promise.resolve({ ok: true, data: proxyPayload });
                if (k === 'proxy-gateway-dns') return Promise.resolve({ ok: true, data: {
                    config: { mode: 'passthrough', listen_addr: '127.0.0.1:1953', upstream_mode: 'smart', direct_upstreams: ['223.5.5.5'], clean_upstreams: ['1.1.1.1'] },
                    chain: { summary: 'dnsmasq[53] -> [223.5.5.5] (未接管)' }
                } });
                if (k === 'cloud-nodes') return Promise.resolve({ ok: true, data: [{ node_id: '2151212880910601', node_name: 'jp-lightsail', virtual_ip: '10.150.14.229', can_proxy: true }] });
                if (k === 'identity') return Promise.resolve({ ok: true, data: { node_id: '7026160319377661' } });
                return Promise.resolve({ ok: true, data: {} });
            },
            extractPeerNames: () => ({}),
            formatIp: s => String(s || ''),
            nodeDisplay: (n, id) => makeNode('span', {}, n || id),
            nodeOptionLabel: loadRpc().mod.nodeOptionLabel,
            observedPeerIps: loadRpc().mod.observedPeerIps,
            sessionExpired: loadRpc().mod.sessionExpired,
            badge: (l, t) => makeNode('span', { 'class': 'mn-badge-' + t }, l),
            mono: s => makeNode('span', {}, s),
            kvTable: rows => makeNode('div', { 'class': 'mn-kv' }, rows.map(r => makeNode('div', {}, [r[0], r[1]]))),
            tableWrap: rows => makeNode('div', { 'class': 'mn-table-wrap' }, rows),
            emptyRow: (c, m) => makeNode('div', {}, m),
            actionBar: btns => makeNode('div', { 'class': 'mn-form-actions' }, btns),
            groupTitle: t => makeNode('h4', {}, t),
            daemonAlert: e => makeNode('div', {}, String(e)),
            withBusy: (btn, fn) => fn(),
            confirmAction: () => Promise.resolve(true),
            notify: (msg, tone) => notifications.push({ msg, tone }),
            formatError: e => e.message || String(e),
            proxyGatewayDnsSet: (cfg) => {
                savedGwDnsPayloads.push(cfg);
                return Promise.resolve({ config: cfg, chain: { summary: 'dnsmasq[53] -> mynet[1953] -> [223.5.5.5]' } });
            },
            proxySet: (pol) => {
                savedPayloads.push(pol);
                return nextSetHandler(pol);
            }
        }
    };

    const mod = vm.runInNewContext(`(function(){${proxySrc}})()`, proxySandbox, { filename: 'proxy.js' });
    mod.refresh = () => { refreshCount++; return Promise.resolve(); };
    const loaded = await mod.load();
    const tree = mod.buildContent(loaded);

    const allNodes = [];
    walk(tree, n => allNodes.push(n));

    const tiers = allNodes.filter(n => /^L\d+ · W\d+$/.test(n.textContent)).map(n => n.textContent);
    assert.deepEqual(tiers, ['L0 · W70', 'L3 · W10']);
    assert.ok(allNodes.some(n => n.textContent === 'Estimated share 70%'));
    const dirtyBadge = allNodes.find(n => n.className && n.className.includes('mn-proxy-dirty-badge'));
    const resetBtn = allNodes.find(n => n.tag === 'button' && n.textContent === 'Reset Changes');
    const saveBtn = allNodes.find(n => n.tag === 'button' && n.textContent === 'Save & Apply Proxy Policy');
    const jsonArea = allNodes.find(n => n.tag === 'textarea');
    const selects = allNodes.filter(n => n.tag === 'select');
    const routingModeSel = selects[0];

    assert.ok(dirtyBadge && resetBtn && saveBtn && jsonArea, 'sticky bar controls and JSON editor must exist');
    assert.equal(dirtyBadge.style.display, 'none', 'dirty badge must be hidden initially');
    assert.equal(resetBtn.disabled, true, 'reset button must be disabled initially');

    // Editable JSON must reflect local policy (role: client, no acl)
    const parsedJson = JSON.parse(jsonArea.textContent);
    assert.equal(parsedJson.role, 'client');
    assert.equal(parsedJson.acl, undefined);

    // Edit triggers dirty state; Reset restores baseline
    routingModeSel.value = 'full_tunnel';
    routingModeSel.dispatch('change');
    assert.equal(dirtyBadge.style.display, '', 'dirty badge must show after edit');
    assert.equal(resetBtn.disabled, false, 'reset button must enable after edit');

    resetBtn.dispatch('click');
    assert.equal(routingModeSel.value, 'domestic_whitelist');
    assert.equal(dirtyBadge.style.display, 'none');
    assert.equal(resetBtn.disabled, true);

    // Edit again and simulate save failure -> inputs preserved, no refresh
    routingModeSel.value = 'domestic_blacklist';
    routingModeSel.dispatch('change');
    nextSetHandler = () => Promise.reject(new Error('mynetd write failed'));
    await saveBtn.attrs.click({ currentTarget: saveBtn });
    assert.equal(refreshCount, 0, 'failed save must not refresh and wipe user edits');
    assert.equal(routingModeSel.value, 'domestic_blacklist', 'user input must remain after failed save');
    assert.equal(notifications.at(-1).tone, 'error');

    // Retry and simulate partial success (saved locally, cloud sync failed)
    nextSetHandler = () => Promise.resolve({ status: { dirty: true, last_error: 'cloud timeout' } });
    await saveBtn.attrs.click({ currentTarget: saveBtn });
    assert.equal(refreshCount, 1, 'partial success refreshes summary/baseline');
    assert.equal(notifications.at(-1).tone, 'warning');
    assert.match(notifications.at(-1).msg, /Saved locally, but cloud sync failed/);

    // Verify saved payload did not drift role to both, did not copy cloud acl, and preserved unedited local fields
    const lastSaved = savedPayloads.at(-1);
    assert.equal(lastSaved.role, 'client');
    assert.equal(lastSaved.acl, undefined);
    assert.equal(lastSaved.fwmark, 200);
    assert.equal(lastSaved.table, 200);
    assert.equal(JSON.stringify(lastSaved.domain_rules), JSON.stringify([{ domain: 'example.com', action: 'proxy' }]));
    assert.equal(lastSaved.dns.listen_addr, '127.0.0.1:5353');
    assert.equal(lastSaved.exits[0].custom_tag, 'jp');
    assert.equal(lastSaved.exits[1].enabled, false);
    assert.equal(lastSaved.exits[1].order, 7);
    assert.equal(lastSaved.dns.peer_servers[0].source, 'peer');
    const rawBtn = allNodes.find(n => n.tag === 'button' && n.textContent === 'Save Policy JSON');
    const before = savedPayloads.length;
    jsonArea.value = '{"role":"both","enabled":true}';
    await rawBtn.attrs.click({currentTarget:rawBtn});
    assert.equal(savedPayloads.length, before);
    jsonArea.value = JSON.stringify(parsedJson);
    let release;
    nextSetHandler = () => new Promise(resolve => { release = resolve; });
    const pending = saveBtn.attrs.click({currentTarget:saveBtn});
    await rawBtn.attrs.click({currentTarget:rawBtn});
    await saveBtn.attrs.click({currentTarget:saveBtn});
    assert.equal(savedPayloads.length, before+1);
    release({status:{dirty:false}});
    await pending;
    assert.equal(rawBtn.disabled, false);
    assert.equal(refreshCount, 2);

    // Gateway DNS Chain summary renders and changing Gateway DNS mode invokes proxyGatewayDnsSet
    assert.match(JSON.stringify(tree), /dnsmasq\[53\] -> \[223\.5\.5\.5\] \(未接管\)/);
    const gwModeSel = selects.find(s => s.children && s.children.some(o => o && o.attrs && o.attrs.value === 'takeover'));
    assert.ok(gwModeSel, 'Gateway DNS Takeover Mode select must exist');
    gwModeSel.value = 'takeover';
    gwModeSel.dispatch('change');
    nextSetHandler = () => Promise.resolve({ status: { dirty: false } });
    await saveBtn.attrs.click({ currentTarget: saveBtn });
    assert.equal(savedGwDnsPayloads.length, 1);
    assert.equal(savedGwDnsPayloads[0].mode, 'takeover');

    nextSetHandler = () => Promise.reject(new Error('write rejected'));
    await saveBtn.attrs.click({ currentTarget: saveBtn });
    assert.match(notifications.at(-1).msg, /Gateway DNS was saved, but the proxy policy failed/);
    proxyPayload.exit_runtime.summary = {};
    const incomplete = [];
    walk(mod.buildContent(loaded), n => incomplete.push(n.textContent));
    assert.ok(incomplete.includes('Not monitored'));
    proxyPayload.exit_runtime.summary.entries = [null, { node_id: '88', active_tier: true }];
    assert.doesNotMatch(JSON.stringify(mod.buildContent(loaded)), /NaN%/);
    delete proxyPayload.local;
    const fallback = [];
    walk(mod.buildContent(loaded), n => fallback.push(n));
    const defaults = JSON.parse(fallback.find(n => n.tag === 'textarea').textContent);
    assert.equal(defaults.enabled, false);
    assert.equal(defaults.role, 'client');
    assert.equal(defaults.acl, undefined);

});

test('dashboard.js and operations.js use Peer Routes Ready wording instead of Peers Online', () => {
    const dash = fs.readFileSync(path.join(viewDir, 'dashboard.js'), 'utf8');
    const ops = fs.readFileSync(path.join(viewDir, 'operations.js'), 'utf8');
    assert.match(dash, /_\('Peer Routes Ready'\)/);
    assert.doesNotMatch(dash, /_\('Peers Online'\)/);
    assert.match(ops, /_\('Peer Routes Ready'\)/);
    assert.doesNotMatch(ops, /_\('Peers Online'\)/);
});

test('node links match by node id and do not infer connectivity from installed routes', () => {
    const src = fs.readFileSync(path.join(viewDir, 'node.js'), 'utf8');
    const identity = x => x;
    const view = vm.runInNewContext('(function(){' + src + '})()', {
        _: identity, E: (tag, attrs, children) => ({tag, children}),
        L: {url: identity}, view: { extend: identity }, ui: { createHandlerFn: () => () => {} },
        mynet: {
            ...loadRpc().mod,
            tabs: identity, tableWrap: identity, formatIp: identity, nodeDisplay: identity,
            kvTable: identity, mono: identity, actionBar: identity, extractPeerNames: () => ({}),
            badge: (label, tone) => ({ badge: label, tone })
        }
    });
    const data = {
        identity: {ok:true, data:{node_id:'1'}}, runtime:{ok:true},
        nodes: {ok:true, data:[1,2,3,4,5,6].map(node_id => ({node_id}))},
        exp: {ok:true, data:{node:{peers:[
            {node_id:'3',link:'relay'}, {node_id:'4',routed:true,link:'unknown'},
            {node_id:'2',link:'direct'}, {node_id:'6',connection_status:'relay',transport:'utc_tcp'}
        ]}}}
    };
    const rows = view.buildContent(data)[1].content[0].slice(1);
    assert.deepEqual(Array.from(rows, r => r.children[2].children), [
        { badge: 'Local', tone: 'muted' },
        { badge: 'Direct', tone: 'ok' },
        { badge: 'Relay', tone: 'info' },
        { badge: 'Connection unconfirmed', tone: 'warn' },
        { badge: 'Connection unconfirmed', tone: 'warn' },
        { badge: 'UTC · TCP', tone: 'ok' }
    ]);
});

test('upgrade header aligns with Argon cbi-map and compact buttons override 2.5rem height', () => {
    const upgradeSrc = fs.readFileSync(path.join(viewDir, 'upgrade.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(root, 'htdocs/luci-static/resources/mynet/css/mynet.css'), 'utf8');
    assert.match(upgradeSrc, /E\('div',\s*\{\s*'class':\s*'cbi-map mn-page'\s*\},\s*\[\s*E\('h2'/);
    assert.match(upgradeSrc, /COMMITTED:\s*_\('Committed'\)/);
    assert.match(cssSrc, /\.mn-copy-btn\s*\{[^}]*height:\s*auto\s*!important/);
    assert.match(cssSrc, /\.mn-btn-sm\s*\{[^}]*height:\s*auto\s*!important/);
    assert.match(cssSrc, /@media\s*\(max-width:\s*640px\)[\s\S]*\.mn-proxy-sticky-bar\s*\{[^}]*position:\s*static;/);
});

function pageHarness(name, calls = {}, globals = {}) {
    const { mod, notifications } = loadRpc(calls, makeNode);
    mod.confirmAction = () => Promise.resolve(true);
    const sandbox = {
        _: s => s, E: makeNode, view: { extend: obj => obj }, mynet: mod,
        L: { url: (...parts) => parts.join('/'), bind: (fn, ctx) => fn.bind(ctx) },
        poll: { add() {} }, ui: { createHandlerFn: (ctx, fn) => fn.bind(ctx) },
        dom: { content(node, value) { node.children = Array.isArray(value) ? value : [value]; } },
        ...globals
    };
    const source = fs.readFileSync(path.join(viewDir, name + '.js'), 'utf8');
    const view = vm.runInNewContext('(function(){' + source + '})()', sandbox, { filename: name + '.js' });
    const elements = [];
    function render(data) {
        elements.length = 0;
        walk(view.render(data), n => elements.push(n));
        return elements;
    }
    const button = label => elements.find(n => n.tag === 'button' && n.textContent === label);
    const field = id => elements.find(n => n.attrs.id === id);
    return { view, mod, notifications, render, button, field };
}
const ok = data => ({ ok: true, data });
const failed = { ok: false, error: new Error('read failed') };
const reply = data => Promise.resolve({ success: true, data });
const change = (field, value) => { field.value = value; field.dispatch('change'); };

test('late reads cannot replace the latest refresh or refill the cache after a write', async () => {
    const { mod } = loadRpc();
    let resolveOld;
    const slow = () => new Promise(resolve => { resolveOld = resolve; });
    const stale = mod.cachedSafe('identity', slow);
    await Promise.resolve();
    const fresh = mod.cachedSafe('identity', () => reply('current'), 10000, { force: true });
    resolveOld({success:true, data:'previous'});
    await Promise.all([stale, fresh]);
    assert.equal((await mod.cachedSafe('identity', () => reply('miss'))).data, 'current');
    const pending = mod.cachedSafe('identity', slow, 10000, { force: true });
    await mod.wizardLogout();
    resolveOld({success:true, data:'previous'});
    await pending;
    assert.equal((await mod.cachedSafe('identity', () => reply('next'))).data, 'next');
    assert.equal(await mod.confirmAction('Confirm', 'Proceed?'), false);
});

test('wizard skips inventory while signed out, filters by tenant, and connects the chosen node and driver once', async () => {
    const writes = [];
    let reads = 0;
    const h = pageHarness('wizard', {
        'wizard-state': () => reply({logged_in:false}),
        'cloud-nodes': () => { reads++; return reply([]); },
        active: (...args) => { writes.push(args); return reply({}); },
        connect: () => { writes.push('current'); return reply({}); },
        apply: () => { writes.push('apply'); return reply({}); }
    });
    h.render(await h.view.load());
    assert.equal(reads, 0);
    assert.ok(h.button('Sign In'));
    h.view.refresh = () => Promise.resolve();
    const data = {
        wizard: ok({logged_in:true, node_configured:true, bundle_downloaded:true}),
        identity: ok({tenant_id:'a', node_id:'11', driver:'gnb'}),
        tenants: ok([{id:'a', name:'Same'}, {id:'b', name:'Same'}]),
        nodes: ok({nodes:[
            {tenant_id:'a', node_id:'11', vpn_type:['gnb', 'wireguard']},
            {tenant_id:'b', node_id:'22', vpn_type:['wireguard']}
        ]})
    };
    h.render(data);
    const tenant = h.field('mn-wizard-tenant'), node = h.field('mn-wizard-node'), driver = h.field('mn-wizard-driver');
    assert.equal(tenant.value, 'a');
    assert.equal(node.value, '11');
    assert.equal(driver.value, 'gnb');
    await h.button('Apply & Start').click();
    await h.button('One-Click Connect').click();
    assert.deepEqual(writes, ['apply', 'current']);
    change(tenant, 'b');
    assert.equal(node.value, '');
    assert.deepEqual(Array.from(node.options, opt => opt.attrs.value), ['', '22']);
    assert.equal(h.button('One-Click Connect').disabled, true);
    change(node, '22');
    assert.equal(driver.value, 'wireguard');
    assert.equal(driver.disabled, true);
    assert.equal(h.button('Apply & Start').disabled, true);
    h.mod.confirmAction = (title, msg) => {
        assert.match(msg, /22.*WireGuard/);
        return Promise.resolve(false);
    };
    await h.button('One-Click Connect').click();
    assert.equal(writes.length, 2);
    h.mod.confirmAction = () => Promise.resolve(true);
    await Promise.all([h.button('One-Click Connect').click(), h.button('One-Click Connect').click()]);
    assert.deepEqual(writes.slice(2), [['b', '22', 'false', 'wireguard', 'true']]);
    h.render({ ...data, wizard: ok({logged_in:true, node_configured:false}), identity:ok({tenant_id:'a'}) });
    assert.equal(h.button('Activate Node').disabled, true);
    change(h.field('mn-wizard-node'), '11');
    await h.button('Activate Node').click();
    assert.deepEqual(writes.at(-1), ['a', '11', 'true', 'gnb', 'false']);
});

test('operations respects the driver, authoritative actions, degraded state and failed collection', async () => {
    const calls = [];
    const h = pageHarness('operations', {
        service: (...args) => { calls.push(args); return reply({}); },
        'route-manage': (...args) => { calls.push(args); return reply({}); }
    });
    h.view.refresh = () => Promise.resolve();
    const data = {
        status:ok({}), identity:ok({driver:'wireguard',node_id:'1'}),
        exp:ok({node:{driver:'gnb',node_id:'1',state:'STOPPED',actions:{start:true}}}),
        metrics:ok({vpn:[{driver:'wireguard',interface:'wg0',up:true}]}),
        routes:ok({routes:[]}), logs:ok([])
    };
    const elements = h.render(data);
    assert.ok(elements.some(n => n.textContent === 'wg0'));
    assert.equal(h.button('Start VPN').disabled, true);
    await h.button('Restart VPN').click();
    assert.deepEqual(calls, [['restart','wireguard']]);
    const inputs = elements.filter(n => n.type === 'text');
    inputs[0].value = '0.0.0.0/0';
    await h.button('Execute Route Change').click();
    inputs[0].value = '10.42.0.0/16';
    await h.button('Execute Route Change').click();
    assert.equal(calls.length, 1);
    inputs[2].value = 'wg0';
    await h.button('Execute Route Change').click();
    assert.deepEqual(calls[1], ['add','10.42.0.0/16','','wg0']);
    data.identity = ok({driver:'gnb',node_id:'1'});
    data.exp = ok({node:{state:'DEGRADED',actions:{stop:true, restart:false, start:false}}});
    h.render(data);
    assert.equal(h.button('Stop VPN').disabled, false);
    assert.equal(h.button('Restart VPN').disabled, true);
    assert.equal(h.button('Start VPN').disabled, true);
    h.render({...data, exp:failed, metrics:failed});
    assert.equal(h.button('Start VPN').disabled, true);
    assert.equal(h.button('Stop VPN').disabled, true);
    h.render({...data, status:failed});
    assert.equal(h.button('Start mynetd').disabled, true);
    h.render({...data, status:{ok:false,error:{code:'daemon-unavailable'}}});
    assert.equal(h.button('Start mynetd').disabled, false);
});

test('dashboard shows partial failure without inventing sign-out, stopped or disconnected state', () => {
    const h = pageHarness('dashboard');
    const data = {status:ok({}), exp:failed, identity:failed, metrics:failed};
    const labels = h.render(data).map(n => n.textContent);
    assert.ok(labels.includes('read failed'));
    assert.ok(labels.includes('Unknown'));
    for (const label of ['Open Setup Wizard', 'Not signed in', 'Stopped', 'Disconnected'])
        assert.ok(!labels.includes(label), label);
    assert.ok(h.render({...data,exp:ok({wizard:{logged_in:false}})}).some(n => n.textContent === 'Open Setup Wizard'));
});

test('node separates management presence from links, rejects other observers and keeps local peers during cloud failure', async () => {
    const writes = [];
    const h = pageHarness('node', {active: (...args) => { writes.push(args); return reply({}); }});
    h.view.refresh = () => Promise.resolve();
    const data = {
        identity:ok({node_id:'1',driver:'gnb',tenant_id:'a'}),
        exp:ok({node:{node_id:'1',peers:[
            {node_id:'2', local_node_id:'1', connection_status:'direct', overlay:'10.1.0.2'},
            {node_id:'3', local_node_id:'9', connection_status:'direct', overlay:'10.1.0.2'},
            {node_id:'4', transport:'utc_tcp', connection_status:'disconnected'}
        ]}}),
        nodes:ok([{node_id:'2',device_status:'offline',vpn_type:['wireguard']},{node_id:'3',device_status:'online'},{node_id:'4'}])
    };
    const rows = h.render(data);
    const labels = rows.map(n => n.textContent);
    assert.equal(rows.filter(n => n.attrs['data-mn-label'] === 'Device status').length, 3);
    assert.equal(labels.filter(x => x === 'Direct').length, 1);
    for (const label of ['Offline', 'Online', 'Connection unconfirmed', 'Disconnected']) assert.ok(labels.includes(label));
    assert.ok(!labels.includes('UTC · TCP'));
    await h.button('Switch Node').click();
    assert.deepEqual(writes, [['a', '2', 'false', 'wireguard', 'true']]);
    const outage = h.render({...data, nodes:failed});
    assert.ok(outage.some(n => n.textContent === 'Direct'));
    assert.equal(h.button('Switch Node'), undefined);
    assert.ok(outage.every(n => n.attrs['data-mn-label'] !== 'Device status'));
    assert.ok(outage.some(n => n.textContent === 'Peer'));
    const mismatch = h.render({...data, identity:ok({node_id:'9',driver:'gnb'})});
    assert.ok(!mismatch.some(n => n.textContent === 'Direct'));
    assert.equal(h.button('Switch Node').disabled, true);
    assert.equal(h.button('Generate Keypair').disabled, true);
    const pub = h.render(data).find(n => n.attrs.placeholder === 'Optional public key hex');
    pub.value = 'sample';
    await h.button('Import Keys').click();
    assert.equal(h.notifications.at(-1).type, 'warning');
});

test('plugin preferences require a successful UCI read and do not save unchanged tabs', async () => {
    const h = pageHarness('plugins', { }, {uci:{get:() => null}});
    h.render({uciRes:failed});
    assert.equal(h.button('Save Navigation Settings'), undefined);
    h.render({uciRes:ok({})});
    await h.button('Save Navigation Settings').click();
    assert.equal(h.notifications.at(-1).node.textContent, 'No changes to save.');
});

test('ucitrack invalidates the dispatcher index after applying the LuCI navigation config', () => {
    const track = 'usr/share/ucitrack/luci-app-mynet.json';
    const hook = JSON.parse(fs.readFileSync(path.join(root, 'root', track), 'utf8'));
    assert.deepEqual(hook, {config:'luci', exec:'/usr/libexec/mynet-luci-index'});
    const refresh = fs.readFileSync(path.join(root, 'root', hook.exec), 'utf8');
    assert.match(refresh, /^rm -f \/tmp\/luci-indexcache\.\*\.json$/m);
    for (const file of ['Makefile', 'debug/install-openwrt.sh']) {
        const install = fs.readFileSync(path.join(root, file), 'utf8');
        assert.ok(install.includes('root/' + track) && install.includes('root' + hook.exec));
        assert.match(install, /\/etc\/init\.d\/ucitrack reload/);
    }
});

test('navigation saves use the LuCI confirmation flow and leave unrelated changes for review', async () => {
    const nav = ['set', 'mynet_nav', 'utc', '1'];
    for (const [changes, expected] of [
        [{luci:[nav]}, 'apply'],
        [{luci:[nav, ['set', 'main', 'lang', 'auto']]}, 'review'],
        [{luci:[nav], network:[['set', 'lan', 'proto', 'dhcp']]}, 'review']
    ]) {
        const calls = [];
        const h = pageHarness('plugins', {}, {
            uci: {
                get: (cfg, sec, key) => key ? '0' : {},
                set: (...args) => calls.push(args), save: async () => {}, changes: async () => changes
            },
            ui: {createHandlerFn: (ctx, fn) => fn.bind(ctx), changes: {
                renderChangeIndicator: obj => calls.push(obj),
                displayChanges: () => calls.push('review'),
                apply: checked => calls.push(checked ? 'apply' : 'unchecked')
            }}
        });
        const fields = h.render({uciRes:ok({})}).filter(n => n.tag === 'input');
        fields[1].checked = true;
        await h.button('Save Navigation Settings').click();
        assert.deepEqual(calls, [['luci','mynet_nav','utc','1'], changes, expected]);
    }
});

test('UTC validates before writes, saves limits before enabling, and refreshes after partial failure', async () => {
    const calls = [];
    const h = pageHarness('utc', {
        'utc-accel-set': () => { calls.push('accel'); return reply({}); },
        'utc-relay-config': () => { calls.push('config'); return reply({}); },
        'utc-relay-toggle': () => { calls.push('toggle'); return Promise.reject(new Error('not available')); }
    });
    h.view.refresh = () => { calls.push('refresh'); return Promise.resolve(); };
    const tree = h.render({utc:ok({enabled:true}),utcPairs:ok([]),utcRelay:ok({enabled:false,listen_port:4433})});
    const save = h.button('Save & Apply');
    await save.click();
    assert.deepEqual(calls, []);
    const enable = tree.filter(n => n.type === 'checkbox')[1];
    enable.checked = true;
    const port = tree.find(n => n.attrs.placeholder === '4433');
    port.value = '70000';
    await save.click();
    assert.equal(port.focused, true);
    assert.deepEqual(calls, []);
    port.value = '4434';
    await save.click();
    assert.deepEqual(calls, ['config','toggle','refresh']);
    assert.equal(h.notifications.at(-1).type, 'warning');
});

test('expired credentials preserve local binding and offer login without a failed inventory request', async () => {
    let inventory = 0;
    const h = pageHarness('wizard', {
        'wizard-state': () => reply({ logged_in:true, node_configured:true, user_email:'user@example.test',
            refresh_token_expires_at:'2000-01-01T00:00:00Z' }),
        'cloud-nodes': () => { inventory++; return reply([]); }
    });
    const tree = h.render(await h.view.load());
    assert.equal(inventory, 0);
    assert.equal(h.view._activeTab, 'account');
    assert.equal(h.field('mn-wizard-email').value, 'user@example.test');
    assert.ok(h.button('Sign In'));
    assert.ok(tree.some(n => n.textContent.includes('current node binding')));
    const rejected = status => ({ ok:false, error:{code:'session-rejected', raw:{status}} });
    assert.equal(h.mod.sessionExpired({}, rejected(401)), true);
    assert.equal(h.mod.sessionExpired({}, rejected(403)), false);
    assert.equal(h.mod.sessionExpired({auth_token_expires_at:'2000-01-01T00:00:00Z'}), false);
    assert.equal(h.mod.sessionExpired({refresh_token_expires_at:'0001-01-01T00:00:00Z'}), false);
});

test('CLI metrics unwrap stdout while respecting active driver and node identity', () => {
    const { mod } = loadRpc();
    const id = {node_id:'7', driver:'wireguard'};
    const metrics = {stdout:JSON.stringify({vpn:[{driver:'gnb', up:false},{driver:'wireguard', up:true, interface:'wg7'}]})};
    assert.equal(mod.tunnelSnapshot(id, {}, metrics).metric.interface, 'wg7');
    assert.equal(mod.tunnelSnapshot(id, {}, metrics).state, 'RUNNING');
    assert.equal(mod.tunnelSnapshot(id, {node:{node_id:'8'}}, metrics).state, 'UNKNOWN');
    assert.equal(mod.tunnelSnapshot(id, {}, {stdout:'bad'}).state, 'UNKNOWN');
});

test('UTC intent does not imply acceleration and IP fallback respects the local observer', () => {
    const h = pageHarness('utc');
    const tree = h.render({utc:ok({enabled:true,running:true}),utcRelay:failed,cloudNodes:failed,
        exp:ok({node:{node_id:'7',peers:[
            {local_node_id:'7',node_id:'8',overlay:'10.0.0.8/24'},
            {local_node_id:'9',node_id:'8',overlay:'10.0.0.9/24'}]}}),
        utcPairs:ok({pairs:[{peer_id:'8',intent:'on',state:'fallback',reason:'lease_expired'},
            {peer_id:'10',intent:'on',state:'tcp',mode:2,bridge_up:true,lease_valid:true}]})});
    assert.ok(tree.some(n => n.textContent === 'UDP fallback · Lease expired' && n.className.includes('mn-badge-warn')));
    assert.ok(tree.some(n => n.textContent === 'TCP accelerated' && n.className.includes('mn-badge-ok')));
    assert.ok(tree.some(n => n.textContent === '10.0.0.8'));
    assert.ok(!tree.some(n => n.textContent === '10.0.0.9'));
});

test('smart_gateway view covers discovery with MAC, groups, overrides, preview, trial, confirm/revert, and non-swallowed errors', async () => {
    const calls = [];
    let currentState = {
        revision: 2,
        lans: ['br-lan'],
        devices: [
            { device_id: 'dev-1', lan_id: 'br-lan', alias: 'Office Laptop', mac: 'aa:bb:cc:dd:ee:11', addresses: ['192.168.1.20'], verified: true, conflict: false },
            { device_id: 'dev-2', lan_id: 'br-lan', alias: 'Guest Phone', mac: 'aa:bb:cc:dd:ee:22', addresses: ['192.168.1.30'], verified: false, conflict: false }
        ],
        exits: [{ node_id: 'exit-hk', enabled: true, via: 'HK' }],
        intent: {
            enabled: true,
            default_policy: 'pol-smart',
            groups: [{ group_id: 'grp-1', name: 'Office', policy_ref: 'pol-hk' }],
            assignments: [
                { device_id: 'dev-1', alias: 'Alice PC', group_id: 'grp-1', policy_ref: 'inherit' },
                { device_id: 'dev-2', alias: '', group_id: '', policy_ref: 'pol-local' }
            ],
            policies: [
                { policy_id: 'pol-smart', scope: 'smart', exit: { mode: 'auto' }, targets: [] },
                { policy_id: 'pol-local', scope: 'local', exit: { mode: 'none' }, targets: [] },
                { policy_id: 'pol-hk', scope: 'all_external', exit: { mode: 'fixed', node_id: 'exit-hk' }, targets: [] }
            ],
            dns: { mode: 'auto', local: ['223.5.5.5'], trusted: ['1.1.1.1'], private_domains: ['lan'] }
        },
        effective: {
            'dev-1': { policy: { policy_id: 'pol-hk', scope: 'all_external', exit: { mode: 'fixed', node_id: 'exit-hk' }, targets: [] }, source: 'group' },
            'dev-2': { policy: { policy_id: 'pol-local', scope: 'local', exit: { mode: 'none' }, targets: [] }, source: 'device' }
        },
        warning: 'DNS protection warming up',
        dns_status: {
            health: [{ endpoint: '223.5.5.5', pool: 'local', samples: 3, successes: 3, latency_ms: 9, state: 'healthy', selected: true }]
        },
        trial: null
    };

    const h = pageHarness('smart_gateway', {
        'smart-gateway-state': () => { calls.push('state'); return reply(currentState); },
        'smart-gateway-plan': (cfg) => {
            calls.push('plan');
            const parsed = JSON.parse(cfg);
            assert.equal(parsed.base_revision, 2);
            return reply({ plan_id: 'plan-99', affected: ['dev-1'], effective: currentState.effective });
        },
        'smart-gateway-trial': (cfg) => {
            calls.push('trial');
            const parsed = JSON.parse(cfg);
            assert.equal(parsed.plan_id, 'plan-99');
            const trial = { operation_id: 'op-99', deadline: Math.floor(Date.now() / 1000) + 60 };
            currentState = Object.assign({}, currentState, { trial });
            return reply(trial);
        },
        'smart-gateway-confirm': (cfg) => {
            calls.push('confirm');
            assert.equal(JSON.parse(cfg).operation_id, 'op-99');
            currentState = Object.assign({}, currentState, { revision: 3, trial: null });
            return reply({ revision: 3 });
        },
        'smart-gateway-revert': (cfg) => {
            calls.push('revert');
            assert.equal(JSON.parse(cfg).operation_id, 'op-99');
            currentState = Object.assign({}, currentState, { trial: null });
            return reply({ result: 'reverted' });
        }
    }, {
        setTimeout: () => 0,
        clearTimeout: () => {},
        URL, window: { confirm: text => text.includes('Renamed QA') },
        E: function(tag, attrs, children) {
            const node = makeNode(tag, attrs, children);
            node.appendChild = child => { node.children.push(child); return child; };
            node.addEventListener = () => {};
            node.querySelectorAll = sel => {
                const tags = sel.split(',').map(s => s.trim().toLowerCase());
                const found = [];
                walk(node, n => { if (tags.includes(String(n.tag || '').toLowerCase())) found.push(n); });
                return found;
            };
            return node;
        }
    });

    const data = await h.view.load();
    const syncElements = () => {
        const list = [];
        walk(h.view.box, n => list.push(n));
        return list;
    };
    const findBtn = label => syncElements().find(n => n.tag === 'button' && n.textContent === label);

    let tree = h.render(data);
    // Managed GNB without gateway.pins and a pre-existing SmartDNS service.
    const router = structuredClone(data);
    router.gateway = { fixed_exit_supported: false, external_dns: 'smartdns' };
    router.revision = 0;
    router.intent.dns = { mode: 'auto' };
    router.intent.policies = [{ policy_id: 'local', scope: 'local', exit: { mode: 'none' } },
        { policy_id: 'smart', scope: 'smart', exit: { mode: 'auto' } }];
    router.intent.default_policy = 'smart';
    router.intent.assignments = [];
    router.intent.groups = [];
    h.view.setState(router);
    assert.equal(h.view.draft.dns.mode, 'preserve');
    assert.equal(router.intent.dns.mode, 'auto');
    assert.equal(syncElements().find(n => n.attrs?.['aria-label'] === 'Exit').children.length, 1);
    assert.ok(!syncElements().some(n => n.tag === 'option' && n.value === '@exit-hk'));
    router.revision = 1;
    h.view.setState(router);
    assert.equal(h.view.draft.dns.mode, 'auto');
    h.view.setState(data);
    const tables = syncElements().filter(n => n.tag === 'table');
    assert.deepEqual(tables.map(t => t.children[0].children[0].children.length), [3, 5, 4]);
    for (const table of tables) {
        const headers = table.children[0].children[0].children;
        for (const row of table.children[1].children) {
            assert.equal(row.children.length, headers.length);
            row.children.forEach((cell, i) => assert.equal(cell.attrs['data-title'], headers[i].textContent));
        }
    }
    const labels = syncElements().filter(n => n.className === 'cbi-value-title');
    assert.ok(labels.length >= 9);
    for (const label of labels) assert.ok(syncElements().some(n => n.id === label.attrs.for));
    // 验证重启/加载后回显：IP、MAC、分组、单机覆盖、DNS 状态、告警
    assert.ok(tree.some(n => n.textContent.includes('aa:bb:cc:dd:ee:11')));
    assert.ok(tree.some(n => n.textContent.includes('192.168.1.20')));
    assert.ok(tree.some(n => n.textContent.includes('Group · All external traffic · exit-hk')));
    assert.ok(tree.some(n => n.textContent.includes('Device override · Local internet')));
    assert.ok(tree.some(n => n.textContent.includes('DNS protection warming up')));
    assert.ok(tree.some(n => n.textContent.includes('Local · 223.5.5.5 · Healthy · 3/3 · 9 ms · Selected')));

    const alias = syncElements().find(n => n.tag === 'input' && n.value === 'Alice PC');
    const search = syncElements().find(n => n.attrs['aria-label'] === 'Search name, IP, MAC');
    alias.value = 'Renamed QA';
    alias.attrs.input({ target: alias });
    search.attrs.input({ target: { value: 'renamed qa' } });
    assert.deepEqual(tables[1].children[1].children.map(row => row.style.display), ['', 'none']);
    search.attrs.input({ target: { value: '' } });

    // 新增并解散设备组
    findBtn('Add device group').click();
    assert.equal(h.view.draft.groups.length, 2);
    findBtn('Dissolve group').click();
    assert.equal(h.view.draft.groups.length, 1);

    // 预览 -> 开始试用 -> 保留设置
    await findBtn('Preview changes').click();
    assert.equal(h.view.plan.plan_id, 'plan-99');
    await findBtn('Start trial').click();
    assert.equal(h.view.state.trial.operation_id, 'op-99');
    assert.ok(findBtn('Keep settings'));
    assert.ok(findBtn('Restore now'));
    await findBtn('Keep settings').click();
    assert.equal(h.view.state.trial, null);
    assert.equal(h.view.notice, 'Settings saved and applied.');

    // 错误信息与告警同时展示，不互相覆盖
    h.view.error = 'Backend rejected change';
    h.view.draw();
    tree = syncElements();
    assert.ok(tree.some(n => n.attrs['data-role'] === 'error' && n.textContent === 'Backend rejected change'));
    assert.ok(tree.some(n => n.attrs['data-role'] === 'warning' && n.textContent === 'DNS protection warming up'));
    assert.deepEqual(calls, ['state', 'plan', 'trial', 'state', 'confirm', 'state']);
});

test('legacy status shows daemon version while an unknown plan never claims up to date', async () => {
    const h = pageHarness('upgrade', {'upgrade-status':()=>reply(null),status:()=>reply({version:'v0.5.0-dev'})});
    const status = await h.view.load();
    const labels = availability => {
        const nodes = [];
        const body = h.view.buildBody(status, {status:'ready',res:ok({availability,changes:[],expires_at:'0001-01-01T00:00:00Z'})}, {});
        body.forEach(part => walk(part, n => nodes.push(n.textContent)));
        return nodes;
    };
    const unknown = labels('unknown');
    assert.ok(unknown.includes('v0.5.0-dev'));
    assert.ok(unknown.includes('Unknown'));
    assert.ok(!unknown.includes('Up to date'));
    assert.ok(!unknown.includes('Expired'));
    assert.ok(!unknown.includes('All managed packages are up to date.'));
    assert.ok(labels('current').includes('Up to date'));
    const legacy = {availability:'updates_available',install_mode:'legacy',changes:[],problems:['receipt missing']};
    for (const digest of ['bad', 'a'.repeat(64)]) {
        const tree=[];
        const plan={...legacy,index_digests:{'mynet-agent':digest}};
        h.view.buildBody(status,{status:'ready',res:ok(plan)},{}).forEach(part=>walk(part,n=>tree.push(n)));
        assert.equal(tree.some(n=>n.textContent==='Signature verified'),digest.length===64);
        assert.ok(!tree.some(n=>n.textContent==='Up to date'));
        assert.ok(!tree.some(n=>n.textContent==='Apply Confirmed Upgrade' && !n.disabled));
    }
});

test('route search composes with the VPN filter and canceling apply performs no mutation', async () => {
    let writes = 0;
    const h = pageHarness('operations', {'route-apply': () => { writes++; return reply({}); }});
    h.mod.confirmAction = () => Promise.resolve(false);
    const tree = h.render({status:ok({}),exp:ok({}),identity:ok({}),metrics:ok({}),logs:ok([]),
        routes:ok({routes:[{dest:'10.1.2.0/24',dev:'gnb_tun_16'}, {dest:'10.2.3.0/24',dev:'br-lan'}]})});
    const query = tree.find(n => n.type === 'search');
    const filter = tree.find(n => n.type === 'checkbox');
    const count = tree.find(n => n.attrs['aria-live'] === 'polite' && n.className.includes('mn-mono'));
    query.value = 'BR-LAN';
    query.dispatch('input');
    assert.equal(count.textContent, '1 / 2');
    filter.checked = true;
    filter.dispatch('change');
    assert.equal(count.textContent, '0 / 1');
    query.value = '';
    query.dispatch('input');
    assert.equal(count.textContent, '1 / 1');
    await h.button('Apply All Configured Routes').click();
    assert.equal(writes, 0);
});

test('offline exit hints use local peer IP and never treat a rejected session as synced', () => {
    const h = pageHarness('proxy');
    const tree = h.render({
        proxy:ok({local:{policy:{enabled:true,role:'client',exits:[{node_id:'5'}]}}}),
        identity:ok({node_id:'1'}), cloudNodes:{ok:false,error:{code:'session-rejected',raw:{status:401}}},
        exp:ok({node:{node_id:'1',peers:[{local_node_id:'1',node_id:'5',overlay:'10.0.0.5'}]}})
    });
    assert.ok(tree.some(n => n.textContent === '10.0.0.5'));
    assert.ok(tree.some(n => n.textContent === 'Session expired'));
    assert.ok(!tree.some(n => n.textContent === 'Synced'));
});

test('compiled LuCI translations use the whitespace-normalized cbi.js lookup key', () => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mynet-lmo-'));
    try {
        const out = path.join(dir, 'test.lmo');
        require('node:child_process').execFileSync('python3', [
            path.join(root, 'tools/po2lmo.py'), path.join(root, 'po/zh-cn/mynet.po'), out
        ]);
        const lmo = fs.readFileSync(out);
        const index = lmo.readUInt32BE(lmo.length - 4);
        const matches = [];
        // cbi.js sfh(trimws('Delete runtime kernel route for ')).
        for (let i = index; i < lmo.length - 4; i += 16) {
            if (lmo.readUInt32BE(i) !== 0x5db8f4d0) continue;
            const offset = lmo.readUInt32BE(i + 8);
            matches.push(lmo.toString('utf8', offset, offset + lmo.readUInt32BE(i + 12)));
        }
        assert.equal(matches.length, 1);
        assert.match(matches[0], /删除/);
    } finally {
        fs.rmSync(dir, { recursive:true });
    }
});

test('cloud inventory can include local-only peers without enabling cloud actions for them', () => {
    const h = pageHarness('node');
    const rows = h.render({
        identity:ok({node_id:'1',driver:'gnb',tenant_id:'a',node_name:'Self'}),
        exp:ok({node:{node_id:'1',peers:[
            {node_id:'2',local_node_id:'1',connection_status:'direct'},
            {node_id:'3',local_node_id:'1',connection_status:'direct',overlay:'10.1.1.3'},
            {node_id:'4',local_node_id:'9',connection_status:'direct',overlay:'10.1.1.4'}]}}),
        nodes:ok({nodes:[{node_id:'2',device_status:'offline'},{node_id:'1',device_status:'online'}]})
    });
    const box = h.field('mn-show-local');
    const count = rows.find(n => n.className === 'mn-muted mn-mono');
    const peer = rows.find(n => n.className === 'tr' && n.children.some(c => c.children?.[0]?.textContent==='10.1.1.3'));
    assert.equal(peer.style.display, 'none');
    assert.equal(count.textContent, '2 / 2');
    box.checked = true;
    box.dispatch('change');
    assert.equal(peer.style.display, '');
    assert.equal(count.textContent, '3 / 3');
    assert.equal(rows.filter(n => n.textContent === 'Switch Node').length, 1);
    assert.ok(!rows.some(n => n.textContent === '10.1.1.4'));
    assert.ok(rows.some(n => n.textContent === 'Offline'));
});

test('proxy never hides an optional selected exit, reports missing evidence, and skips unchanged writes', async () => {
    const saved=[];
    const h=pageHarness('proxy',{'proxy-set': value=>{saved.push(value);return reply({});}});
    const tree=h.render({proxy:ok({local:{policy:{enabled:true,role:'client',exits:[{node_id:'3'}]}},
        exit_runtime:{summary:{entries:[{node_id:'3',link:'direct',reachable:false,error:'no lastping'}]}}}),
        identity:ok({node_id:'1'}),cloudNodes:ok({nodes:[{node_id:'1'},{node_id:'3',node_type:4},{node_id:'4',node_name:'Extra'}]})});
    assert.ok(tree.some(n=>n.textContent==='Receive time unavailable'));
    assert.ok(tree.some(n=>n.textContent==='Tunnel reachable 0 / 1'));
    await h.button('Save & Apply Proxy Policy').click();
    assert.equal(saved.length,0);
    const toggle=h.field('mn-show-exits');
    const extra=tree.find(n=>n.type==='checkbox'&&n.attrs['aria-label']?.includes('Extra'));
    const row=tree.find(n=>n.children.some(c=>c.children?.includes(extra)));
    const fields=tree.filter(n=>n.type==='number' && n.attrs['aria-label']?.includes('Extra'));
    assert.equal(fields.length,2);
    assert.ok(fields.every(n=>n.disabled));
    assert.equal(row.style.display,'none');
    toggle.checked=true; toggle.dispatch('change');
    extra.checked=true; extra.dispatch('change');
    toggle.checked=false; toggle.dispatch('change');
    assert.equal(row.style.display,'');
    assert.equal(h.field('mn-exit-count').textContent,'Selected exits 2 / 8');
    assert.ok(fields.every(n=>!n.disabled));
    change(fields[1],'101');
    await h.button('Save & Apply Proxy Policy').click();
    assert.equal(saved.length,0);
    extra.checked=false; extra.dispatch('change');
    assert.ok(fields.every(n=>n.disabled));
    assert.equal(h.button('Reset Changes').disabled,true);
    await h.button('Save & Apply Proxy Policy').click();
    assert.equal(saved.length,0);
    extra.checked=true; extra.dispatch('change');
    h.mod.confirmAction=()=>Promise.resolve(false);
    await h.button('Refresh').click();
    assert.equal(extra.checked,true);
    await h.button('Reset Changes').click();
    assert.equal(row.style.display,'none');
    assert.equal(extra.checked,false);
});

test('UTC requires live TCP evidence and confirms explicit pair requests exactly once', async () => {
    const writes=[];
    const h=pageHarness('utc',{'utc-pair-set':(...args)=>{writes.push(args);return reply({});}});
    const pair={intent:'on',state:'tcp',mode:2,bridge_up:true,lease_valid:true};
    const data={utc:ok({enabled:true,running:true}),utcRelay:failed,cloudNodes:ok({nodes:[]}),
        exp:ok({node:{node_id:'1',peers:[
            {node_id:'1',is_self:true},{node_id:'2',local_node_id:'1'},{node_id:'3',local_node_id:'7'},
            {node_id:'5',local_node_id:'1'},{node_id:'4',local_node_id:'1'}]}}),
        utcPairs:ok({enabled:true,running:true,pairs:[{...pair,peer_id:'2'},
            {...pair,peer_id:'4',state:'fallback',reason:'lease_expired'},
            {...pair,peer_id:'6',expires_at:1},{...pair,peer_id:'7',bridge_up:false},
            {...pair,peer_id:'8',lease_valid:false},{...pair,peer_id:'9',mode:0}]})};
    const tree=h.render(data);
    assert.equal(tree.filter(n=>n.textContent==='TCP accelerated').length,1);
    const select=h.field('mn-utc-peer');
    assert.deepEqual(Array.from(select.options,o=>o.attrs.value),['','4','5']);
    let refreshes=0;
    h.view.refresh=async()=>{refreshes++;};
    await h.button('Refresh').click();
    assert.equal(refreshes,1);
    h.mod.confirmAction=()=>Promise.resolve(false);
    change(select,'4');
    await h.button('Refresh').click();
    assert.equal(refreshes,1);
    assert.equal(select.value,'4');
    await h.button('Save & Apply').click();
    assert.deepEqual(writes,[]);
    h.mod.confirmAction=()=>Promise.resolve(true);
    change(select,'5');
    await Promise.all([h.button('Save & Apply').click(),h.button('Save & Apply').click()]);
    assert.deepEqual(writes,[['5','on']]);
    const paused=h.render({...data,utc:ok({enabled:true,running:false})});
    assert.ok(!paused.some(n=>n.textContent==='TCP accelerated'));
});

test('legacy bookmarks redirect only for takeover or active trials', async () => {
    for (const [state, redirect] of [
        [{},false], [{gateway:{unified:false,migration:'compatible'}},false],
        [{gateway:{unified:true,migration:'legacy'}},false],
        [{gateway:{unified:true,migration:'blocked'}},false],
        [{gateway:{unified:true,migration:'fresh'}},true],
        [{gateway:{unified:true,migration:'compatible'}},true], [{trial:{}},true]
    ]) {
        let destination = '';
        const h = pageHarness('proxy', {'smart-gateway-state':()=>reply(state)},
            {window:{location:{replace:url=>{destination=url;}}}});
        h.view.fetchAll = () => ({legacy:true});
        const result = await h.view.load();
        assert.equal(destination, redirect ? 'admin/services/mynet/smart-gateway' : '');
        assert.equal(!!result.legacy,!redirect);
    }
});

test('compatibility editor preserves old routes and rejects a changed baseline or active trial', async () => {
    let state = {gateway:{unified:true,migration:'compatible',compatibility_editor:true,baseline_id:'first'}};
    const h = pageHarness('proxy', {'smart-gateway-state':()=>reply(state)},
        {window:{location:{hash:'#compatibility',replace:()=>assert.fail('unexpected redirect')}}});
    h.view.fetchAll = opts => ({legacy:opts.force});
    assert.ok((await h.view.load()).legacy);
    await h.view.checkOriginal();
    state.gateway.baseline_id='second';
    await assert.rejects(h.view.checkOriginal(), /Original settings changed/);
    state.gateway.baseline_id='first';
    state.trial={};
    await assert.rejects(h.view.checkOriginal(), /Original settings changed/);
});

test('all MyNet routes hide proxy navigation before gateway RPC resolves', async () => {
    const menu = JSON.parse(fs.readFileSync(menuPath, 'utf8'));
    for (const route of Object.keys(menu)) {
        for (const unified of [true, false, null]) {
            let style;
            let calls = 0;
            const document = {
                head: { appendChild(node) { style = node; } },
                createElement: () => ({ remove() { style = null; } }),
                getElementById: () => style
            };
            const window = { location: { pathname: '/cgi-bin/luci/' + route } };
            const { mod } = loadRpc({
                'smart-gateway-state': async () => {
                    calls++;
                    if (unified === null) throw new Error('offline');
                    return { success: true, data: { gateway: { unified, migration: 'fresh' } } };
                }
            }, undefined, { document, window });
            assert.match(style.textContent, /proxy-nav.*display:none/, route);
            if (['mynet/smart_gateway', 'mynet/proxy', 'mynet/plugins'].includes(menu[route].action.path))
                await mod.smartGatewayState().catch(() => {});
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(calls, 1, route);
            assert.equal(!!style, unified === true, route);
        }
    }
});
