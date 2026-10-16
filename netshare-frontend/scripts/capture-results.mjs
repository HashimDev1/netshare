// Dedicated headless browser verification; never attaches to a user's profile.
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const output = resolve('../docs/audit/screenshots/phase15a');
await mkdir(output, { recursive: true });
const profile = resolve('../local-backups/phase15a-browser-profile');
const port = 9435;
const portal = process.env.CAPTURE_PORTAL === 'true';
const session = portal ? JSON.parse(await readFile(resolve('../local-backups/phase15a-review-session.json'), 'utf8')) : null;
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
  '--force-device-scale-factor=1', '--window-size=1440,900', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
const failures = [];
let socket, command;
try {
  let target;
  for (let i = 0; i < 50; i++) {
    try { const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(1000) }); target = await response.json(); break; } catch { await delay(200); }
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('Dedicated Chrome test browser did not start.');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) { const entry = pending.get(message.id); if (entry) { clearTimeout(entry.timer); pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); } }
    if (message.method === 'Runtime.exceptionThrown') failures.push(message.params.exceptionDetails.text);
  };
  command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  await command('Page.enable'); await command('Runtime.enable');
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 900 });
  await command('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  if (portal) {
    await command('Page.navigate', { url: 'http://127.0.0.1:5175/login' });
    for (let i=0;i<50;i++) {
      const origin=await command('Runtime.evaluate',{expression:'location.origin',returnByValue:true});
      if(origin.result?.value==='http://127.0.0.1:5175')break;
      await delay(150);
    }
    await command('Runtime.evaluate',{expression:`localStorage.setItem('netshare_token',${JSON.stringify(session.token)});localStorage.setItem('netshare_user',${JSON.stringify(JSON.stringify(session.user))});`});
  }
  const checks = [];
  const views=portal ? ['overview','performance','accessibility','localization','fetch'] : ['overview', 'performance', 'accessibility', 'localization', 'fetch', 'uptime', 'content'];
  for (const view of views) {
    const url=portal ? `http://127.0.0.1:5175/client/${view==='overview'?'results':`tasks/${session.tasks[view]}`}` : `http://127.0.0.1:5173/dev/results?view=${view}`;
    const navigation = await command('Page.navigate', { url });
    if (navigation.errorText) throw new Error(`Navigation failed: ${navigation.errorText}`);
    let ready = false;
    for (let i = 0; i < 60; i++) {
      const state = await command('Runtime.evaluate', { expression: `Boolean(document.querySelector('.ev-demo-banner') && document.querySelector('h1') && ${portal ? "document.body.innerText.includes('Recorded') || document.querySelector('.ev-table')" : `location.search.includes('${view}')`})`, returnByValue: true });
      if (state.result?.value) { ready = true; break; } await delay(150);
    }
    if (!ready) {
      const diagnostic = await command('Runtime.evaluate', { expression: 'document.body.innerText.slice(0,2500)', returnByValue: true });
      throw new Error(`React results page did not render: ${view}. ${diagnostic.result?.value}. Runtime errors: ${failures.join('; ')}`);
    }
    await command('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true });
    const state = await command('Runtime.evaluate', { expression: `JSON.stringify({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scale:visualViewport.scale,overflow:document.documentElement.scrollWidth>innerWidth,demo:document.body.innerText.includes('DEMO DATA'),chart:!!document.querySelector('svg[role="img"]'),body:document.body.innerText.slice(0,180)})`, returnByValue: true });
    const check = { view, ...JSON.parse(state.result.value) };
    if (check.overflow || !check.demo || check.width !== 1440 || check.height !== 900 || check.scale !== 1) failures.push(`Viewport or source-label check failed: ${view}`);
    const screenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await writeFile(resolve(output, `${portal?'portal-':''}${view}.png`), Buffer.from(screenshot.data, 'base64'));
    if (portal && ['overview','performance','fetch'].includes(view)) {
      const selector=view==='overview'?'.ev-table':view==='performance'?'.ev-chart':'.ps-public-fetch-card';
      await command('Runtime.evaluate',{expression:`window.scrollTo(0, document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().top + scrollY - 220)`});
      const detail=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      await writeFile(resolve(output,`portal-${view}-details.png`),Buffer.from(detail.data,'base64'));
    }
    if (portal && view==='overview') {
      await command('Runtime.evaluate',{expression:"document.querySelector('.ev-toolbar select').value='performance_testing';document.querySelector('.ev-toolbar select').dispatchEvent(new Event('change',{bubbles:true}));"});
      let filtered=false;
      for(let i=0;i<40;i++){
        const state=await command('Runtime.evaluate',{expression:"document.querySelectorAll('.ev-table tbody tr').length===1 && document.querySelector('.ev-table tbody')?.innerText.includes('/performance')",returnByValue:true});
        if(state.result?.value){filtered=true;break;}await delay(150);
      }
      check.serviceFilterPassed=filtered;
      if(!filtered)failures.push('Authenticated service filter did not update the execution history.');
    }
    checks.push(check);
  }
  await writeFile(resolve(output, portal?'portal-verification.json':'verification.json'), JSON.stringify({ viewport: '1440x900', zoom: '100%', source: portal?'authenticated APIs / persisted isolated-test fixtures / DEMO DATA':'development-only sample fixtures', checks, failures }, null, 2));
  if (failures.length) throw new Error(failures.join('; '));
  console.log(`Verified and captured ${checks.length} actual React pages at 1440x900, 100% zoom. All pages label DEMO DATA; no overflow or runtime exceptions.`);
} finally {
  if (command) { try { await command('Browser.close'); } catch { /* Browser exit closes CDP. */ } }
  socket?.close(); chrome.kill();
}
