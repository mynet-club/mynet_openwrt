'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../htdocs/luci-static/resources/view/mynet/proxy.js'), 'utf8');
const fn = new Function('_', source.slice(source.indexOf('function exitRecoveryLabel'), source.indexOf('function resolveProxySplit')) + 'return exitRecoveryLabel;')(s => s);
test('recovery requires a live matching exit, independent of active tier', () => {
    const row = { node_id: 7, reachable: true, recovering: true, active_tier: true };
    const data = { exit_runtime: { summary: { entries: [row] } } };
    assert.equal(fn({}, 7), '');
    assert.equal(fn(data, 8), '');
    assert.equal(fn(data, '7'), 'Confirming recovery');
    row.reachable = false;
    assert.equal(fn(data, 7), '');
    delete row.recovering;
    row.reachable = true;
    assert.equal(fn(data, 7), '');
});
