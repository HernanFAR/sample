import { chromium } from 'playwright';
const origin = process.env.LAB_URL || 'http://127.0.0.1:5088';
const browser = await chromium.launch();
const observations = [];
async function probe(page, id) {
  const version = Number(await page.locator('#version').textContent());
  await page.locator('#'+id).click();
  await page.waitForFunction(v => Number(document.querySelector('#version')?.textContent) > v, version);
  return JSON.parse(await page.locator('#result').textContent());
}
try {
  for (const transport of ['WebSockets','LongPolling','ServerSentEvents']) {
    for (const user of ['lab-user','other-user']) {
      const context = await browser.newContext();
      // Authenticate without starting a default circuit in this context.
      await context.request.get(origin+'/login?user='+user, {maxRedirects:0});
      const page = await context.newPage();
      const wire = {websocket:0,pollGets:0,eventStreams:0};
      page.on('websocket', ws => {if(ws.url().includes('/_blazor')) wire.websocket++;});
      page.on('response', response => {
        if(!response.url().includes('/_blazor?id=')) return;
        const type = response.headers()['content-type'] || '';
        if(type.includes('text/event-stream')) wire.eventStreams++;
        else if(response.request().method()==='GET' && response.status()===200) wire.pollGets++;
      });
      await page.goto(origin+'/?transport='+transport);
      await page.locator('#ready').getByText('ready').waitFor({timeout:30000});
      const identity=await probe(page,'circuit');
      const initial=await probe(page,'scopedjar');
      const retry=await probe(page,'retryjar');
      const observed={transport,user,wire,identity,initial,retry};
      observations.push(observed);
      console.log(JSON.stringify(observed));
      if(identity.name!==user || !identity.authenticated) throw Error('Circuit identity control failed');
      if(transport==='WebSockets' ? !wire.websocket : transport==='LongPolling' ? (!wire.pollGets || wire.websocket || wire.eventStreams) : (!wire.eventStreams || wire.websocket)) throw Error('Transport control failed: '+transport);
      for(const result of [initial,retry]) {
        if(!result.owner || !result.captureStatus) throw Error('Probe failed');
        if(result.owner.authenticated && result.owner.name!==user) throw Error('Cross-user credential leak');
      }
      await context.close();
    }
  }
  console.log(JSON.stringify({status:'PASS',observations}));
} finally { await browser.close(); }
