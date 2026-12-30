"""Isolated LuCI view regression. Run with python3 -B tests/smart_gateway_browser.py."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

source = (Path(__file__).resolve().parents[1] / 'htdocs/luci-static/resources/view/mynet/smart_gateway.js').read_text()
fixture = """
const E=(tag,attrs={},children=[])=>{
 const el=document.createElement(tag);
 for(const [k,v] of Object.entries(attrs))
  if(typeof v==='function') el.addEventListener(k,v);
  else if(v!=null) el.setAttribute(k,v);
 el.append(...[children].flat());
 return el;
};
const state={revision:0,intent:{enabled:false,default_policy:'local',policies:[
 {policy_id:'local',scope:'local',exit:{mode:'none'}},
 {policy_id:'smart',scope:'smart',exit:{mode:'auto'}}]},
 devices:['A','B'].map(device_id=>({device_id,alias:device_id,verified:true})),
 exits:['2','3'].map(node_id=>({node_id,enabled:true})),
 gateway:{unified:true,migration:'fresh',dns_protection:'limited'}};
window.requests=[];
const mynet={
 smartGatewayState:async()=>structuredClone(state),
 smartGatewayPlan:async p=>{requests.push(structuredClone(p));return {plan_id:'plan',warnings:['IPv6 warning'],impact:'group',affected:['A']}},
 smartGatewayTrial:async p=>{
  requests.push(structuredClone(p));state.remaining_seconds=45;
  state.verification={status:'waiting'};
  return state.trial={operation_id:'op',phase:'pending',deadline:1};
 },
 smartGatewayRevert:async p=>{requests.push(p);state.trial=null;state.result='reverted'},
 smartGatewayConfirm:async p=>{requests.push(p);if(state.ignoreConfirm)return;state.trial=null;state.result='confirmed';state.intent=requests.at(-2).candidate},
 smartGatewayExplain:async p=>{requests.push(p);return {reason:'prediction',policy:state.intent.policies[0],source:'default',observed:{exit_name:'Office',at:100,dns:'OK'}}}
};
const view={extend:x=>x},dom={content:(el,c)=>el.replaceChildren(...c)},_=x=>x;
window.fixture=state;
"""
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    print('Chromium', browser.version)
    for width in [375, 1440]:
        page = browser.new_page(viewport={'width':width,'height':850}, offline=True)
        page.set_default_timeout(3000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.evaluate('async()=>{'+fixture+'const v=(()=>{'+source+'})();document.body.append(v.render(await v.load()))}')
        def click(name):
            page.get_by_role('button', name=name, exact=True).click()
        def layout():
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.locator('input[type=checkbox]').first.check()
        click('Preview changes')
        expect(page.get_by_role('alert')).to_contain_text('Choose a device')
        assert page.evaluate('requests.length') == 0
        override = page.locator('[aria-label="Device override"]')
        page.get_by_role('button', name='Smart routing', exact=True).first.click()
        click('Preview changes')
        candidate = page.evaluate('requests[0].candidate')
        assert candidate['default_policy']=='local' and candidate['assignments']==[{'device_id':'A','policy_ref':'smart'}]
        click('Back to editing')
        override.first.select_option('inherit')
        override.last.select_option('@3')
        click('Add device group')
        page.get_by_text('Members',exact=True).click()
        for i in range(2):
            page.locator('details input[type=checkbox]').nth(i).check()
        page.locator('[aria-label="Group policy"]').select_option('@2')
        layout()
        click('Preview changes')
        expect(page.get_by_text('IPv6 warning')).to_be_visible()
        plan = page.evaluate('requests.at(-1)')
        draft = plan['candidate']
        exits = {p['policy_id']:p['exit'].get('node_id') for p in draft['policies']}
        group, = draft['groups']
        assert exits[group['policy_ref']]=='2'
        a,b = draft['assignments']
        assert a['group_id']==b['group_id']==group['group_id']
        assert a['policy_ref']=='inherit' and exits[b['policy_ref']]=='3'
        click('Start trial')
        assert page.evaluate('requests.at(-1)')==dict(plan,plan_id='plan')
        keep = page.get_by_role('button', name='Keep settings')
        expect(keep).to_be_disabled()
        expect(page.get_by_text('45 s')).to_be_visible()
        layout()
        click('Restore now')
        assert page.evaluate('requests.at(-1)')=={'operation_id':'op'}
        expect(override.first).to_have_value('inherit')
        page.locator('input[type=checkbox]').first.check()
        override.first.select_option('smart')
        click('Preview changes')
        click('Start trial')
        page.evaluate("fixture.verification={status:'verified',operation_id:'stale'}")
        click('Refresh')
        expect(keep).to_be_disabled()
        page.evaluate("fixture.verification={status:'verified',operation_id:'op'}")
        click('Refresh')
        page.evaluate("fixture.verification.revision=9")
        click('Refresh')
        expect(keep).to_be_disabled()
        page.evaluate("fixture.verification.revision=0;fixture.trial.phase='recovering'")
        click('Refresh')
        expect(keep).to_be_disabled()
        expect(page.get_by_text('Restoring previous settings',exact=True)).to_be_visible()
        page.evaluate("fixture.trial.phase='pending'")
        click('Refresh')
        page.evaluate("fixture.ignoreConfirm=true")
        keep.click()
        expect(page.get_by_role('alert')).to_contain_text('Could not verify')
        expect(page.get_by_text('Settings saved and applied.')).to_have_count(0)
        page.evaluate("fixture.ignoreConfirm=false;requests.pop()")
        keep.click()
        expect(page.get_by_text('Settings saved and applied.')).to_be_visible()
        page.get_by_text('Check website access',exact=True).click()
        page.locator('[aria-label="LAN devices"]').select_option('A')
        page.locator('[aria-label="Domain or URL"]').fill('https://example.test/private?q=1')
        click('Explain route')
        assert page.evaluate('requests.at(-1)')=={'device_id':'A','target':'example.test'}
        expect(page.get_by_text('prediction',exact=False)).to_contain_text('Office')
        layout()
        assert not errors, errors
        print(width,'PASS first device / group / exception / preview / revert / verification / keep / explain / layout')
        page.close()
    browser.close()
