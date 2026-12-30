const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Executes the bridge's JS-compatible subset with ucode/transport stubs, not a rpcd host.
const source = fs.readFileSync(path.join(__dirname, '../root/usr/share/rpcd/ucode/mynet.uc'), 'utf8')
    .replace("import { popen } from 'fs';", '');
function bridge(body = '{"success":true,"data":{}}', status = 200, exit = 0) {
    const commands = [];
    let now = 1000;
    const context = {
        type: v => Array.isArray(v) ? 'array' : typeof v,
        popen(cmd) {
            commands.push(cmd);
            return { read: () => `${body}\n${status}`, close: () => exit };
        },
        time: () => now,
        trim: s => s.trim(), replace: (s, a, b) => s.split(a).join(b),
        sprintf: (_, v) => JSON.stringify(v), json: JSON.parse,
        substr: (s, from, length) => s.substr(from, length), rindex: (s, part) => s.lastIndexOf(part),
        join: (sep, arr) => arr.join(sep),
        match: (s, re) => s.match(re), length: v => v.length, push: (a, ...v) => a.push(...v),
    };
    return {
        methods: vm.runInNewContext(`(function(){${source}})()`, context).mynet,
        commands,
        advance(sec) { now += sec; }
    };
}
for (const [label, body, status, exit, error] of [
    ['non-JSON', '<html>gateway</html>', 200, 0, 'bad-json'],
    ['null', 'null', 200, 0, 'invalid-envelope'],
    ['array', '[]', 200, 0, 'invalid-envelope'],
    ['missing success', '{}', 200, 0, 'invalid-envelope'],
    ['string success', '{"success":"true"}', 200, 0, 'invalid-envelope'],
    ['boolean', 'true', 200, 0, 'invalid-envelope'],
    ['truncated success', '{"success":true}', 200, 28, 'timeout'],
    ['failed transport', '{"success":true}', 200, 7, 'daemon-unavailable'],
    ['failed close', '{"success":true}', 200, null, 'daemon-unavailable'],
    ['conflict', '{}', 409, 0, 'operation-in-progress'],
    ['unauthorized', '{}', 401, 0, 'session-rejected'],
    ['forbidden', '{}', 403, 0, 'session-rejected'],
    ['server error', '{}', 500, 0, 'upstream'],
]) {
    test(label, () => {
        const res = bridge(body, status, exit).methods.status.call({});
        assert.equal(res.success, false); assert.equal(res.error, error);
    });
}
test('HTTP failures expose only a bounded business message and distinguish rejected settings from contention', () => {
    const body = JSON.stringify({reason_code:'UTC_RELAY_CONFIG_FAILED', message:'Invalid port', data:'internal'});
    const res = bridge(body, 409).methods['utc-relay-status'].call({});
    assert.equal(res.error, 'upstream');
    assert.equal(res.detail, 'Invalid port');
    assert.equal(bridge('{"code":"operation_in_progress","message":"Busy"}', 409).methods.connect.call({}).error, 'operation-in-progress');
    assert.equal(bridge(body, 500).methods.runtime.call({}).detail, undefined);
    assert.equal(bridge('<html>internal</html>', 500).methods.status.call({}).detail, undefined);
});

