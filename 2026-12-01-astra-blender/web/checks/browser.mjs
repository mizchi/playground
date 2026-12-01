// Run the viewer as a user of its controls and retain visual review sheets.
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root=fileURLToPath(new URL('..',import.meta.url));
const models=JSON.parse(await readFile(path.join(root,'catalog.json'),'utf8'));
const tmp=await mkdtemp(path.join(tmpdir(),'astra-web-review-'));
const evidence=path.join(root,'checks/evidence');
await mkdir(evidence,{recursive:true});
const server=await createServer({root, server:{host:'127.0.0.1',port:0},logLevel:'error'});
await server.listen();
const url=server.resolvedUrls.local[0];
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
const issues=[];
let passed=false;
try {
  const page=await browser.newPage({viewport:{width:1250,height:850}, deviceScaleFactor:1});
  page.on('pageerror',e=>issues.push(e.message));
  page.on('console',m=>{if (m.type()==='error') issues.push(m.text());});
  page.on('response',r=>{if (r.status()>=400) issues.push(r.status()+' '+r.url());});
  await page.goto(url);
  const loaded=id=>page.locator('#stage[data-loaded="'+id+'"]').waitFor({timeout:40000});
  const setFrame=async value=>{
    await page.locator('#scrub').fill(String(value));
    assert.equal(Number(await page.locator('#scrub').inputValue()),value);
  };
  const snap=(name)=>page.locator('canvas').screenshot({path:path.join(tmp,name+'.png'),
    style:'.view-tools{visibility:hidden!important}'});
  for (const m of models) {
    await page.locator('[data-model="'+m.id+'"]').click();
    await loaded(m.id);
    assert.equal(await page.locator('h1').innerText(),m.name);
    assert.equal(await page.locator('#metrics dd').count(),2);
    for (const [angle,f,name] of [['正面',1,'front'],['斜め',17,'hero'],['側面',17,'side'],['背面',9,'back']]) {
      await page.getByRole('button',{name:angle,exact:true}).click();
      await setFrame(f);
      await snap(m.id+'-'+name);
    }
    await page.getByRole('button',{name:'斜め',exact:true}).click();
    await setFrame(1); await snap(m.id+'-start');
    await setFrame(33); await snap(m.id+'-end');
    await page.locator('#mode-reference').click();
    assert.equal(await page.locator('#references img').count(),4);
    await page.locator('#references button').first().click();
    assert.equal(await page.locator('dialog').evaluate(d=>d.open),true);
    await page.locator('#close').click(); await page.locator('#mode-live').click();
  }
  await page.locator('#filters button').getByText('人物',{exact:true}).click();
  assert.equal(await page.locator('.item').count(),3);
  await page.locator('[data-model="porter"]').click(); await loaded('porter');
  await page.locator('#filters button').getByText('すべて',{exact:true}).click();
  await page.locator('[data-model="bellows"]').click(); await loaded('bellows');
  await page.locator('#next').click(); assert.equal(await page.locator('#scrub').inputValue(),'18');
  await page.locator('#prev').click(); await page.locator('#speed').selectOption('2');
  await page.locator('#play').click();
  await page.waitForFunction(()=>document.querySelector('#scrub').value!=='17');
  await page.locator('#play').click();
  assert.equal(await page.locator('#play').getAttribute('aria-label'),'再生');
  await page.locator('#grid').click(); assert.equal(await page.locator('#grid').getAttribute('aria-pressed'),'false');
  await page.locator('#grid').click();
  const canvas=await page.locator('canvas').boundingBox();
  await page.mouse.move(canvas.x+canvas.width*.4,canvas.y+canvas.height*.5);
  await page.mouse.down(); await page.mouse.move(canvas.x+canvas.width*.6,canvas.y+canvas.height*.55,{steps:6}); await page.mouse.up();
  await page.mouse.wheel(0,-120);
  assert.equal(await page.locator('#angles [aria-pressed=true]').count(),0);
  await page.locator('#reset').click(); await page.locator('#speed').selectOption('1'); await setFrame(17);
  const downloaded=page.waitForEvent('download');
  await page.locator('#download').click();
  assert.equal((await downloaded).suggestedFilename(),'bellows.glb');
  await page.screenshot({path:path.join(evidence,'desktop.jpg'),quality:86});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.locator('#filters button').getByText('自然物',{exact:true}).click();
  await page.locator('[data-model="jelly"]').click(); await loaded('jelly');
  await page.screenshot({path:path.join(evidence,'mobile.jpg'),quality:86});
  assert.deepEqual(issues,[]);
  execFileSync('python3',[path.join(root,'checks/sheets.py'),tmp,evidence],{stdio:'inherit'});
  passed=true;
  console.log('9 models, four camera views, pose change and return, transport, download and mobile controls passed.');
} finally {
  await browser.close(); await server.close();
  if (passed) await rm(tmp,{recursive:true,force:true});
  else console.error('Inspection screenshots:',tmp);
}
