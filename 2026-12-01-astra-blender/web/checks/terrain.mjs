// Observe the same controls, downloads and submitted geometry that the user sees.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createField } from '../terrain/field.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const evidence=path.join(root,'checks/evidence/terrain');
await mkdir(evidence,{recursive:true});
const temp=await mkdtemp(path.join(os.tmpdir(),'astra-terrain-'));
const server=await createServer({root,server:{host:'127.0.0.1',port:0},logLevel:'error'});
await server.listen();
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
const results={samples:[],imports:[],worldImports:[],navigation:{}};
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:1360,height:880},deviceScaleFactor:1});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url());});
  const base=server.resolvedUrls.local[0];
  const view=page.locator('#viewport'), scene=page.locator('#landscape');
  const stats=()=>view.evaluate(el=>Object.fromEntries(Object.entries(el.dataset).map(([k,v])=>[k,k==='preset'?v:Number(v)])));
  const ready=(preset,seed,x)=>page.waitForFunction(([p,s,x])=>{
    const d=document.querySelector('#viewport')?.dataset;return d?.preset===p&&+d.seed===s&&+d.x===x;
  },[preset,seed,x],{timeout:20000});
  async function sample(preset,site,seed,x) {
    await ready(preset,seed,x);
    const s=await stats();
    assert(s.tiles<200&&s.resident<120000&&s.spacing<=100);
    assert(s.triangles>0&&s.triangles<=s.resident);
    // The static sky has 2,208 faces. Volcanic water is a two-triangle plane.
    assert([2208,2210].includes(s.submitted-s.triangles));
    assert.equal(+((await page.locator('#elevation').textContent()).replace(/[^\d-]/g,'')),Math.round(createField(preset,seed).height(x,s.z)));
    results.samples.push({site,...s});
    await view.screenshot({path:path.join(temp,preset+'-'+site+'.jpg'),quality:92});
  }
  await page.goto(base);
  await page.getByRole('link',{name:'地形',exact:true}).click();
  for(const type of ['alpine','canyon','volcanic']) {
    await page.locator('button[data-preset="'+type+'"]').click();
    await page.locator('#seed').fill('42');await page.getByRole('button',{name:'適用'}).click();
    await sample(type,'origin',42,0);
    if(type==='alpine')await page.screenshot({path:path.join(evidence,'desktop.jpg'),quality:87});
    await page.locator('#jump').click();await sample(type,'east',42,256000);
    // Compare the center in the actual downloaded mesh to the analytical field.
    const dlPromise=page.waitForEvent('download');await page.locator('#export').click();
    const download=await dlPromise,file=path.join(temp,download.suggestedFilename());
    await download.saveAs(file);
    assert.equal(download.suggestedFilename(),type+'-42-256000-0.obj');
    const obj=await readFile(file,'utf8');
    const center=obj.match(/^v 0 ([\d.-]+) 0 /m);
    assert(center&&Math.abs(+center[1]-createField(type,42).height(256000,0))<.00006);
    const cmd=process.env.BLENDER|| (process.platform==='darwin'?'/Applications/Blender.app/Contents/MacOS/Blender':'blender');
    const output=execFileSync(cmd,['-b','--factory-startup','--python-exit-code','1','--python',
      path.join(root,'checks/terrain_blender.py'),'--',file,'--camera','256000','0'],{encoding:'utf8'});
    results.imports.push(JSON.parse(output.split('\n').find(line=>line.startsWith('{"file"'))));
    await page.locator('#export-area').selectOption('world');
    const worldDownload=page.waitForEvent('download');await page.locator('#export').click();
    const world=await worldDownload;
    assert.equal(world.suggestedFilename(),type+'-42-world-256000-0.obj');
    const worldFile=path.join(temp,world.suggestedFilename());
    await world.saveAs(worldFile);
    const blend=path.join(temp,'alpine-world.blend');
    const options=type==='alpine'?['--save-blend',blend]:[];
    const worldLog=execFileSync(cmd,['-b','--factory-startup','--python-exit-code','1','--python',
      path.join(root,'checks/terrain_blender.py'),'--',worldFile,'--world','--camera','256000','0',...options],{encoding:'utf8'});
    const imported=JSON.parse(worldLog.split('\n').find(line=>line.startsWith('{')));
    assert.equal(imported.triangles_facing_up,(await stats()).resident);
    if(imported.blend)imported.blend=path.basename(blend);
    results.worldImports.push(imported);
    if(type==='alpine'){
      execFileSync(cmd,['-b',blend,'--python-exit-code','1','--python',path.join(root,'checks/terrain_preview.py'),
        '--',path.join(evidence,'blender.jpg'),'256000','0']);
      await copyFile(blend,path.join(evidence,'alpine-world.blend'));
    }
    await page.locator('#export-area').selectOption('patch');
    await page.locator('#home').click();
    await page.locator('#seed').fill('717');await page.getByRole('button',{name:'適用'}).click();
    await sample(type,'seed717',717,0);
  }
  await page.locator('#lod').click();
  assert.equal(await page.locator('#lod').getAttribute('aria-pressed'),'true');
  await view.screenshot({path:path.join(evidence,'lod.jpg'),quality:85});
  await page.locator('#surface').click();
  await page.locator('#map-span').selectOption('1024000');
  await page.waitForFunction(()=>document.querySelector('#map').height===256);
  const rect=await page.locator('#map').boundingBox();
  await page.mouse.click(rect.x+rect.width*.18,rect.y+rect.height*.74);
  await page.waitForFunction(()=>Number(document.querySelector('#viewport').dataset.x)<-300000);
  const far=await stats();assert(far.z>220000);
  await page.locator('#closer').click();
  await page.waitForFunction(before=>Number(document.querySelector('#viewport').dataset.range)<before,far.range);
  const box=await scene.boundingBox();
  await page.mouse.move(box.x+box.width*.45,box.y+box.height*.45);
  await page.mouse.down();await page.mouse.move(box.x+box.width*.55,box.y+box.height*.47,{steps:4});await page.mouse.up();
  await page.waitForFunction(before=>Number(document.querySelector('#viewport').dataset.yaw)!==before,far.yaw);
  const rotated=await stats();
  await page.waitForFunction(yaw=>Math.abs(Number(new URL(location.href).searchParams.get('yaw'))-yaw)<.0001,rotated.yaw);
  await page.reload();await ready('volcanic',717,+rotated.x.toFixed(4));
  assert(Math.abs((await stats()).z-rotated.z)<.001);
  assert(Math.abs((await stats()).yaw-rotated.yaw)<.0001);
  await page.locator('button[data-preset="alpine"]').click();await ready('alpine',717,0);
  await scene.focus();
  await page.evaluate(()=>{
    window.terrainFrameTimes=[];let last=0;
    function tick(now){if(!window.terrainFrameTimes)return;if(last)window.terrainFrameTimes.push(now-last);last=now;requestAnimationFrame(tick);}
    requestAnimationFrame(tick);
  });
  await page.keyboard.down('w');await page.waitForTimeout(2300);await page.keyboard.up('w');
  const frames=await page.evaluate(()=>{const frames=window.terrainFrameTimes;window.terrainFrameTimes=null;return frames;});
  const walked=await stats();assert(Math.hypot(walked.x,walked.z)>500);assert(frames.length>4);
  frames.sort((a,b)=>a-b);
  results.navigation={frames:frames.length,medianFrameMs:+frames[Math.floor(frames.length*.5)].toFixed(1),
    p95FrameMs:+frames[Math.floor(frames.length*.95)].toFixed(1),distanceM:Math.round(Math.hypot(walked.x,walked.z)),
    viewport:[1360,880],gpu:await page.evaluate(()=>{
      const gl=document.querySelector('#landscape').getContext('webgl2');
      const ext=gl.getExtension('WEBGL_debug_renderer_info');
      return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
    })};
  await page.locator('#home').click();
  await page.locator('#jump').click();await ready('alpine',717,256000);
  await page.locator('#jump').click();await ready('alpine',717,512000);
  assert(await page.locator('#jump').isDisabled());
  await page.locator('#home').click();await ready('alpine',717,0);
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('button[data-preset="volcanic"]').click();await ready('volcanic',717,0);
  await page.screenshot({path:path.join(evidence,'mobile.jpg'),quality:87,fullPage:true});
  await page.getByRole('link',{name:'モデル',exact:true}).click();
  await page.locator('#stage[data-loaded]').waitFor();
  assert.equal(errors.length,0,errors.join('\n'));
  execFileSync('python3',[path.join(root,'checks/terrain_sheets.py'),temp,evidence]);
  await writeFile(path.join(evidence,'browser.json'),JSON.stringify(results,null,2)+'\n');
  console.log('9 terrain views, 6 Blender imports, navigation, LOD, URL, boundary and mobile checks passed.',results.navigation);
} finally {
  await browser.close();await server.close();await rm(temp,{recursive:true,force:true});
}