test('business failure stays failure', () => {
    const res = bridge('{"success":false,"message":"rejected"}').methods.status.call({});
    assert.equal(res.success, false); assert.equal(res.message, 'rejected');
});
test('connect without data remains valid', () => {
    const res = bridge('{"success":true,"stage":"ready","steps":[]}').methods.connect.call({});
    assert.equal(res.success, true); assert.equal(res.stage, 'ready');
});
test('method table has fifty entries', () => assert.equal(Object.keys(bridge().methods).length, 50));
test('cloud-nodes gets /api/v1/config/cloud', () => {
    const b = bridge('{"success":true,"data":{"nodes":[{"node_id":"1","node_name":"n1"}],"total":1}}');
    const res = b.methods['cloud-nodes'].call({});
    assert.match(b.commands[0], /\/api\/v1\/config\/cloud/);
    assert.equal(res.success, true);
    assert.equal(res.data.total, 1);
});
test('wizard-login requires email and password and strips unknown fields', () => {
    const b = bridge();
    assert.equal(b.methods['wizard-login'].call({ args: { email: '', password: 'secret' } }).success, false);
    assert.equal(b.methods['wizard-login'].call({ args: { email: 'a@b.c', password: '' } }).success, false);
    assert.equal(b.commands.length, 0);
    b.methods['wizard-login'].call({ args: { email: 'a@b.c', password: 'pw', extra: 'x' } });
    assert.match(b.commands[0], /\/api\/v1\/wizard\/login/);
    assert.match(b.commands[0], /"email":"a@b\.c"/);
    assert.doesNotMatch(b.commands[0], /extra/);
});
test('wizard-logout posts to /api/v1/wizard/logout', () => {
    const b = bridge();
    b.methods['wizard-logout'].call({});
    assert.match(b.commands[0], /-X POST/);
    assert.match(b.commands[0], /\/api\/v1\/wizard\/logout/);
});
test('experience-state gets /api/v1/experience/state', () => {
    const b = bridge();
    b.methods['experience-state'].call({});
    assert.match(b.commands[0], /\/api\/v1\/experience\/state/);
});
test('String booleans and field whitelist', () => {
    const b = bridge();
    b.methods.apply.call({args:{start:'false',injected:'x'}});
    assert.match(b.commands[0], /"start":false/); assert.doesNotMatch(b.commands[0], /injected/);
});
test('policy JSON stays nested', () => {
    const b = bridge();
    b.methods['proxy-set'].call({args:{policy:'{"enabled":false}'}});
    assert.match(b.commands[0], /"policy":\{"enabled":false\}/);
});
test('unknown service never invokes transport', () => {
    const b = bridge();
    assert.equal(b.methods.service.call({args:{action:'status;id'}}).success, false);
    assert.equal(b.commands.length, 0);
});
test('route apply uses fixed Go argv', () => {
    const b = bridge(); b.methods['route-apply'].call({args:{argv:'evil'}});
    assert.match(b.commands[0], /"argv":\["apply","--auto"\]/);
    assert.doesNotMatch(b.commands[0], /evil/);
});
test('remote-monitor-set converts string boolean and rejects invalid values', () => {
    const b = bridge();
    b.methods['remote-monitor-set'].call({args:{enabled:'false',extra:'x'}});
    assert.match(b.commands[0], /\/api\/v1\/policy\/remote-monitor/);
    assert.match(b.commands[0], /"enabled":false/);
    assert.doesNotMatch(b.commands[0], /extra/);
});
test('route-manage enforces strict action/dest/via/dev whitelist', () => {
    const b = bridge();
    assert.equal(b.methods['route-manage'].call({args:{action:'flush',dest:'10.0.0.0/24'}}).success, false);
    assert.equal(b.methods['route-manage'].call({args:{action:'add',dest:'10.0.0.0/24;id'}}).success, false);
    assert.equal(b.commands.length, 0);
    b.methods['route-manage'].call({args:{action:'add',dest:'10.88.0.0/24',via:'10.182.0.1',dev:'gnb_tun_16'}});
    assert.match(b.commands[0], /"argv":\["route","add","--dest","10\.88\.0\.0\/24","--via","10\.182\.0\.1","--dev","gnb_tun_16"\]/);
});
test('utc-accel-set sends PUT with boolean enabled', () => {
    const b = bridge();
    assert.equal(b.methods['utc-accel-set'].call({args:{enabled:'maybe'}}).success, false);
    assert.equal(b.commands.length, 0);
    b.methods['utc-accel-set'].call({args:{enabled:'true'}});
    assert.match(b.commands[0], /-X PUT/);
    assert.match(b.commands[0], /\/api\/v1\/utc\/acceleration/);
    assert.match(b.commands[0], /"enabled":true/);
});
test('utc-pair-set validates peer_id and intent before PUT', () => {
    const b = bridge();
    assert.equal(b.methods['utc-pair-set'].call({args:{peer_id:'../etc',intent:'on'}}).success, false);
    assert.equal(b.methods['utc-pair-set'].call({args:{peer_id:'12345',intent:'auto'}}).success, false);
    assert.equal(b.commands.length, 0);
    b.methods['utc-pair-set'].call({args:{peer_id:'3722810996882027',intent:'on'}});
    assert.match(b.commands[0], /-X PUT/);
    assert.match(b.commands[0], /\/api\/v1\/utc\/pairs\/3722810996882027/);
    assert.match(b.commands[0], /"intent":"on"/);
});
test('utc-relay-status, utc-relay-toggle, and utc-relay-config enforce types and omit empty fields', () => {
    const b = bridge();
    b.methods['utc-relay-status'].call({});
    assert.match(b.commands[0], /\/api\/v1\/utc\/relay\/status/);
    b.methods['utc-relay-toggle'].call({ args: { enabled: 'true' } });
    assert.match(b.commands[1], /-X PUT/);
    assert.match(b.commands[1], /"enabled":true/);
    assert.equal(b.methods['utc-relay-config'].call({ args: { listen_port: 'abc' } }).success, false);
    b.methods['utc-relay-config'].call({ args: { listen_port: '4433', bandwidth_mbps: '50', max_pairs: '', ipv4_external_port: '' } });
    assert.match(b.commands[2], /\/api\/v1\/utc\/relay\/config/);
    assert.match(b.commands[2], /"listen_port":4433/);
    assert.match(b.commands[2], /"bandwidth_mbps":50/);
    assert.doesNotMatch(b.commands[2], /max_pairs/);
});
test('L2 rpcd cache hits within TTL, expires after TTL, and clears on POST/PUT', () => {
    const b = bridge('{"success":true,"data":{"nodes":[],"total":0}}');
    b.methods['cloud-nodes'].call({});
    b.methods['cloud-nodes'].call({});
    assert.equal(b.commands.length, 1);
    b.advance(31);
    b.methods['cloud-nodes'].call({});
    assert.equal(b.commands.length, 2);
    b.methods['wizard-logout'].call({});
    assert.equal(b.commands.length, 3);
    b.methods['cloud-nodes'].call({});
    assert.equal(b.commands.length, 4);
});
test('kernel-routes parses ip -4 route show output including special route types', () => {
    const rawRoutes = 'default via 192.168.0.1 dev eth0 proto static metric 10\n10.182.0.0/16 dev gnb_tun_16 proto kernel scope link\n10.88.0.0/24 via 10.182.0.1 dev gnb_tun_16 metric 50\nblackhole 198.51.100.0/24 proto static';
    const commands = [];
    const context = {
        type: v => Array.isArray(v) ? 'array' : typeof v,
        popen(cmd) {
            commands.push(cmd);
            return { read: () => rawRoutes, close: () => 0 };
        },
        time: () => 1000,
        trim: s => s.trim(), replace: (s, a, b) => s.split(a).join(b),
        sprintf: (_, v) => JSON.stringify(v), json: JSON.parse,
        substr: (s, from, length) => s.substr(from, length), rindex: (s, part) => s.lastIndexOf(part),
        split: (s, sep) => s.split(sep),
        match: (s, re) => s.match(re), length: v => v.length, push: (a, ...v) => a.push(...v),
    };
    const methods = vm.runInNewContext(`(function(){${source}})()`, context).mynet;
    const res = methods['kernel-routes'].call({});
    assert.equal(res.success, true);
    assert.equal(res.data.routes.length, 4);
    assert.equal(res.data.routes[0].dest, 'default');
    assert.equal(res.data.routes[0].via, '192.168.0.1');
    assert.equal(res.data.routes[0].dev, 'eth0');
    assert.equal(res.data.routes[0].metric, '10');
    assert.equal(res.data.routes[1].dev, 'gnb_tun_16');
    assert.equal(res.data.routes[3].type, 'blackhole');
    assert.equal(res.data.routes[3].dest, '198.51.100.0/24');
    assert.equal(res.data.routes[3].proto, 'static');
    assert.match(commands[0], /ip -4 route show/);
});
test('daemon-service enforces start/stop/restart whitelist via /etc/init.d/mynetd', () => {
    const b = bridge();
    assert.equal(b.methods['daemon-service'].call({ args: { action: 'reload;id' } }).success, false);
    assert.equal(b.commands.length, 0);
    const ok = b.methods['daemon-service'].call({ args: { action: 'restart' } });
    assert.equal(ok.success, true);
    assert.match(b.commands[0], /^\/etc\/init\.d\/mynetd restart/);
});
test('upgrade-plan and upgrade-status proxy read-only endpoints with channel validation', () => {
    const b = bridge('{"success":true,"data":{"plan_id":"p1"}}');
    assert.equal(b.methods['upgrade-plan'].call({ args: { channel: 'nightly' } }).success, false);
    assert.equal(b.commands.length, 0);
    const r1 = b.methods['upgrade-plan'].call({ args: { channel: 'beta', package: 'mynet-agent' } });
    assert.equal(r1.success, true);
    assert.match(b.commands[0], /\/api\/v1\/upgrade\/plan\?channel=beta&package=mynet-agent/);
    const r2 = b.methods['upgrade-status'].call({});
    assert.equal(r2.success, true);
    assert.match(b.commands[1], /\/api\/v1\/upgrade\/status/);
});
test('upgrade-run and upgrade-rollback require explicit confirmation and local operator token', () => {
    const commands = [];
    const token = 'a'.repeat(64);
    const context = {
        type: v => Array.isArray(v) ? 'array' : typeof v,
        popen(cmd) {
            commands.push(cmd);
            if (cmd.includes('upgrade-operator.token')) return { read: () => token, close: () => 0 };
            return { read: () => '{"success":true,"data":{"phase":"QUEUED"}}\n200', close: () => 0 };
        },
        time: () => 1000,
        trim: s => s.trim(), replace: (s, a, b) => s.split(a).join(b),
        sprintf: (_, v) => JSON.stringify(v), json: JSON.parse,
        substr: (s, from, length) => s.substr(from, length), rindex: (s, part) => s.lastIndexOf(part),
        join: (sep, arr) => arr.join(sep),
        match: (s, re) => s.match(re), length: v => v.length, push: (a, ...v) => a.push(...v),
    };
    const methods = vm.runInNewContext(`(function(){${source}})()`, context).mynet;
    assert.equal(methods['upgrade-run'].call({ args: { plan_id: 'p1', confirmed: 'false' } }).success, false);
    assert.equal(commands.length, 0);
    const runRes = methods['upgrade-run'].call({ args: { plan_id: 'p1', generation: 'gen-20261218-01', idempotency_key: 'k1', confirmed: 'true' } });
    assert.equal(runRes.success, true);
    assert.match(commands[0], /upgrade-operator\.token/);
    assert.match(commands[1], /Authorization: Bearer /);
    assert.match(commands[1], /"confirmed":true/);
    assert.match(commands[1], /"generation":"gen-20261218-01"/);
    const rbRes = methods['upgrade-rollback'].call({ args: { generation: 'gen-20261218-01', idempotency_key: 'k2', confirmed: 'true' } });
    assert.equal(rbRes.success, true);
    assert.match(commands[3], /\/api\/v1\/upgrade\/rollback/);
    assert.match(commands[3], /"generation":"gen-20261218-01"/);
});
test('luci-native-upgrade updates only luci-app-mynet via opkg/apk without restarting tunnels', () => {
    const b = bridge();
    assert.equal(b.methods['luci-native-upgrade'].call({ args: { confirmed: 'false' } }).success, false);
    assert.equal(b.commands.length, 0);
    const res = b.methods['luci-native-upgrade'].call({ args: { confirmed: 'true' } });
    assert.equal(res.success, true);
    assert.equal(res.data.package, 'luci-app-mynet');
    assert.equal(res.data.tunnel_restarted, false);
    assert.match(b.commands[0], /luci-app-mynet/);
    assert.doesNotMatch(b.commands[0], /\/etc\/init\.d\/mynet/);
});

