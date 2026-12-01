import { createField } from './field.js';
import { WORLD_SIZE } from './mesh.js';
import { Landscape } from './render.js';
import { ReliefMap, thumbnail } from './map.js';
import { makePatchOBJ, makeWorldOBJ } from './export.js';

const config={
  alpine:{name:'高山の稜線',description:'雪線を越える岩稜と、その両側に延びる支谷。',yaw:-1.02,pitch:.29,range:7100},
  canyon:{name:'砂岩の峡谷',description:'蛇行する谷に沿って、砂岩の地層と段丘をたどる。',yaw:-.55,pitch:.38,range:5400},
  volcanic:{name:'火山群島',description:'海岸から火山の外輪山を越え、中央の火口を見下ろす。',yaw:-.67,pitch:.83,range:28000}
};
const byId=id=>document.getElementById(id);
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const limit=WORLD_SIZE/2;
const query=new URLSearchParams(location.search);
function parameter(key,fallback,min,max) {
  if(!query.has(key)||query.get(key).trim()==='')return fallback;
  const n=Number(query.get(key));
  return Number.isFinite(n)?clamp(n,min,max):fallback;
}
const preset=Object.hasOwn(config,query.get('type'))?query.get('type'):'alpine';
const state={preset,seed:Math.round(parameter('seed',42,0,4294967295)),
  x:parameter('x',0,-limit,limit),z:parameter('z',0,-limit,limit),
  yaw:parameter('yaw',config[preset].yaw,-Math.PI,Math.PI),pitch:parameter('pitch',config[preset].pitch,.10,1.43),
  range:parameter('range',config[preset].range,650,45000)};
