import { chromium } from 'playwright';
const origin = process.env.LAB_URL || 'http://127.0.0.1:5088';
const browser = await chromium.launch();
const observations = [];
const failures = [];
const check = (ok, detail) => { if (!ok) failures.push(detail); };
async function probe(page, id) {
  const v = Number(await page.locator('#version').textContent());
  await page.locator('#'+id).click();
  await page.waitForFunction(previous => Number(document.querySelector('#version')?.textContent) > previous, v);
  return JSON.parse(await page.locator('#result').textContent());
}
async function login(context,user) {
  const response = await context.request.get(origin+'/login?user='+user,{maxRedirects:0});
  if (response.status()!==302) throw Error('Login control failed');
}
async function open(context,transport) {
  const page = await context.newPage();
  const wire = {websocket:0,pollGets:0};
  page.on('websocket', ws => { if(ws.url().includes('/_blazor')) wire.websocket++; });
  page.on('response', response => {
    if(response.url().includes('/_blazor?id=') && response.request().method()==='GET' && response.status()===200) wire.pollGets++;
  });
  await page.goto(origin+'/?transport='+transport);
  await page.locator('#ready').getByText('ready').waitFor({timeout:30000});
  return {page,wire};
}
async function browserIdentity(page) {
  return page.evaluate(async () => (await fetch('/api/whoami',{credentials:'same-origin'})).json());
}
try {
  for (const transport of ['WebSockets','LongPolling']) {
    const a = await browser.newContext();
    const b = await browser.newContext();
    try {
      await login(a,'lab-user'); await login(b,'other-user');
      const [A,B] = await Promise.all([open(a,transport),open(b,transport)]);
      const sibling = await open(a,transport);
      const instances = [[A,'lab-user'],[B,'other-user'],[sibling,'lab-user']];
      const rows = await Promise.all(instances.map(async ([p,user]) => {
        const identity=await probe(p.page,'circuit');
        const accessor=await probe(p.page,'retryjar');
        const hub=await probe(p.page,'hubjar');
        const currentBrowser=await browserIdentity(p.page);
        const row={transport,user,wire:p.wire,identity,accessor,hub,currentBrowser};
        observations.push(row); console.log(JSON.stringify(row));
        check(identity.authenticated && identity.name===user, transport+': wrong circuit identity');
        check(currentBrowser.authenticated && currentBrowser.name===user, transport+': browser control failed');
        check(transport==='WebSockets'?p.wire.websocket>0:!p.wire.websocket&&p.wire.pollGets>0, transport+': transport control failed');
        check(hub.captureStatus==='captured'&&hub.usable&&hub.owner.authenticated&&hub.owner.name===user, transport+': hub capture failed for '+user);
        return row;
      }));
      check(new Set(rows.map(x=>x.hub.scopeId)).size===3, transport+': circuit scope reused');
      // Change the browser session independently; compare the snapshot with
      // a fresh authenticated HTTP request. The stale result is evidence, not a desired guarantee.
      await a.request.get(origin+'/logout');
      const logoutBrowser=await browserIdentity(A.page);
      let afterLogout;
      try { afterLogout=await probe(A.page,'hubjar'); } catch { afterLogout={circuitUnavailable:true}; }
      const afterB=await probe(B.page,'hubjar');
      check(!logoutBrowser.authenticated, transport+': logout HTTP control failed');
      check(afterB.owner?.name==='other-user', transport+': logout affected independent account');
      console.log(JSON.stringify({transport,case:'logout',logoutBrowser,afterLogout,afterB}));
      await login(a,'other-user');
      const switchedBrowser=await browserIdentity(sibling.page);
      let afterSwitch;
      try { afterSwitch=await probe(sibling.page,'hubjar'); } catch { afterSwitch={circuitUnavailable:true}; }
      check(switchedBrowser.name==='other-user', transport+': switch HTTP control failed');
      check(!afterSwitch.owner?.authenticated||afterSwitch.owner.name==='lab-user', transport+': snapshot crossed account');
      console.log(JSON.stringify({transport,case:'account-switch',switchedBrowser,afterSwitch}));
    } finally { await a.close(); await b.close(); }
  }
  console.log(JSON.stringify({status:failures.length?'FAIL':'PASS',failures,observations}));
  if(failures.length) throw Error(failures.join('; '));
} finally { await browser.close(); }