test('local proxy updates reject non-client policies before transport', () => {
    const b = bridge();
    for (const policy of [{role:'both'}, {role:'server'}, {role:'client',acl:{}}, [], false]) {
        const res = b.methods['proxy-set'].call({args:{policy:JSON.stringify(policy)}});
        assert.equal(res.error, 'bad-param');
    }
    assert.equal(b.commands.length, 0);
});

test('upgrade-plan uses bounded 15s timeout (below rpcd/LuCI limit) and keys cache by channel and package', () => {
    const b = bridge();
    b.methods['upgrade-plan'].call({ args: { channel: 'beta', package: '' } });
    b.methods['upgrade-plan'].call({ args: { channel: 'beta', package: '' } });
    b.methods['upgrade-plan'].call({ args: { channel: 'stable', package: '' } });
    assert.equal(b.commands.length, 2, 'different channels must not share upgrade-plan cache');
    assert.match(b.commands[0], /-m 15 /);
    assert.match(b.commands[0], /channel=beta/);
    assert.match(b.commands[1], /channel=stable/);
});

test('LuCI previews never cache pending results or share synchronous keys', () => {
    const b = bridge('{"success":true,"data":{"checking":true}}');
    const preview = () => b.methods['upgrade-plan'].call({args:{background:'1'}});
    b.methods['upgrade-plan'].call({args:{}});
    preview();
    preview();
    assert.equal(b.commands.length,3);
    assert.match(b.commands[1],/plan\?background=1/);
    assert.equal(b.methods['upgrade-plan'].call({args:{channel:'beta',background:'1'}}).success,false);
});

