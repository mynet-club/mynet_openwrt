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
        popen(cmd) {
            commands.push(cmd);
            return { read: () => `${body}\n${status}`, close: () => exit };
        },
        time: () => now,
        trim: s => s.trim(), replace: (s, a, b) => s.split(a).join(b),
        sprintf: (_, v) => JSON.stringify(v), json: JSON.parse,
        substr: (s, from, length) => s.substr(from, length), rindex: (s, part) => s.lastIndexOf(part),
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
test('business failure stays failure', () => {
    const res = bridge('{"success":false,"message":"rejected"}').methods.status.call({});
    assert.equal(res.success, false); assert.equal(res.message, 'rejected');
});
test('connect without data remains valid', () => {
    const res = bridge('{"success":true,"stage":"ready","steps":[]}').methods.connect.call({});
    assert.equal(res.success, true); assert.equal(res.stage, 'ready');
});
test('method table has thirty-one entries', () => assert.equal(Object.keys(bridge().methods).length, 31));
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
