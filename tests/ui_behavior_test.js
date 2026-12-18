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

test('rpc.js declares all 41 ubus methods and unwraps/formats responses', async () => {
    const { mod, declared } = loadRpc({
        status: () => Promise.resolve({ success: true, data: { running: true } }),
        'wizard-login': () => Promise.resolve({ success: false, error: 'session-rejected' }),
        'proxy-set': (policyStr) => Promise.resolve({ success: true, data: { policyStr } }),
        apply: (startStr) => Promise.resolve({ success: true, data: { startStr } })
    });
    assert.equal(mod.METHODS.length, 41);
    assert.equal(declared.length, 41);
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
    assert.match(proxy, /roleSel\.value/);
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
        Promise, Array, Object, String, Number, Math,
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

    const applyBtn = buttons.find(b => b.children[0] === 'Apply Confirmed Upgrade');
    const rollbackBtn = buttons.find(b => b.children[0] === 'Rollback to Previous Generation');
    assert.ok(applyBtn, 'Apply Confirmed Upgrade button must be rendered');
    assert.ok(rollbackBtn, 'Rollback to Previous Generation button must be rendered');
    assert.equal(applyBtn.attrs.disabled, null, 'Apply Confirmed Upgrade button must be enabled for valid PlanV2');
    assert.equal(rollbackBtn.attrs.disabled, undefined, 'Rollback button must be enabled when previous generation exists');

    await applyBtn.attrs.click({ currentTarget: {} });
    assert.equal(calls.run.length, 1);
    assert.equal(calls.run[0].plan_id, 'plan-20261218-001');
    assert.equal(calls.run[0].generation, 'gen-20261218-02');
    assert.equal(calls.run[0].confirmed, true);

    await rollbackBtn.attrs.click({ currentTarget: {} });
    assert.equal(calls.rollback.length, 1);
    assert.equal(calls.rollback[0].generation, 'gen-20261218-02', 'rollback must pass current active generation');
    assert.equal(calls.rollback[0].confirmed, true);
});
