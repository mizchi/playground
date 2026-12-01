import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createField } from './field.js';
import { buildTile, selectTiles, WORLD_SIZE } from './mesh.js';

function randomCoordinates(count) {
  let seed=20261202;
  const axis=()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/2**32*WORLD_SIZE)-WORLD_SIZE/2;
  };
  return Array.from({length:count},()=>[axis(),axis()]);
}

test('全域に散らした4,096地点でタイルと三角形の予算を守る',()=>{
  const counts=new Map();
  const flat={height:()=>0,color:()=>0};
  let largest=0, mostTriangles=0;
  for(const [x,z] of randomCoordinates(4096)) {
    const tiles=selectTiles(x,z);
    let triangles=0;
    for(const t of tiles){
      if(!counts.has(t.mask))counts.set(t.mask,buildTile(t,flat).indices.length/3);
      triangles+=counts.get(t.mask);
    }
    largest=Math.max(largest,tiles.length);
    mostTriangles=Math.max(mostTriangles,triangles);
    assert(tiles.length<200&&triangles<=120000);
  }
  console.log({sampledLocations:4096,mostTiles:largest,mostResidentTriangles:mostTriangles});
});

for(const preset of ['alpine','canyon','volcanic']){
  test(preset+' シードの再現性・変化・遠地点での起伏',()=>{
    const a=createField(preset,42), b=createField(preset,42), c=createField(preset,717);
    const sites=randomCoordinates(1024);
    let changed=0;
    for(const [x,z] of sites){
      const h=a.height(x,z);
      assert(Number.isFinite(h));
      assert.equal(h,b.height(x,z));
      assert.equal(a.color(x,z,h,.5),b.color(x,z,h,.5));
      if(Math.abs(h-c.height(x,z))>1)changed++;
    }
    assert(changed>sites.length*.9);
    const extents=[];
    for(const east of [0,256000]){
      let min=Infinity,max=-Infinity,wet=0;
      for(let x=-10000;x<=10000;x+=200)for(let z=-10000;z<=10000;z+=200){
        const h=a.height(x+east,z);
        min=Math.min(min,h);max=Math.max(max,h);if(h<0)wet++;
      }
      assert(max-min>1000);
      if(preset==='volcanic')assert(wet>1000&&wet<9200);
      extents.push([Math.round(min),Math.round(max)]);
    }
    console.log({preset,changedOf1024:changed,originAndEast256kmRanges:extents});
  });
}