const map=new ReliefMap(byId('map'));
const canvas=byId('landscape');
let land,field,scheduled=false,drag,urlTimer;
const keys=new Set();
const format=new Intl.NumberFormat('ja-JP');
const meters=(n,u)=>format.format(n)+' <small>'+u+'</small>';
function saveView(){
  clearTimeout(urlTimer);
  urlTimer=setTimeout(()=>{
    const p=new URLSearchParams({type:state.preset,seed:String(state.seed)});
    for(const k of ['x','z','yaw','pitch','range'])p.set(k,String(+state[k].toFixed(4)));
    history.replaceState(null,'',location.pathname+'?'+p);
  },120);
}
function draw() {
  scheduled=false;
  const stats=land.render(state);
  const {x,z,yaw,preset,seed}=state;
  map.draw(field,preset,x,z,Number(byId('map-span').value));
  byId('coordinate').textContent='X '+(x/1000).toFixed(1)+'　Z '+(z/1000).toFixed(1)+' km';
  byId('elevation').textContent='標高 '+format.format(Math.round(stats.height))+' m';
  byId('compass').lastElementChild.style.transform='rotate('+yaw+'rad)';
  byId('tiles').textContent=format.format(stats.tiles);
  byId('triangles').textContent=format.format(stats.triangles);
  byId('spacing').innerHTML=meters(stats.spacing,'m');
  byId('generation').innerHTML=meters(+stats.buildMs.toFixed(1),'ms');
  byId('generation').title='直近の更新で新しく生成したタイル '+stats.built+' 枚（選択とCPUメッシュ生成の合計）';
  byId('jump').disabled=x>=limit;
  byId('render-status').hidden=true;
  Object.assign(byId('viewport').dataset,{preset,seed,x,z,yaw,range:state.range,tiles:stats.tiles,built:stats.built,
    resident:stats.residentTriangles,triangles:stats.triangles,submitted:stats.totalDrawn,spacing:stats.spacing,buildMs:stats.buildMs});
}
function refresh(){
  if(!scheduled){scheduled=true;requestAnimationFrame(draw);}
  saveView();
}
function selectField(){
  byId('trail-link').href='/trail.html?'+new URLSearchParams({type:state.preset,seed:state.seed});
  field=createField(state.preset,state.seed);land.select(field,state.preset);
  byId('terrain-title').textContent=config[state.preset].name;
  byId('description').textContent=config[state.preset].description;
  byId('seed').value=state.seed;
  for(const btn of document.querySelectorAll('[data-preset]')){
    if(!btn.matches('button'))continue;
    btn.setAttribute('aria-pressed',String(btn.dataset.preset===state.preset));
    thumbnail(btn.querySelector('canvas'),createField(btn.dataset.preset,state.seed),btn.dataset.preset);
  }
  refresh();
}
function home(){
  Object.assign(state,{x:0,z:0,yaw:config[state.preset].yaw,pitch:config[state.preset].pitch,range:config[state.preset].range});
}
function move(x,z){
  state.x=clamp(x,-limit,limit);state.z=clamp(z,-limit,limit);refresh();
}
function zoom(factor){state.range=clamp(state.range*factor,650,45000);refresh();}
function setLOD(enabled){
  land.setLOD(enabled);byId('lod-key').hidden=!enabled;
  byId('lod').setAttribute('aria-pressed',String(enabled));byId('surface').setAttribute('aria-pressed',String(!enabled));
  refresh();
}
function attach(){
  for(const btn of document.querySelectorAll('button[data-preset]'))btn.onclick=()=>{
    state.preset=btn.dataset.preset;home();selectField();
  };
  byId('seed-form').onsubmit=e=>{
    e.preventDefault();state.seed=byId('seed').valueAsNumber;selectField();
  };
  byId('surface').onclick=()=>setLOD(false);byId('lod').onclick=()=>setLOD(true);
  byId('home').onclick=()=>{home();refresh();};
  byId('closer').onclick=()=>zoom(.72);byId('further').onclick=()=>zoom(1/.72);
  byId('map-span').onchange=refresh;
  byId('map-target').onclick=e=>{
    if(!e.detail)return;
    const r=byId('map').getBoundingClientRect();
    move(...map.point(clamp((e.clientX-r.left)/r.width,0,1),clamp((e.clientY-r.top)/r.height,0,1)));
  };
  byId('jump').onclick=()=>move(state.x+256000,state.z);
  byId('export').onclick=()=>{
    const whole=byId('export-area').value==='world';
    const data=(whole?makeWorldOBJ:makePatchOBJ)(field,state.x,state.z);
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([data],{type:'text/plain'}));
    const extent=whole?['world']:[];
    link.download=[state.preset,state.seed,...extent,Math.round(state.x),Math.round(state.z)].join('-')+'.obj';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  };
  canvas.onpointerdown=e=>{
    if(drag||e.button!==0)return;canvas.setPointerCapture(e.pointerId);canvas.focus();
    drag={id:e.pointerId,x:e.clientX,y:e.clientY};
  };
  canvas.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    const angle=state.yaw-(e.clientX-drag.x)*.006;
    state.yaw=Math.atan2(Math.sin(angle),Math.cos(angle));
    state.pitch=clamp(state.pitch+(e.clientY-drag.y)*.005,.10,1.43);
    drag.x=e.clientX;drag.y=e.clientY;refresh();
  };
  canvas.onlostpointercapture=()=>{drag=null;};
  canvas.addEventListener('wheel',e=>{e.preventDefault();zoom(Math.exp(clamp(e.deltaY,-300,300)*.0015));},{passive:false});
  const moves={w:[0,-1],s:[0,1],a:[-1,0],d:[1,0],arrowup:[0,-1],arrowdown:[0,1],arrowleft:[-1,0],arrowright:[1,0]};
  let lastTime=0,walking=false;
  function walk(now){
    if(!keys.size){lastTime=0;walking=false;return;}
    let horizontal=0,forward=0;
    for(const key of keys){horizontal+=moves[key][0];forward+=moves[key][1];}
    const dt=lastTime?Math.min((now-lastTime)*.001,.12):.04;lastTime=now;
    const stride=state.range*.6*dt/Math.max(1,Math.hypot(horizontal,forward));
    const a=state.yaw;
    move(state.x+stride*(horizontal*Math.cos(a)+forward*Math.sin(a)),
      state.z+stride*(-horizontal*Math.sin(a)+forward*Math.cos(a)));
    requestAnimationFrame(walk);
  }
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.target.matches('input,select,textarea'))return;
    const key=e.key.toLowerCase();if(!Object.hasOwn(moves,key))return;
    e.preventDefault();
    if(!walking){walking=true;requestAnimationFrame(walk);}
    keys.add(key);
  });
  window.addEventListener('keyup',e=>keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur',()=>keys.clear());
  new ResizeObserver(refresh).observe(canvas);
}
try{
  land=new Landscape(canvas);
  attach();selectField();
}catch(error){
  byId('render-status').textContent='3D ビューを初期化できませんでした。WebGL 2 が使えるブラウザで開いてください。';
  console.error(error);
}
