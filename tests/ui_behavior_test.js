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
    for (const [route, def] of Object.entries(menu)) {
        assert.notEqual(def.action.type, 'call', `route ${route} must not use Lua call`);
        if (def.action.type === 'view') {
            viewCount++;
            const target = path.join(root, 'htdocs/luci-static/resources/view', def.action.path + '.js');
            assert.ok(fs.existsSync(target), `missing view file for ${route}: ${target}`);
        }
    }
    assert.equal(viewCount, 5);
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
    }
});

test('rpc.js declares all 31 ubus methods and unwraps/formats responses', async () => {
    const { mod, declared } = loadRpc({
        status: () => Promise.resolve({ success: true, data: { running: true } }),
        'wizard-login': () => Promise.resolve({ success: false, error: 'session-rejected' }),
        'proxy-set': (policyStr) => Promise.resolve({ success: true, data: { policyStr } }),
        apply: (startStr) => Promise.resolve({ success: true, data: { startStr } })
    });
    assert.equal(mod.METHODS.length, 31);
    assert.equal(declared.length, 31);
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

    const tabEl = mod.tabs([
        { key: 'a', label: 'Tab A', content: [] },
        { key: 'b', label: 'Tab B', content: [] }
    ], 'b');
    assert.equal(tabEl.children[0].attrs['class'], 'cbi-tabmenu');
    assert.equal(tabEl.children[0].children[0].attrs['class'], 'cbi-tab-disabled');
    assert.equal(tabEl.children[0].children[1].attrs['class'], 'cbi-tab');

    for (const file of ['wizard.js', 'node.js', 'operations.js', 'plugins.js']) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.match(src, /mynet\.tabs\(/, `${file} must use horizontal tabs`);
    }
    for (const file of ['dashboard.js', 'wizard.js', 'node.js', 'plugins.js']) {
        const src = fs.readFileSync(path.join(viewDir, file), 'utf8');
        assert.match(src, /mynet\.nodeDisplay\(/, `${file} must render nodes via mynet.nodeDisplay`);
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

test('plugins.js renders structured gateway proxy policy form with exit selection and role toggle', () => {
    const src = fs.readFileSync(path.join(viewDir, 'plugins.js'), 'utf8');
    assert.match(src, /proxyWrap\.effective\s*&&\s*proxyWrap\.effective\.policy/);
    assert.match(src, /proxyWrap\.plugin_exits/);
    assert.match(src, /mynet\.raw\.cloudNodes/);
    assert.match(src, /resolveProxySplit/);
    assert.match(src, /role:\s*allowExit\s*\?\s*'both'\s*:\s*'client'/);
});
