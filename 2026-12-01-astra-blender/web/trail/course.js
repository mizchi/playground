import { createField } from '../terrain/field.js';

const cap=(n,a,b)=>Math.max(a,Math.min(b,n));
const gaussian=(x,z,rx,rz)=>Math.exp(-((x/rx)**2+(z/rz)**2));
export const courses={
  alpine:{name:'雪稜の観測塔', terrain:'高山', sky:0xc7dcdf, stone:0x77766e, flag:0xe98044},
  canyon:{name:'峡谷の観測塔', terrain:'峡谷', sky:0xe8ccac, stone:0x9b725a, flag:0x245f67},
  volcanic:{name:'火口の観測塔', terrain:'火山島', sky:0xbadbd7, stone:0x655e5b, flag:0xe88c50}
};
/** A deliberate kilometre-scale level in a seeded landscape. Coordinates are metres.
 * @param {import('../terrain/contracts').Preset} preset
 * @param {number} seed
 * @returns {import('./types').Course}
 */
export function makeCourse(preset,seed){
  const base=createField(preset,seed);
  const east=seed%2===0?-1:1;
  const start={x:0,z:340},beacon={x:0,z:-370},spring={x:175*east,z:-8};
  const phase=(seed%997)*.018;
  function height(x,z){
    const distance=Math.hypot(x*.85,z);
    const backdrop=cap((distance-580)/850,0,1);
    const natural=base.height(x*2+1300,z*2-800);
    const ripple=Math.sin(x*.023+phase)*Math.cos(z*.019)*2.3;
    const ridge=130*gaussian(x+12*Math.sin(z*.024+phase),z-22+9*Math.sin(x*.022),100,113);
    const shoulder=32*gaussian(x-133,z+65,48,84);
    const brokenGround=3.8*Math.sin(x*.046+Math.sin(z*.035))*Math.cos(z*.043);
    const startLedge=110*gaussian(x,z-360,166,86);
    const lookout=94*gaussian(x,z+384,140,120);
    const spur=40*gaussian(x-110*east,z-80,61,65);
    const basin=-8*gaussian(x-spring.x,z-spring.z,41,49);
    const pass=1-.66*gaussian(x+35,0,370,1)*cap((-z-480)/240,0,1);
    const horizon=backdrop*pass*Math.max(-60,(natural-520)*.21);
    return 26+ridge+shoulder+lookout+startLedge+spur+basin+ripple+brokenGround+natural*.012+horizon;
  }
  function color(x,z,h,slope){
    const texture=Math.sin(x*.081+Math.sin(z*.13))*Math.cos(z*.057)+Math.sin((x+z)*.019);
    const palettes={alpine:[0x628254,0xa4b379,0x717b79],canyon:[0xb87e54,0xe2b17c,0x965c43],volcanic:[0x698564,0x9d9b76,0x665b59]};
    const [low,high,rock]=palettes[preset];
    function mix(a,b,t){
      t=cap(t,0,1);
      return [16,8,0].reduce((c,k)=>c|(Math.round(((a>>k)&255)*(1-t)+((b>>k)&255)*t)<<k),0);
    }
    const meadow=mix(low,high,.27+(h-35)*.004+texture*.09);
    const cliff=mix(meadow,rock,(slope-.33)*2.2+texture*.09);
    return preset==='alpine'?mix(cliff,0xe6e6da,(h-119)*.019-slope*.40+texture*.10):cliff;
  }
  return {preset,seed,start,spring,beacon,height,color};
}
export const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
export function canSee(course,a,b,top){
  const steps=Math.ceil(distance(a,b)/7);
  const eye=course.height(a.x,a.z)+6;
  const target=course.height(b.x,b.z)+top;
  for(let i=1;i<steps;i++){
    const t=i/steps;
    if(course.height(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t)>eye+(target-eye)*t)return false;
  }
  return true;
}
/** @param {import('./types').Course} course @returns {import('./types').Run} */
export function newRun(course){
  return {...course.start,heading:0,stamina:100,lowest:100,distance:0,seconds:0,climb:0,
    springSeen:false,sampled:false,finished:false,trail:[{...course.start}]};
}
/** Simulation time advances only while unpaused. An exhausted explorer can keep walking.
 * @param {import('./types').Course} course
 * @param {import('./types').Run} run
 * @param {import('./types').Controls} control
 * @param {number} dt
 */
export function advance(course,run,control,dt){
  if(run.finished||dt<=0)return;
  const f=control.forward,s=control.side;
  const length=Math.hypot(s,f);
  run.seconds+=dt;
  if(length){
    const cs=Math.cos(run.heading),sn=Math.sin(run.heading);
    const dx=(s*cs+f*sn)/length,dz=(s*sn-f*cs)/length;
    const h=course.height(run.x,run.z);
    const slope=(course.height(run.x+dx*2,run.z+dz*2)-h)/2;
    const dash=control.sprint&&run.stamina>12;
    const speed=(dash?52:35)*cap(1-slope*.44,.48,1.15)*(.64+.36*cap(run.stamina/22,0,1));
    const x=cap(run.x+dx*speed*dt,-505,505),z=cap(run.z+dz*speed*dt,-475,450);
    const travel=Math.hypot(x-run.x,z-run.z);
    const rise=Math.max(0,course.height(x,z)-h);
    const cost=rise*.69 + (dash?travel*.14:0);
    const recovery=slope<.12 && !dash && travel>0 ? dt*2.0 : 0;
    run.stamina=cap(run.stamina-cost+recovery,0,100);
    run.lowest=Math.min(run.lowest,run.stamina);
    run.x=x;run.z=z;run.distance+=travel;run.climb+=rise;
  }else{
    run.stamina=cap(run.stamina+dt*5,0,100);
  }
  if(!run.springSeen && distance(run,course.spring)<240 && canSee(course,run,course.spring,16))run.springSeen=true;
  if(!run.sampled&&distance(run,course.spring)<21){
    run.springSeen=true;run.sampled=true;run.stamina=100;
  }
  if(distance(run,course.beacon)<20)run.finished=true;
  if(distance(run,run.trail.at(-1))>=7||run.finished)run.trail.push({x:run.x,z:run.z});
}