test('proxy-gateway-dns-status and proxy-gateway-dns-set forward top-level JSON and reject invalid payloads', () => {
    const b = bridge('{"success":true,"data":{"config":{"mode":"takeover"},"chain":{"summary":"dnsmasq[53] -> mynet[1953] -> [223.5.5.5]"}}}');
    const st = b.methods['proxy-gateway-dns-status'].call({});
    assert.equal(st.success, true);
    assert.match(b.commands[0], /\/api\/v1\/plugin\/proxy\/gateway-dns/);
    for (const bad of ['[]', 'null', '"str"', '{bad']) {
        const res = b.methods['proxy-gateway-dns-set'].call({ args: { config: bad } });
        assert.equal(res.error, 'bad-param');
    }
    assert.equal(b.commands.length, 1);
    b.methods['proxy-gateway-dns-set'].call({ args: { config: '{"mode":"takeover","upstream_mode":"smart"}' } });
    assert.match(b.commands[1], /-X POST/);
    assert.match(b.commands[1], /\/api\/v1\/plugin\/proxy\/gateway-dns/);
    assert.match(b.commands[1], /"mode":"takeover"/);
    assert.doesNotMatch(b.commands[1], /"config":\{/);
});

test('service forwards the selected driver, rejects unsupported values and ignores extra argv', () => {
    const b = bridge();
    for (const driver of ['wireguard', 'gnb']) {
        for (const action of ['start', 'stop', 'reload', 'restart']) {
            const res = b.methods.service.call({ args: { driver, action, argv: ['other'] } });
            assert.equal(res.success, true);
            assert.ok(b.commands.at(-1).includes(JSON.stringify({ argv: ['service', action, driver] })));
        }
    }
    assert.equal(b.methods.service.call({ args: { driver: 'other', action: 'stop' } }).success, false);
    assert.equal(b.commands.length, 8);
});

test('active connects the explicit target via the combined endpoint and keeps setup separate', () => {
    const b = bridge();
    const args = { tenant: 'zone', node: '7', vpn_type: 'wireguard', connect: 'true', setup_only: 'false' };
    assert.equal(b.methods.active.call({ args }).success, true);
    assert.ok(b.commands[0].includes('/api/v1/config/activate-connect'));
    assert.ok(b.commands[0].includes('"node":"7"'));
    assert.ok(b.commands[0].includes('"connect":true'));
    for (const patch of [{ tenant: '' }, { node: '' }, { setup_only: 'true' }, { connect: 'invalid' }])
        assert.equal(b.methods.active.call({ args: { ...args, ...patch } }).success, false);
    b.methods.active.call({ args: { ...args, connect: 'false', setup_only: 'true' } });
    assert.equal(b.commands.length, 2);
    assert.ok(b.commands[1].includes('/api/v1/config/active'));
});

test('runtime only exposes metadata, including on a cache hit', () => {
    const b = bridge(JSON.stringify({success: true, data: {
        node_id: '7', interface: 'wg0', peer_count: 3, wg_conf: 'omitted', node_conf: 'omitted', other: 'omitted'
    }}));
    for (let i = 0; i < 2; i++) {
        const result = b.methods.runtime.call({});
        assert.deepEqual(JSON.parse(JSON.stringify(result)), {success: true, data: {node_id: '7', interface: 'wg0', peer_count: 3}});
    }
    assert.equal(b.commands.length, 1);
});

test('smart gateway state bypasses cache and mutations accept object bodies only', () => {
    const b = bridge('{"success":true,"data":{"revision":1}}');
    for (let i = 0; i < 2; i++) b.methods['smart-gateway-state'].call({});
    assert.equal(b.commands.length, 2);
    assert.match(b.commands[0], /\/smart-gateway\/state/);
    for (const op of ['plan', 'trial', 'confirm', 'revert', 'explain', 'dns/check']) {
        const method = b.methods['smart-gateway-' + op.replace('/', '-')];
        const count = b.commands.length;
        assert.equal(method.call({ args: { config: '[]' } }).error, 'bad-param');
        assert.equal(b.commands.length, count);
        method.call({ args: { config: '{"base_revision":1}' } });
        assert.equal(b.commands.length, count + 1);
        assert.ok(b.commands[count].includes('/smart-gateway/' + op));
        assert.match(b.commands[count], /"base_revision":1/);
    }
});

test('smart gateway forwards candidate and operation IDs and reads fresh verification', () => {
    const data = {gateway:{unified:true,migration:'fresh'},verification:{status:'waiting'},remaining_seconds:40};
    const b = bridge(JSON.stringify({success:true,data}));
    for (const op of ['state','state','plan','trial','confirm','revert','explain','dns/check']) {
        const config = JSON.stringify({base_revision:7,plan_id:'p1',operation_id:'t1',candidate:{groups:[]}});
        const result = b.methods['smart-gateway-'+op.replace('/','-')].call({args:{config}});
        assert.deepEqual(result.data,data);
        const cmd = b.commands.at(-1);
        assert.ok(cmd.includes('/api/v1/smart-gateway/'+op));
        if (op !== 'state') assert.ok(cmd.includes(config));
    }
    assert.equal(b.commands.length,8);
});
