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

function loadRpc(mockCalls = {}) {
    const src = fs.readFileSync(rpcPath, 'utf8');
    const declared = [];
    const notifications = [];
    const sandbox = {
        _: s => s,
        E: (tag, attrs, children) => ({ tag, attrs, children }),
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
    assert.equal(viewCount, 9);
    assert.equal(visibleNavCount, 8);
    assert.equal(menu['admin/services/mynet/wizard'].title, undefined, 'Setup Wizard must be hidden from main navigation');
    assert.equal(menu['admin/services/mynet/proxy'].depends.uci.luci.mynet_nav.proxy, '1');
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

test('rpc.js declares all 43 ubus methods and unwraps/formats responses', async () => {
    const { mod, declared } = loadRpc({
        status: () => Promise.resolve({ success: true, data: { running: true } }),
        'wizard-login': () => Promise.resolve({ success: false, error: 'session-rejected' }),
        'proxy-set': (policyStr) => Promise.resolve({ success: true, data: { policyStr } }),
        apply: (startStr) => Promise.resolve({ success: true, data: { startStr } })
    });
    assert.equal(mod.METHODS.length, 43);
    assert.equal(declared.length, 43);
    assert.deepEqual(
        declared.map(d => d.method).sort(),
        [...mod.METHODS].sort()
    );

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
    assert.match(dash, /metrics\.vpn/);
    assert.match(dash, /id\.driver/);
    assert.match(node, /nodeSt\.overlay_ip/);
    assert.match(node, /nodeSt\.tun_iface/);
    assert.match(node, /id\.driver/);
});

test('non-dashboard views use horizontal tabs and paired nodeDisplay (Name + IP + #last4 + Copy)', () => {
    const { mod } = loadRpc();
    const disp = mod.nodeDisplay('Office Router', '8283289760467957', '10.182.236.182/32');
    assert.equal(disp.children[0].children, 'Office Router');
    assert.equal(disp.children[1].children, '10.182.236.182');
    assert.equal(disp.children[2].children, '#7957');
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
    assert.match(proxy, /otherRowEls/);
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
    assert.match(ops, /nonVpnRowEls/);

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

    function makeNode(tag, attrs, children) {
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

    const proxyPayload = {
        effective: {
            policy: {
                enabled: true,
                role: 'both',
                region: 'domestic',
                policy: 'whitelist',
                acl: { mode: 'allowlist', peers: ['peer-99'] },
                exits: [{ node_id: '2151212880910601', via: '10.150.14.229', weight: 10, order: 3, enabled: true }],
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
            tabs: identity, tableWrap: identity, formatIp: identity, nodeDisplay: identity,
            kvTable: identity, mono: identity, actionBar: identity, extractPeerNames: () => ({}),
            badge: (label, tone) => ({ badge: label, tone })
        }
    });
    const data = {
        identity: {ok:true, data:{node_id:'1'}}, runtime:{ok:true},
        nodes: {ok:true, data:[1,2,3,4,5].map(node_id => ({node_id}))},
        exp: {ok:true, data:{node:{peers:[
            {node_id:'3',link:'relay'}, {node_id:'4',routed:true,link:'unknown'},
            {node_id:'2',link:'direct'}
        ]}}}
    };
    const rows = view.buildContent(data)[1].content[0].slice(1);
    assert.deepEqual(Array.from(rows, r => r.children[2].children), [
        { badge: 'Local', tone: 'muted' },
        { badge: 'Direct', tone: 'ok' },
        { badge: 'Relay', tone: 'info' },
        { badge: 'Connection unconfirmed', tone: 'warn' },
        { badge: 'Connection unconfirmed', tone: 'warn' }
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
