import assert from 'node:assert/strict';
import test from 'node:test';
import {buildTile, selectTiles, GRID, WORLD_SIZE} from './mesh.js';

import {createField} from './field.js';

for (const focus of [[0,0], [12345,-6789], [511999,511999], [-512000,111], [-260000,321000]]) {
  test('watertight world at ' + focus, () => {
    const field=createField(focus[0]===0?'volcanic':focus[0]>0?'alpine':'canyon',42);
    const tiles = selectTiles(...focus);
    assert.deepEqual(tiles, selectTiles(...focus));
    assert(tiles.length < 200);
    assert(tiles.some(t => focus[0]>=t.x && focus[0]<=t.x+t.size &&
      focus[1]>=t.z && focus[1]<=t.z+t.size && t.size/GRID<=100));
    const boundaries=new Map();
    let area=0, triangles=0;
    for (const tile of tiles) {
      assert.equal(tile.key.split('/').at(-1),String(tile.mask));
      const {positions:p, normals, colors, indices} = buildTile(tile,field);
      triangles += indices.length/3;
      for (let i=0; i<indices.length; i+=3) {
        const vertices=[indices[i]*3,indices[i+1]*3,indices[i+2]*3];
        const [a,b,c]=vertices;
        const twice=(p[b+2]-p[a+2])*(p[c]-p[a])-(p[b]-p[a])*(p[c+2]-p[a+2]);
        assert(twice>0);
        area += twice/2;
        // Compare complete rendered boundary segments in world coordinates.
        // A T-junction splits a segment and leaves three unmatched keys.
        for(let j=0;j<3;j++) {
          const u=vertices[j], v=vertices[(j+1)%3];
          const side=[0,2].find(k=>p[u+k]===p[v+k] && (p[u+k]===0 || p[u+k]===tile.size));
          if(side===undefined) continue;
          const offset=side===0?tile.x:tile.z;
          if(Math.abs(offset+p[u+side])===WORLD_SIZE/2) continue;
          const endpoint=i=>[p[i]+tile.x,p[i+1],p[i+2]+tile.z,...normals.slice(i,i+3),...colors.slice(i,i+3)].join(',');
          const key=[endpoint(u),endpoint(v)].sort().join('/');
          boundaries.set(key,(boundaries.get(key)??0)+1);
        }
      }
    }
    assert.equal(area,WORLD_SIZE**2);
    assert(triangles<120000);
    assert([...boundaries.values()].every(n=>n===2));
  });
}

test('retains fine elevations and suppresses grid-frequency aliasing in coarse elevations', () => {
  const coarseStep=1000;
  const ripple={height:(x,z)=>200 + 100*Math.cos(2*Math.PI*x/coarseStep) + z*.001, color:()=>0};
  for (const step of [62.5,250,coarseStep]) {
    const mesh=buildTile({x:0,z:0,size:step*GRID,mask:0,cornerLevels:0},ripple);
    for(let i=0;i<mesh.positions.length;i+=3) {
      const [x,h,z]=mesh.positions.subarray(i,i+3);
      const expected=step===coarseStep ? 200+z*.001 : ripple.height(x,z);
      assert(Math.abs(h-expected)<.0001);
    }
  }
});
