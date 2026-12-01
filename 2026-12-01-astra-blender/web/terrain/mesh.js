// All coordinates are metres. Tiles are anchored to a fixed dyadic lattice.
export const WORLD_SIZE = 1024000;
export const GRID = 16;
const MIN_SIZE = 1000;
const HALF = WORLD_SIZE / 2;
const WEST = 1, EAST = 2, NORTH = 4, SOUTH = 8;

/** @type {import("./contracts").SelectTiles} */
export function selectTiles(x, z) {
  x = Math.max(-HALF, Math.min(HALF, x));
  z = Math.max(-HALF, Math.min(HALF, z));
  return selectBalanced(x, z, 0.25);
}

function selectBalanced(x, z, radius) {
  const leaves = [];
  function visit(tx, tz, size) {
    const distance = Math.max(0, tx - x, x - tx - size, tz - z, z - tz - size);
    if (size > MIN_SIZE && distance <= size * radius) {
      const half = size / 2;
      for (const dz of [0, half]) for (const dx of [0, half]) visit(tx + dx, tz + dz, half);
    } else {
      leaves.push({x: tx, z: tz, size, mask: 0, cornerLevels: 0, key: ''});
    }
  }
  visit(-HALF, -HALF, WORLD_SIZE);
  // Balance across edges before constructing the stitch masks.
  function overlaps(a, b, sizeA, sizeB) {
    return a < b + sizeB && b < a + sizeA;
  }
  function edge(a, b) {
    if (overlaps(a.z, b.z, a.size, b.size)) {
      if (a.x === b.x + b.size) return WEST;
      if (a.x + a.size === b.x) return EAST;
    }
    if (overlaps(a.x, b.x, a.size, b.size)) {
      if (a.z === b.z + b.size) return NORTH;
      if (a.z + a.size === b.z) return SOUTH;
    }
    return 0;
  }
  for (;;) {
    const split = leaves.findIndex(a => leaves.some(b => a.size > 2*b.size && edge(a,b)));
    if (split < 0) break;
    const [parent] = leaves.splice(split,1);
    const size = parent.size / 2;
    for (const dz of [0,size]) for (const dx of [0,size]) {
      leaves.push({x:parent.x+dx,z:parent.z+dz,size,mask:0,cornerLevels:0,key:''});
    }
  }
  if (leaves.length >= 200 && radius > 0) return selectBalanced(x, z, 0);
  for (const tile of leaves) {
    for (const other of leaves) if (other.size > tile.size) tile.mask |= edge(tile, other);
    tile.cornerLevels = 0;
    for (let corner=0; corner<4; corner++) {
      const cx = tile.x + (corner%2)*tile.size;
      const cz = tile.z + (corner>>1)*tile.size;
      let largest = tile.size;
      for (const other of leaves) {
        if (cx>=other.x && cx<=other.x+other.size && cz>=other.z && cz<=other.z+other.size) {
          largest = Math.max(largest, other.size);
        }
      }
      tile.cornerLevels |= Math.log2(largest/tile.size) << (2*corner);
    }
    tile.key = [tile.x,tile.z,tile.size,tile.cornerLevels,tile.mask].join('/');
  }
  return leaves;
}

const STRIDE = GRID + 1;
const linear = Float32Array.from({length:256}, (_, i) => {
  const c = i/255;
  return c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
});
const topology = new Map();
function indicesFor(mask) {
  if (topology.has(mask)) return topology.get(mask);
  // Snap odd fine-edge indices to the preceding even vertex. This fans the
  // adjacent triangles across a complete coarse segment, including corners.
  function index(x,z) {
    if ((x===0 && (mask & WEST)) || (x===GRID && (mask & EAST))) z -= z%2;
    if ((z===0 && (mask & NORTH)) || (z===GRID && (mask & SOUTH))) x -= x%2;
    return z*STRIDE+x;
  }
  const indices = [];
  function triangle(a,b,c) {
    if (a!==b && b!==c && c!==a) indices.push(a,b,c);
  }
  for (let z=0;z<GRID;z++) for (let x=0;x<GRID;x++) {
    const a=index(x,z), b=index(x+1,z), c=index(x,z+1), d=index(x+1,z+1);
    if (x === GRID-1 && z === GRID-1 && (mask & EAST) && (mask & SOUTH)) {
      triangle(a,d,b);
      triangle(a,c,d);
    } else {
      triangle(a,c,b);
      triangle(b,c,d);
    }
  }
  const result = Uint16Array.from(indices);
  topology.set(mask,result);
  return result;
}

/** @type {import("./contracts").BuildTile} */
export function buildTile(tile,field) {
  const positions = new Float32Array(STRIDE*STRIDE*3);
  const normals = new Float32Array(positions.length);
  const colors = new Float32Array(positions.length);
  const step = tile.size / GRID;
  for (let z=0;z<=GRID;z++) for (let x=0;x<=GRID;x++) {
    const i=(z*STRIDE+x)*3;
    const wx=tile.x+x*step, wz=tile.z+z*step;
    const edgeX = x===0 ? WEST : x===GRID ? EAST : 0;
    const edgeZ = z===0 ? NORTH : z===GRID ? SOUTH : 0;
    let support = step;
    if (edgeX && edgeZ) {
      const corner = Number(x===GRID) + 2*Number(z===GRID);
      support *= 2**((tile.cornerLevels >> (2*corner)) & 3);
    } else if (tile.mask & (edgeX | edgeZ)) {
      support *= 2;
    }
    positions[i]=x*step;
    positions[i+2]=z*step;
    if (support <= 250) {
      const h=field.height(wx,wz);
      positions[i+1]=h;
      if (edgeX || edgeZ) {
        normals[i]=(field.height(wx+8,wz)-h)/8;
        normals[i+2]=(field.height(wx,wz+8)-h)/8;
      }
    } else {
      // Four equal-area quadrants approximate the average over the footprint.
      // The same samples also give a shared slope on both sides of an edge.
      const r=support/4;
      const nw=field.height(wx-r,wz-r), ne=field.height(wx+r,wz-r);
      const sw=field.height(wx-r,wz+r), se=field.height(wx+r,wz+r);
      positions[i+1]=(nw+ne+sw+se)/4;
      normals[i]=(ne+se-nw-sw)/support;
      normals[i+2]=(sw+se-nw-ne)/support;
    }
  }
  for (let z=0;z<=GRID;z++) for (let x=0;x<=GRID;x++) {
    const i=(z*STRIDE+x)*3;
    const wx=tile.x+x*step, wz=tile.z+z*step;
    const h=positions[i+1];
    const boundary = x===0 || z===0 || x===GRID || z===GRID;
    const dx=boundary ? normals[i] : (positions[i+4]-positions[i-2])/(2*step);
    const dz=boundary ? normals[i+2] : (positions[i+STRIDE*3+1]-positions[i-STRIDE*3+1])/(2*step);
    const length=Math.hypot(dx,1,dz);
    normals.set([-dx/length,1/length,-dz/length],i);
    const rgb=field.color(wx,wz,h,Math.hypot(dx,dz));
    colors[i]=linear[(rgb>>>16)&255];
    colors[i+1]=linear[(rgb>>>8)&255];
    colors[i+2]=linear[rgb&255];
  }
  return {positions,normals,colors,indices:indicesFor(tile.mask)};
}
