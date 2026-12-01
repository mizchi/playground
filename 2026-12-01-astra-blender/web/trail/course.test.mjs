import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advance,canSee,courses,distance,makeCourse,newRun} from './course.js';
function hike(course,detour){
  const run=newRun(course);
  const path=detour?[{x:course.spring.x,z:165},course.spring,{x:course.spring.x,z:-195},course.beacon]:[course.beacon];
  for(const site of path){
    for(let i=0;i<3600&&!run.finished&&distance(run,site)>2;i++){
      run.heading=Math.atan2(site.x-run.x,run.z-site.z);
      advance(course,run,{forward:1,side:0,sprint:false},1/60);
    }
  }
  return run;
}
for(const preset of Object.keys(courses)){
  test(preset+' の二経路をシード4種で比較',()=>{
    for(const seed of [0,42,717,4294967295]){
      const course=makeCourse(preset,seed);
      const direct=hike(course,false),scenic=hike(course,true);
      assert(direct.finished&&scenic.finished);
      assert(!direct.sampled&&scenic.sampled);
      assert(scenic.distance>direct.distance*1.1);
      assert(scenic.climb<direct.climb*.85);
      assert(scenic.lowest>direct.lowest+15);
      const flag=74*1.18;
      assert(canSee(course,course.start,course.beacon,flag));
      assert(!canSee(course,{x:0,z:220},course.beacon,flag));
      assert(canSee(course,{x:0,z:22},course.beacon,flag));
    }
  });
}
test('採水は一度だけ。終了後に操作しても再移動しない',()=>{
  const c=makeCourse('alpine',42),r=newRun(c);
  Object.assign(r,c.spring,{stamina:10});const idle={side:0,forward:0,sprint:false};
  advance(c,r,idle,.05);assert(r.springSeen&&r.sampled);assert.equal(r.stamina,100);
  r.stamina=10;advance(c,r,idle,.05);assert(r.stamina<11);
  Object.assign(r,c.beacon);advance(c,r,idle,.05);assert(r.finished);
  const snapshot=structuredClone(r);advance(c,r,{side:1,forward:1,sprint:true},.1);assert.deepEqual(r,snapshot);
});
