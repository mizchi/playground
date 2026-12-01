import catalog from './catalog.json';
import { Viewer } from './viewer.js';

const $ = id=>document.getElementById(id);
const frameViews = [
  ['front','正面',1], ['hero','斜め',17], ['side','側面',17], ['back','背面',9]
];
const cameras = {'斜め':null,'正面':[0,.09,1],'側面':[1,.12,0],'背面':[-.30,.20,-1]};
let current, viewer, version=0, ready=false, playing=false, frame=17, view='斜め', mode='live', filter='すべて';
let fps=24, total=33, startTime=0, startFrame=1, tickHandle=0;
const byId = new Map(catalog.map(m=>[m.id,m]));

function button(label, handler) {
  const b=document.createElement('button');
  b.textContent=label;
  b.addEventListener('click',handler);
  return b;
}
function library() {
  $('filters').replaceChildren(...['すべて','人物','自然物','人工物'].map(group=>{
    const b=button(group,()=>{ filter=group; library(); });
    b.setAttribute('aria-pressed',String(filter===group));
    return b;
  }));
  const matches=catalog.filter(m=>filter==='すべて'||m.group===filter);
  $('count').textContent=matches.length+' 件';
  $('items').replaceChildren(...matches.map(m=>{
    const b=button('',()=>{ if (location.hash.slice(1)!==m.id) location.hash=m.id; });
    b.className='item';
    b.dataset.model=m.id;
    b.setAttribute('aria-current',String(m.id===current?.id));
    const img=new Image(); img.src='/images/'+m.id+'/hero.jpg'; img.alt='';
    const text=document.createElement('span'), title=document.createElement('strong'), detail=document.createElement('small');
    title.textContent=m.name; detail.textContent=m.tech;
    text.append(title,detail); b.append(img,text); return b;
  }));
}
function viewButtons() {
  $('angles').replaceChildren(...Object.entries(cameras).map(([name,direction])=>{
    const b=button(name,()=>{ view=name; viewer?.setView(direction || current.angle); viewButtons(); });
    b.setAttribute('aria-pressed',String(view===name)); return b;
  }));
}
function referenceImages() {
  $('references').replaceChildren(...frameViews.map(([file,label,f])=>{
    const caption=label+' · '+String(f).padStart(2,'0')+' F';
    const img=new Image(); img.src='/images/'+current.id+'/'+file+'.jpg'; img.alt=current.name+'の'+label;
    const b=button('',()=>{
      $('lightbox').querySelector('img').src=img.src;
      $('lightbox').querySelector('img').alt=img.alt;
      $('lightbox').querySelector('p').textContent=current.name+'　'+caption;
      $('lightbox').showModal();
    });
    const span=document.createElement('span'); span.textContent=caption; b.append(img,span); return b;
  }));
}
function setPlaying(value) {
  cancelAnimationFrame(tickHandle);
  playing=value && ready && mode==='live';
  $('play').setAttribute('aria-label',playing?'一時停止':'再生');
  $('play').textContent=playing?'Ⅱ':'▶';
  if (playing) {
    startTime=performance.now(); startFrame=frame; tickHandle=requestAnimationFrame(tick);
  }
}
function seek(value) {
  frame=Math.min(total,Math.max(1,Math.round(value)));
  $('scrub').value=frame; $('frame').value=String(frame).padStart(2,'0')+' / '+total;
  if (ready) viewer.setFrame(frame);
}
function tick(now) {
  if (!playing) return;
  const elapsed=(now-startTime)*fps*Number($('speed').value)/1000;
  const target=1+((startFrame-1+Math.floor(elapsed))%total);
  if (frame!==target) seek(target);
  tickHandle=requestAnimationFrame(tick);
}
function setMode(next) {
  mode=next;
  if (next==='reference') setPlaying(false);
  $('stage').hidden=next!=='live'; $('transport').hidden=next!=='live'; $('reset').hidden=next!=='live';
  $('references').hidden=next!=='reference';
  $('mode-live').setAttribute('aria-pressed',String(next==='live'));
  $('mode-reference').setAttribute('aria-pressed',String(next==='reference'));
}
function controlsEnabled(enabled) {
  for (const id of ['play','prev','next','scrub','speed','reset','grid']) $(id).disabled=!enabled;
  for (const b of $('angles').children) b.disabled=!enabled;
}
async function selectModel() {
  const ticket=++version;
  const selected=byId.get(location.hash.slice(1)) || catalog[0];
  if(filter!=='すべて' && filter!==selected.group) filter='すべて';
  current=selected; ready=false; setPlaying(false); frame=17;
  $('stage').removeAttribute('data-loaded');
  for(const [id,value] of Object.entries({title:current.name,group:current.group,english:current.en,tech:current.tech,description:current.description})) $(id).textContent=value;
  document.title=current.name+' · Astra Model Lab';
  $('download').href='/models/'+current.id+'.glb'; $('download').download=current.id+'.glb';
  $('metrics').replaceChildren();
  view='斜め'; library(); viewButtons(); referenceImages(); seek(17); controlsEnabled(false);
  $('status').hidden=false; $('status').textContent='モデルを読み込み中…';
  try {
    const res=await fetch('/models/'+current.id+'.json');
    if (!res.ok) throw new Error('測定データを取得できません');
    const meta=await res.json();
    if(ticket!==version) return;
    for (const [label,num,unit] of meta.measurements) {
      const block=document.createElement('div'), term=document.createElement('dt'), value=document.createElement('dd'), suffix=document.createElement('small');
      term.textContent=label; value.textContent=Number(num.toFixed(2)).toLocaleString('ja-JP')+' '; suffix.textContent=unit;
      value.append(suffix); block.append(term,value); $('metrics').append(block);
    }
    if (!viewer) throw new Error('WebGL を利用できません。検証画像から各視点を確認できます。');
    await viewer.load($('download').href,meta,current,()=>ticket===version);
    if(ticket!==version) return;
    total=meta.frames; fps=meta.fps; $('scrub').max=total; ready=true; controlsEnabled(true); seek(17);
    $('status').hidden=true; $('stage').dataset.loaded=current.id;
  } catch (e) {
    if(ticket===version) { $('status').textContent=e.message+'　「検証画像」でレンダーを表示できます。'; }
  }
}
try {
  viewer=new Viewer(document.querySelector('canvas'),()=>{ view=null; viewButtons(); });
} catch (e) { console.warn('WebGL initialization:',e.message); }
$('mode-live').onclick=()=>setMode('live');
$('mode-reference').onclick=()=>setMode('reference');
$('reset').onclick=()=>{view='斜め'; viewer?.setView(current.angle); viewButtons();};
$('play').onclick=()=>setPlaying(!playing);
$('prev').onclick=()=>{setPlaying(false);seek(frame-1);};
$('next').onclick=()=>{setPlaying(false);seek(frame+1);};
$('scrub').oninput=e=>{setPlaying(false); seek(+e.target.value);};
$('speed').onchange=()=>{if (playing){startFrame=frame;startTime=performance.now();}};
$('grid').onclick=()=>{viewer.grid.visible=!viewer.grid.visible; $('grid').setAttribute('aria-pressed',String(viewer.grid.visible));viewer.draw();};
$('close').onclick=()=>$('lightbox').close();
document.querySelector('canvas').onkeydown=e=>{
  if(!ready) return;
  if(e.code==='Space'){e.preventDefault();setPlaying(!playing);}
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setPlaying(false);seek(frame+(e.key==='ArrowLeft'?-1:1));}
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)setPlaying(false);});
window.addEventListener('hashchange',selectModel);
selectModel();
