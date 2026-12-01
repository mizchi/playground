import {makeCourse,courses,newRun,advance} from './course.js';
import {TrailScene} from './scene.js';
import {TrailChart} from './chart.js';

const el=id=>document.getElementById(id);
const query=new URLSearchParams(location.search);
const preset=Object.hasOwn(courses,query.get('type'))?query.get('type'):'alpine';
const seedText=query.get('seed');
const seed=seedText!==null&&/^\d{1,10}$/.test(seedText)&&+seedText<=4294967295?+seedText:42;
const course=makeCourse(preset,seed);
const chart=new TrailChart(el('chart'),course);
const scene=el('scene');
const recordKey='astra-trail-v1/'+preset+'/'+seed;
let run=newRun(course),phase='ready',previous=0,request=0,drag=null,noticeUntil=0;
let view;
const pressed=new Set();
const formatTime=n=>Math.floor(n/60)+':'+String(Math.floor(n)%60).padStart(2,'0');
function readRecord(){
  try{const v=JSON.parse(localStorage.getItem(recordKey));return Number.isFinite(v?.seconds)&&v.seconds>0?v:null;}catch{return null;}
}
function showRecord(){
  const best=readRecord();el('record').textContent=best?'このコースの最短記録　'+best.seconds.toFixed(1)+' 秒':'';
}
function phaseUI(){
  const running=phase==='playing',finished=phase==='finished';
  el('world').dataset.phase=phase;el('gate').hidden=running;
  el('pause').hidden=!running;el('touch').hidden=!running;el('retry').hidden=phase!=='paused';
  el('gate-label').textContent=finished?'踏査完了':phase==='paused'?'踏査を中断中':'踏査の目的';
  el('gate-title').textContent=finished?'観測塔に到着':phase==='paused'?'ひと休み':'峠の向こうの観測塔へ';
  el('gate-copy').textContent=finished?
    (run.sampled?'水場の試料を持ち帰りました。':'観測塔までの道を記録しました。')+' '+run.seconds.toFixed(1)+' 秒 · '+Math.round(run.distance)+' m':
    phase==='paused'?'現在地と足跡を記録しています。':'尾根を越えるか、橙の道標をたどって水場を探すか。ルートは自由です。';
  el('start').textContent=finished?'別の道で再挑戦　↺':phase==='paused'?'踏査を再開　→':'踏査を始める　→';
  if(!running)el('toast').hidden=true;
}
function sync(){
  const energy=Math.round(run.stamina);
  el('energy').value=energy;el('energy-value').textContent=energy;
  el('clock').textContent=formatTime(run.seconds);el('distance').textContent=Math.round(run.distance)+' m';
  el('climb').textContent=Math.round(run.climb)+' m';
  el('mission').textContent=run.finished?'観測塔に到着':run.sampled?'試料を観測塔へ届ける':'遠くの観測塔を目指す';
  el('note').textContent=run.sampled?'採水を記録。水場で体力が全回復しました。':
    run.springSeen?'斜面の向こうに水場を発見。青緑の水面に近づくと採水できます。':
    '急坂を登ると体力を使います。水場に立ち寄ると採水でき、体力も戻ります。';
  Object.assign(el('world').dataset,{x:run.x.toFixed(2),z:run.z.toFixed(2),heading:run.heading.toFixed(3),
    samples:String(+run.sampled),seen:String(+run.springSeen),stamina:energy,lowest:Math.round(run.lowest),
    climb:Math.round(run.climb),distance:Math.round(run.distance),seconds:run.seconds.toFixed(2)});
  chart.draw(run);view.draw(run);
}
function notify(text){el('toast').textContent=text;el('toast').hidden=false;noticeUntil=run.seconds+2.6;}
function frame(time){
  request=0;
  if(phase==='playing'){
    const dt=previous?Math.min((time-previous)/1000,.15):0;
    previous=time;
    const seen=run.springSeen,taken=run.sampled;
    const active=(...keys)=>Number(keys.some(k=>pressed.has(k)));
    run.heading+=(active('e')-active('q'))*dt*1.7;
    const control={forward:active('w','arrowup')-active('s','arrowdown'),
      side:active('d','arrowright')-active('a','arrowleft'),sprint:pressed.has('shift')};
    // Substeps keep slope costs and pickup radii consistent across displays.
    const steps=Math.ceil(dt/(1/60));
    for(let i=0;i<steps;i++)advance(course,run,control,dt/steps);
    if(!seen&&run.springSeen)notify('水場を発見 · 野帳に記入');
    if(!taken&&run.sampled)notify('採水完了 · 体力が全回復');
    if(run.seconds>noticeUntil)el('toast').hidden=true;
    if(run.finished){
      phase='finished';pressed.clear();
      const best=readRecord();
      if(!best||run.seconds<best.seconds){try{localStorage.setItem(recordKey,JSON.stringify({seconds:run.seconds}));}catch{/* Private storage is optional. */}}
      showRecord();phaseUI();el('start').focus({preventScroll:true});
    }
  }
  sync();if(phase==='playing')schedule();
}
function schedule(){if(!request)request=requestAnimationFrame(frame);}
function start(restart=false){
  if(restart||phase==='finished'){run=newRun(course);view.lookPitch=0;}
  phase='playing';previous=0;pressed.clear();phaseUI();scene.focus({preventScroll:true});schedule();
}
function pause(){
  if(phase!=='playing')return;
  phase='paused';pressed.clear();previous=0;phaseUI();el('start').focus({preventScroll:true});schedule();
}
el('course-title').textContent=courses[preset].name;el('seed-label').textContent='SEED '+seed;el('course').value=preset;
el('back').href='/terrain.html?'+new URLSearchParams({type:preset,seed});
el('course').onchange=()=>{location.href='/trail.html?'+new URLSearchParams({type:el('course').value,seed});};
try{
  view=new TrailScene(scene,course);
  el('start').onclick=()=>start();el('retry').onclick=()=>start(true);el('pause').onclick=pause;
  const keys=new Set(['w','a','s','d','q','e','shift','arrowup','arrowdown','arrowleft','arrowright']);
  window.addEventListener('keydown',e=>{
    const k=e.key.toLowerCase();
    if(e.key==='Escape'&&!e.repeat){if(phase==='paused')start();else pause();return;}
    if(phase!=='playing'||e.ctrlKey||e.metaKey||e.altKey||!keys.has(k)||e.target.matches('input,select'))return;
    e.preventDefault();pressed.add(k);
  });
  window.addEventListener('keyup',e=>pressed.delete(e.key.toLowerCase()));
  window.addEventListener('blur',pause);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  scene.onpointerdown=e=>{
    if(phase!=='playing'||drag)return;scene.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX,y:e.clientY};
  };
  scene.onpointermove=e=>{
    if(drag?.id!==e.pointerId||phase!=='playing')return;
    run.heading+=(e.clientX-drag.x)*.0055;
    view.lookPitch=Math.max(-.6,Math.min(.65,view.lookPitch-(e.clientY-drag.y)*.003));
    drag.x=e.clientX;drag.y=e.clientY;
  };
  scene.onlostpointercapture=()=>{drag=null;};
  for(const key of document.querySelectorAll('[data-key]')){
    key.onpointerdown=e=>{e.preventDefault();key.setPointerCapture(e.pointerId);pressed.add(key.dataset.key);};
    key.onlostpointercapture=()=>pressed.delete(key.dataset.key);
  }
  new ResizeObserver(schedule).observe(scene);phaseUI();showRecord();schedule();
}catch(error){
  el('gate-title').textContent='3Dビューを起動できませんでした';
  el('gate-copy').textContent='WebGL 2 が有効なブラウザで開いてください。';el('start').disabled=true;console.error(error);
}
